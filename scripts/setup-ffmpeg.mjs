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
// Windows to produce the Windows ffmpeg.exe for the Electron build). BtbN publishes
// Windows and Linux builds: Linux uses the static "lgpl" build, Windows the
// "lgpl-shared" one (smaller: shared DLLs). Both are LGPL (no GPL-only encoders we
// never use: the app only remuxes with `-c copy` and encodes one mjpeg thumbnail) and
// include every demuxer we need, DASH's .mpd support among them.
//
// macOS has no equivalent trusted prebuilt (BtbN publishes none, and the alternatives
// are GPL, missing hls/dash/https or ffprobe, Intel-only, or rolling "latest" URLs),
// so `build-ffmpeg-macos.mjs` compiles a pinned, static LGPL build from source. It
// links only to macOS system frameworks, so the packaged app works on a Mac without
// Homebrew. See that file for the exact configure flags and licence/portability checks.
import { existsSync, mkdirSync, rmSync, readdirSync, renameSync } from "node:fs";
import { chmodSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { ensureMacosFfmpeg } from "./build-ffmpeg-macos.mjs";

const VENDOR_DIR = path.join(process.cwd(), "vendor", "ffmpeg");

const TARGETS = {
  linux: {
    archiveUrl: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-lgpl.tar.xz",
    archiveName: "ffmpeg.tar.xz",
    // ffprobe ships in the same archive and is used by src/lib/extract/probe.ts for
    // the candidate preview metadata (resolution/duration).
    bins: [
      { binName: "ffmpeg", extractedRelPath: ["bin", "ffmpeg"] },
      { binName: "ffprobe", extractedRelPath: ["bin", "ffprobe"] },
    ],
  },
  win32: {
    // "lgpl-shared": ffmpeg.exe/ffprobe.exe are tiny launchers that share the same DLLs
    // (the static "gpl" build embeds every library twice, once per exe, and adds
    // x264/x265 encoders we never use — we only ever remux with `-c copy` and encode
    // one mjpeg thumbnail). The DLLs must travel next to the exes; `extraResources`
    // already copies the whole vendor/ffmpeg dir.
    archiveUrl: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-lgpl-shared.zip",
    archiveName: "ffmpeg.zip",
    bins: [
      { binName: "ffmpeg.exe", extractedRelPath: ["bin", "ffmpeg.exe"] },
      { binName: "ffprobe.exe", extractedRelPath: ["bin", "ffprobe.exe"] },
    ],
    // Every bin/*.dll of the archive is copied alongside the exes.
    copyDlls: true,
  },
};

async function main() {
  if (process.platform === "darwin") {
    await ensureMacosFfmpeg({ vendorDir: VENDOR_DIR });
    return;
  }

  const target = TARGETS[process.platform];
  if (!target) {
    throw new Error(
      `No hay build de ffmpeg configurado para process.platform="${process.platform}" (solo linux/win32/darwin por ahora). ` +
        `Añade una entrada en TARGETS o coloca los binarios manualmente en ${VENDOR_DIR}.`
    );
  }

  const hasDlls = () => existsSync(VENDOR_DIR) && readdirSync(VENDOR_DIR).some((f) => f.toLowerCase().endsWith(".dll"));
  // A vendor dir left over from the old static gpl build has the exes but no DLLs, and the
  // shared-build exes can't run without them — so treat that as "everything missing".
  const needsDlls = target.copyDlls && !hasDlls();
  const missing = needsDlls
    ? target.bins
    : target.bins.filter((bin) => !existsSync(path.join(VENDOR_DIR, bin.binName)));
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

  if (target.copyDlls) {
    const binDir = path.join(extractDir, topLevelDir, "bin");
    for (const file of readdirSync(binDir)) {
      if (!file.toLowerCase().endsWith(".dll")) continue;
      renameSync(path.join(binDir, file), path.join(VENDOR_DIR, file));
      console.log(`[setup-ffmpeg] listo: ${path.join(VENDOR_DIR, file)}`);
    }
  }

  // Ship the build's license text next to the binaries: extraResources copies the whole
  // vendor/ffmpeg dir, so this travels with the installed app.
  const licenseSrc = ["LICENSE", "LICENSE.txt", "COPYING.GPLv2", "COPYING.LGPLv2.1"]
    .map((file) => path.join(extractDir, topLevelDir, file))
    .find((file) => existsSync(file));
  if (licenseSrc) {
    const licenseDst = path.join(VENDOR_DIR, "LICENSE.txt");
    rmSync(licenseDst, { force: true });
    renameSync(licenseSrc, licenseDst);
    console.log(`[setup-ffmpeg] listo: ${licenseDst}`);
  }

  rmSync(archivePath, { force: true });
  rmSync(extractDir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error("[setup-ffmpeg] error:", err);
  process.exit(1);
});
