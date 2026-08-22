// Downloads a recent static ffmpeg build (BtbN/FFmpeg-Builds) into vendor/ffmpeg/.
//
// We don't use the ffmpeg-static / @ffmpeg-installer npm packages: their bundled
// binaries are old static builds (johnvansickle.com, gnutls-based) that segfault
// the instant they try to open any network input (HTTP or HTTPS) on some newer
// Linux kernels — reproduced here under WSL2. This build is actively maintained,
// dynamically linked only against standard glibc libraries, and works.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

const VENDOR_DIR = path.join(process.cwd(), "vendor", "ffmpeg");
const BIN_PATH = path.join(VENDOR_DIR, "ffmpeg");
const ARCHIVE_URL =
  "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz";

async function main() {
  if (existsSync(BIN_PATH)) {
    console.log(`[setup-ffmpeg] ya presente en ${BIN_PATH}, nada que hacer.`);
    return;
  }

  mkdirSync(VENDOR_DIR, { recursive: true });
  const archivePath = path.join(VENDOR_DIR, "ffmpeg.tar.xz");
  const extractDir = path.join(VENDOR_DIR, "_extract");

  console.log("[setup-ffmpeg] descargando build de ffmpeg (BtbN/FFmpeg-Builds)...");
  const res = await fetch(ARCHIVE_URL, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`Descarga fallida: HTTP ${res.status}`);
  }
  await pipeline(res.body, createWriteStream(archivePath));

  console.log("[setup-ffmpeg] extrayendo...");
  mkdirSync(extractDir, { recursive: true });
  execFileSync("tar", ["xf", archivePath, "-C", extractDir], { stdio: "inherit" });

  const [topLevelDir] = execFileSync("ls", [extractDir]).toString().trim().split("\n");
  const extractedBin = path.join(extractDir, topLevelDir, "bin", "ffmpeg");
  if (!existsSync(extractedBin)) {
    throw new Error(`No se encontró el binario ffmpeg extraído en ${extractedBin}`);
  }
  execFileSync("mv", [extractedBin, BIN_PATH]);
  execFileSync("chmod", ["+x", BIN_PATH]);

  rmSync(archivePath, { force: true });
  rmSync(extractDir, { recursive: true, force: true });

  console.log(`[setup-ffmpeg] listo: ${BIN_PATH}`);
}

main().catch((err) => {
  console.error("[setup-ffmpeg] error:", err);
  process.exit(1);
});
