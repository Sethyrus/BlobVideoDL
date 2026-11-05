import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { buildHeaderLines, ffprobeBinaryPath, ffmpegBinaryPath, networkInputFlags, type MediaKind } from "./ffmpeg";

const PROBE_TIMEOUT_MS = 20000;
// Kept short on purpose: a thumbnail is a nicety, and on a slow CDN node it would otherwise
// add its whole timeout to every analysis for nothing (the UI falls back to an icon).
const THUMBNAIL_TIMEOUT_MS = 12000;
const THUMBNAIL_SEEK_SECONDS = 2;

/**
 * Reads resolution/duration/codecs for a remote media URL with the vendored
 * ffprobe. Returns null when ffprobe isn't installed yet or can't make sense of the
 * URL — callers must treat every field as optional metadata, never a requirement.
 */
export async function probeMedia(
  mediaUrl: string,
  headers: Record<string, string>,
  opts: { signal?: AbortSignal; kind?: MediaKind } = {}
): Promise<{ width: number | null; height: number | null; durationSeconds: number | null }> {
  const ffprobePath = ffprobeBinaryPath();
  if (!existsSync(ffprobePath)) {
    return { width: null, height: null, durationSeconds: null };
  }

  const args = [
    "-v", "quiet",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    "-headers", buildHeaderLines(headers),
    ...networkInputFlags(mediaUrl, opts.kind),
    mediaUrl,
  ];

  const stdout = await collectStdout(ffprobePath, args, PROBE_TIMEOUT_MS, opts.signal);
  if (typeof stdout !== "string" || !stdout) {
    return { width: null, height: null, durationSeconds: null };
  }

  try {
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
      format?: { duration?: string };
    };
    const video = parsed.streams?.find((s) => s.codec_type === "video");
    const duration = parsed.format?.duration ? Number(parsed.format.duration) : null;
    return {
      width: video?.width ?? null,
      height: video?.height ?? null,
      durationSeconds: duration !== null && Number.isFinite(duration) ? duration : null,
    };
  } catch {
    return { width: null, height: null, durationSeconds: null };
  }
}

/**
 * Grabs one frame near the start of the stream and returns it as a JPEG data URL.
 * ffmpeg reads HLS playlists directly, so this works for both mp4 and m3u8 inputs;
 * returns null when nothing comes out in time and the UI falls back to an icon.
 */
export async function makeThumbnail(
  mediaUrl: string,
  headers: Record<string, string>,
  opts: { signal?: AbortSignal; kind?: MediaKind } = {}
): Promise<string | null> {
  const ffmpegPath = ffmpegBinaryPath();
  if (!existsSync(ffmpegPath)) return null;

  const args = [
    "-v", "quiet",
    "-headers", buildHeaderLines(headers),
    ...networkInputFlags(mediaUrl, opts.kind),
    "-ss", String(THUMBNAIL_SEEK_SECONDS),
    "-i", mediaUrl,
    "-frames:v", "1",
    "-q:v", "6",
    "-f", "mjpeg",
    "pipe:1",
  ];

  const jpeg = await collectStdout(ffmpegPath, args, THUMBNAIL_TIMEOUT_MS, opts.signal, true);
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 100) return null;
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

/** Runs a binary to completion and returns its stdout as text, or a Buffer with `raw`. */
function collectStdout(
  binPath: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  raw = false
): Promise<string | Buffer | null> {
  return new Promise((resolve) => {
    let settled = false;
    let text = "";
    let buf = Buffer.alloc(0);

    const finish = (value: string | Buffer | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };

    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      finish(null);
    }, timeoutMs);

    const onAbort = () => {
      proc.kill("SIGKILL");
      finish(null);
    };
    if (signal?.aborted) {
      finish(null);
      return;
    }
    signal?.addEventListener("abort", onAbort);

    const proc = spawn(binPath, args);
    proc.stdout.on("data", (chunk: Buffer) => {
      if (raw) buf = Buffer.concat([buf, chunk]);
      else text += chunk.toString();
    });
    proc.on("error", () => finish(null));
    proc.on("close", () => finish(raw ? (buf.length > 0 ? buf : null) : text || null));
  });
}
