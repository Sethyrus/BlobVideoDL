// Downloads a recent static ffmpeg + ffprobe build (BtbN/FFmpeg-Builds) into vendor/ffmpeg/.
//
// We don't use the ffmpeg-static / @ffmpeg-installer npm packages: their bundled
// binaries are old static builds (johnvansickle.com, gnutls-based) that segfault
// the instant they try to open any network input (HTTP or HTTPS) on some newer
// Linux kernels — reproduced here under WSL2. This build is actively maintained,
// dynamically linked only against standard glibc libraries, and works.
//
// Picks the archive matching the host OS (process.platform), since this script is
// meant to be run on the machine you're building/packaging for (e.g. run it on
// Windows to produce the Windows ffmpeg.exe for the Electron build). BtbN only
// publishes Windows and Linux builds — macOS isn't supported by this script yet.
import { existsSync, mkdirSync, rmSync, readdirSync, renameSync, chmodSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

const VENDOR_DIR = path.join(process.cwd(), "vendor", "ffmpeg");

const TARGETS = {
  linux: {
    archiveUrl: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz",
    archiveName: "ffmpeg.tar.xz",
    // ffprobe ships in the same archive and is used by src/lib/extract/probe.ts for
    // the candidate preview metadata (resolution/duration).
    bins: [
      { binName: "ffmpeg", extractedRelPath: ["bin", "ffmpeg"] },
      { binName: "ffprobe", extractedRelPath: ["bin", "ffprobe"] },
    ],
  },
  win32: {
    archiveUrl: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
    archiveName: "ffmpeg.zip",
    bins: [
      { binName: "ffmpeg.exe", extractedRelPath: ["bin", "ffmpeg.exe"] },
      { binName: "ffprobe.exe", extractedRelPath: ["bin", "ffprobe.exe"] },
    ],
  },
};

async function main() {
  const target = TARGETS[process.platform];
  if (!target) {
    throw new Error(
      `No hay build de ffmpeg configurado para process.platform="${process.platform}" (solo linux/win32 por ahora). ` +
        `Añade una entrada en TARGETS o coloca los binarios manualmente en ${VENDOR_DIR}.`
    );
  }

  const missing = target.bins.filter((bin) => !existsSync(path.join(VENDOR_DIR, bin.binName)));
  if (missing.length === 0) {
    console.log(`[setup-ffmpeg] ya presente en ${VENDOR_DIR}, nada que hacer.`);
    return;
  }

  mkdirSync(VENDOR_DIR, { recursive: true });
  const archivePath = path.join(VENDOR_DIR, target.archiveName);
  const extractDir = path.join(VENDOR_DIR, "_extract");

  console.log("[setup-ffmpeg] descargando build de ffmpeg/ffprobe (BtbN/FFmpeg-Builds)...");
  const res = await fetch(target.archiveUrl, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`Descarga fallida: HTTP ${res.status}`);
  }
  await pipeline(res.body, createWriteStream(archivePath));

  console.log("[setup-ffmpeg] extrayendo...");
  mkdirSync(extractDir, { recursive: true });
  // `tar` extracts both .tar.xz and .zip out of the box on modern Linux and Windows (bsdtar) —
  // avoids depending on POSIX-only tools (ls/mv/chmod) that don't exist on a bare Windows install.
  execFileSync("tar", ["xf", archivePath, "-C", extractDir], { stdio: "inherit" });

  const [topLevelDir] = readdirSync(extractDir);
  for (const bin of missing) {
    const extractedBin = path.join(extractDir, topLevelDir, ...bin.extractedRelPath);
    if (!existsSync(extractedBin)) {
      throw new Error(`No se encontró el binario ${bin.binName} extraído en ${extractedBin}`);
    }
    const binPath = path.join(VENDOR_DIR, bin.binName);
    renameSync(extractedBin, binPath);
    if (process.platform !== "win32") {
      chmodSync(binPath, 0o755);
    }
    console.log(`[setup-ffmpeg] listo: ${binPath}`);
  }

  rmSync(archivePath, { force: true });
  rmSync(extractDir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error("[setup-ffmpeg] error:", err);
  process.exit(1);
});
