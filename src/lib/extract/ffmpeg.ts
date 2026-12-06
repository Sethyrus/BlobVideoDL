import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { MediaKind } from "../contracts";

// The npm ffmpeg-static / @ffmpeg-installer packages bundle old static builds
// (johnvansickle.com, gnutls) that segfault on any network input under this
// environment's kernel — see scripts/setup-ffmpeg.mjs for why we vendor our own.
//
// BLOBDL_FFMPEG_PATH / BLOBDL_FFPROBE_PATH are set by electron/main.js in a packaged
// app, where the binaries live under process.resourcesPath (extraResources) instead
// of the project's own vendor/ffmpeg — process.cwd() inside a packaged Electron app
// isn't the project root.
function vendorBinaryPath(name: "ffmpeg" | "ffprobe"): string {
  const envVar = name === "ffmpeg" ? "BLOBDL_FFMPEG_PATH" : "BLOBDL_FFPROBE_PATH";
  return (
    process.env[envVar] ||
    path.join(process.cwd(), "vendor", "ffmpeg", name + (process.platform === "win32" ? ".exe" : ""))
  );
}

export function ffmpegBinaryPath(): string {
  return vendorBinaryPath("ffmpeg");
}

export function ffprobeBinaryPath(): string {
  return vendorBinaryPath("ffprobe");
}

/** Builds ffmpeg's `-headers` value from a plain headers object. */
export function buildHeaderLines(headers: Record<string, string>): string {
  return (
    Object.entries(headers)
      .filter(([key]) => !key.startsWith(":"))
      .map(([key, value]) => `${key}: ${value}`)
      .join("\r\n") + "\r\n"
  );
}

const NETWORK_IDLE_TIMEOUT_US = "30000000"; // 30s without any data

export type { MediaKind };

/**
 * Whether the input is an HLS playlist. The candidate's `kind` is authoritative when known: a
 * manifest URL doesn't have to end in .m3u8 (`/play/HD/<id>/<token>` served as audio/mpegurl),
 * and the HLS-only flags / `aac_adtstoasc` below must still apply to it. Only without a kind
 * do we fall back to guessing from the URL.
 */
function isHlsInput(mediaUrl: string, kind?: MediaKind): boolean {
  return kind ? kind === "hls" : /\.m3u8(\?|$)/i.test(mediaUrl);
}

/**
 * Input-side flags shared by every ffmpeg/ffprobe invocation that opens a remote
 * media URL. The protocol whitelist keeps AES-128 key fetches working if a stream
 * ever needs them. `-allowed_extensions`/`-extension_picky` are HLS-demuxer-private
 * options (some CDNs serve HLS segments disguised with unknown extensions, e.g.
 * TikTok's `.image`, which the HLS demuxer rejects by default) — passing them for a
 * non-HLS input (e.g. a DASH `.mpd`) makes ffmpeg abort with "Option not found"
 * since the demuxer it actually opens has no such option.
 */
export function networkInputFlags(mediaUrl: string, kind?: MediaKind): string[] {
  // -rw_timeout (µs, a protocol AVOption valid for HLS, DASH and plain http/https alike):
  // without it ffmpeg waits forever on a CDN node that accepts the connection but never
  // answers, and the UI sits at "Preparando la descarga" indefinitely. It's a per-read
  // inactivity limit, not a total one, so long downloads that keep flowing are unaffected.
  const flags = ["-protocol_whitelist", "file,http,https,tcp,tls,crypto", "-rw_timeout", NETWORK_IDLE_TIMEOUT_US];
  if (isHlsInput(mediaUrl, kind)) {
    flags.push("-allowed_extensions", "ALL", "-extension_picky", "0");
  }
  return flags;
}

const ETA_MIN_MEASURE_SECONDS = 20;

