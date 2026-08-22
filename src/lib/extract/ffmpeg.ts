import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

// The npm ffmpeg-static / @ffmpeg-installer packages bundle old static builds
// (johnvansickle.com, gnutls) that segfault on any network input under this
// environment's kernel — see scripts/setup-ffmpeg.mjs for why we vendor our own.
const ffmpegPath = path.join(process.cwd(), "vendor", "ffmpeg", "ffmpeg");

/**
 * Downloads and remuxes a media URL (HLS master/variant playlist or a direct mp4)
 * into a single .mp4 file, forwarding the headers the browser used to obtain it —
 * some CDNs bind their access tokens to the User-Agent/Referer that requested them.
 */
export function downloadToMp4(
  mediaUrl: string,
  headers: Record<string, string>,
  outPath: string
): Promise<void> {
  const isHls = /\.m3u8(\?|$)/i.test(mediaUrl);

  const headerLines =
    Object.entries(headers)
      .filter(([key]) => !key.startsWith(":"))
      .map(([key, value]) => `${key}: ${value}`)
      .join("\r\n") + "\r\n";

  const args = ["-headers", headerLines, "-i", mediaUrl, "-c", "copy"];
  if (isHls) args.push("-bsf:a", "aac_adtstoasc");
  args.push("-movflags", "+faststart", "-y", outPath);

  return new Promise((resolve, reject) => {
    if (!existsSync(ffmpegPath)) {
      reject(
        new Error(`No se encontró el binario de ffmpeg en ${ffmpegPath}. Ejecuta "npm install" para descargarlo.`)
      );
      return;
    }
    const proc = spawn(ffmpegPath, args);
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg terminó con código ${code}:\n${stderr.slice(-2000)}`));
    });
  });
}