/** "~4 h 10 min", "~35 min", "<1 min" — a rough remaining-time label for a download. */
function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `~${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `~${h} h` : `~${h} h ${m} min`;
}

export interface DownloadProgress {
  /** 0-100, or null when we don't yet know the total duration to compute a percentage. */
  percent: number | null;
  message: string;
}

const STDERR_TAIL_LIMIT = 4000;

/**
 * ffmpeg's stderr on failure is its full build banner plus config flags plus the
 * actual error, in one wall of text — not something to show a user directly. This
 * picks out the handful of failure shapes worth a specific message and always keeps
 * the raw tail available as `.detail` for anyone who wants to see it.
 */
function classifyFfmpegFailure(stderrTail: string): { summary: string; detail: string } {
  if (
    /Connection to tcp:\/\/.*failed/i.test(stderrTail) ||
    /Connection timed out/i.test(stderrTail) ||
    /Operation timed out/i.test(stderrTail) ||
    /Could not resolve host/i.test(stderrTail) ||
    /Network is unreachable/i.test(stderrTail) ||
    /No route to host/i.test(stderrTail) ||
    /Error number -\d+ occurred/i.test(stderrTail)
  ) {
    return {
      summary:
        "No se ha podido conectar con el servidor del vídeo. Puede estar caído o inaccesible ahora mismo — prueba a analizar el enlace de nuevo más tarde.",
      detail: stderrTail,
    };
  }
  if (/Server returned (4\d\d|5\d\d)/i.test(stderrTail) || /HTTP error (4\d\d|5\d\d)/i.test(stderrTail)) {
    return {
      summary:
        "El servidor rechazó la descarga (puede que el enlace haya caducado). Vuelve a analizar la página para obtener uno nuevo.",
      detail: stderrTail,
    };
  }
  return { summary: "ffmpeg no pudo completar la descarga.", detail: stderrTail };
}

/**
 * Downloads and remuxes a media URL (HLS master/variant playlist or a direct mp4)
 * into a single .mp4 file, forwarding the headers the browser used to obtain it —
 * some CDNs bind their access tokens to the User-Agent/Referer that requested them.
 *
 * Reports real progress by asking ffmpeg for machine-readable progress (`-progress
 * pipe:1`) and comparing the processed time against the input duration ffmpeg prints
 * on startup.
 */
export function downloadToMp4(
  mediaUrl: string,
  headers: Record<string, string>,
  outPath: string,
  onProgress?: (progress: DownloadProgress) => void,
  opts: { signal?: AbortSignal; kind?: MediaKind } = {}
): Promise<void> {
  const isHls = isHlsInput(mediaUrl, opts.kind);
  const signal = opts.signal;

  const args = ["-headers", buildHeaderLines(headers), ...networkInputFlags(mediaUrl, opts.kind), "-i", mediaUrl, "-c", "copy"];
  if (isHls) args.push("-bsf:a", "aac_adtstoasc");
  args.push("-movflags", "+faststart", "-progress", "pipe:1", "-nostats", "-y", outPath);

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    if (!existsSync(ffmpegBinaryPath())) {
      reject(
        new Error(
          `No se encontró el binario de ffmpeg en ${ffmpegBinaryPath()}. Ejecuta "npm install" para descargarlo.`
        )
      );
      return;
    }

    const proc = spawn(ffmpegBinaryPath(), args);

    let aborted = false;
    const onAbort = () => {
      aborted = true;
      proc.kill("SIGKILL");
    };
    signal?.addEventListener("abort", onAbort);

    let durationSeconds: number | null = null;
    let stderrTail = "";

    proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stderrTail = (stderrTail + text).slice(-STDERR_TAIL_LIMIT);

      if (durationSeconds === null) {
        const match = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (match) {
          durationSeconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
        }
      }
    });

    let stdoutBuf = "";
    // ETA: measured here rather than taken from ffmpeg's "speed=", which starts inflated by
    // buffered data and then drifts for minutes (observed: "1 h 36 min" climbing to "3 h 39 min").
    // Media seconds produced per wall-clock second since the first progress line, and nothing
    // is quoted until we have a real stretch of measurement.
    let firstProgress: { at: number; outSeconds: number } | null = null;
    proc.stdout.on("data", (chunk: Buffer) => {
      if (!onProgress) return;
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";

      for (const line of lines) {
        const [key, value] = line.split("=").map((s) => s.trim());
        if (key === "out_time_us") {
          const outSeconds = Number(value) / 1_000_000;
          const percent =
            durationSeconds && durationSeconds > 0
              ? Math.max(0, Math.min(99, (outSeconds / durationSeconds) * 100))
              : null;
          if (Number.isFinite(outSeconds) && !firstProgress) firstProgress = { at: Date.now(), outSeconds };
          let eta = "";
          if (durationSeconds && firstProgress) {
            const elapsed = (Date.now() - firstProgress.at) / 1000;
            const produced = outSeconds - firstProgress.outSeconds;
            if (elapsed >= ETA_MIN_MEASURE_SECONDS && produced > 0) {
              eta = formatEta((durationSeconds - outSeconds) / (produced / elapsed));
            }
          }
          onProgress({
            percent,
            message:
              percent !== null
                ? `Descargando… ${percent.toFixed(0)}%${eta ? ` · quedan ${eta}` : ""}`
                : "Descargando…",
          });
        } else if (key === "progress" && value === "end") {
          onProgress({ percent: 100, message: "Empaquetando el archivo…" });
        }
      }
    });

    proc.on("error", reject);
    proc.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (aborted) {
        reject(makeAbortError());
      } else if (code === 0) {
        resolve();
      } else {
        const { summary, detail } = classifyFfmpegFailure(stderrTail);
        reject(Object.assign(new Error(summary), { detail }));
      }
    });
  });
}

function makeAbortError(): Error {
  const err = new Error("Descarga cancelada.");
  err.name = "AbortError";
  return err;
}
