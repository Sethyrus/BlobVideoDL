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
// include every demuxer we need, DASH's .mpd support among them. On macOS there's no equivalent trusted "latest"
// build to pull from, so instead we copy the ffmpeg/ffprobe binaries from a local
// Homebrew install of `ffmpeg-full` (`brew install ffmpeg-full`) — deliberately NOT
// the plain `ffmpeg` formula, which is compiled without `--enable-libxml2` and so
// has no `dash` demuxer at all (confirmed: it fails every .mpd candidate with
// "Invalid data found when processing input", and "Unknown input format: 'dash'"
// when the demuxer is forced explicitly). This only covers the dev environment
// (`npm install` / `npm run dev`), not packaging: there's still no macOS target in
// package.json's electron-builder config.
import { existsSync, mkdirSync, rmSync, readdirSync, renameSync, lstatSync, readlinkSync, symlinkSync } from "node:fs";
import { chmodSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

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

// macOS: no hay un origen tipo BtbN con builds arm64 de confianza, así que en vez de
// descargar un archivo enlazamos (symlink) los binarios de una instalación local de Homebrew.
// Tiene que ser `ffmpeg-full` (keg-only) y no el formula `ffmpeg` a secas: solo
// `ffmpeg-full` pasa `--enable-libxml2` en su build, que es lo que registra el
// demuxer DASH — sin él, cualquier candidato .mpd falla al abrirse.
const DARWIN_BINS = ["ffmpeg", "ffprobe"];
const DARWIN_BREW_FORMULA = "ffmpeg-full";

async function setupDarwin() {
  let brewPrefix;
  try {
    brewPrefix = execFileSync("brew", ["--prefix", DARWIN_BREW_FORMULA], { encoding: "utf8" }).trim();
  } catch {
    throw new Error(
      `No se encontró ${DARWIN_BREW_FORMULA} vía Homebrew. Instálalo con \`brew install ${DARWIN_BREW_FORMULA}\` ` +
        `(instala también ffprobe) y vuelve a ejecutar \`npm install\` o \`node scripts/setup-ffmpeg.mjs\`. ` +
        `Alternativamente, coloca los binarios manualmente en ${VENDOR_DIR}.`
    );
  }

  mkdirSync(VENDOR_DIR, { recursive: true });
  for (const binName of DARWIN_BINS) {
    const sourceBin = path.join(brewPrefix, "bin", binName);
    if (!existsSync(sourceBin)) {
      // `brew --prefix <formula>` succeeds even if the formula was never installed (it just
      // computes where it *would* live), so this is the actual "not installed" case in practice.
      throw new Error(
        `No se encontró ${binName} en ${sourceBin}. Instala ffmpeg con \`brew install ${DARWIN_BREW_FORMULA}\` ` +
          `(instala también ffprobe) y vuelve a ejecutar \`npm install\` o \`node scripts/setup-ffmpeg.mjs\`.`
      );
    }
    const binPath = path.join(VENDOR_DIR, binName);
    // A *symlink* to Homebrew's stable prefix (/opt/homebrew/opt/ffmpeg-full/bin/...), not a
    // copy: the Homebrew binaries are dynamically linked against the versioned Cellar folder
    // (…/ffmpeg-full/9.0.1_1/lib), so a copy stops launching ("Library not loaded") as soon as
    // `brew upgrade` removes that version. The opt/ prefix always points at the current one.
    rmSync(binPath, { force: true });
    symlinkSync(sourceBin, binPath);
    console.log(`[setup-ffmpeg] listo: ${binPath} -> ${sourceBin}`);
  }
}

/** True when vendor/ffmpeg/<bin> is a symlink to Homebrew's ffmpeg-full that still resolves. */
function isHealthyBrewLink(binName) {
  const binPath = path.join(VENDOR_DIR, binName);
  try {
    if (!lstatSync(binPath).isSymbolicLink()) return false;
    return existsSync(binPath) && readlinkSync(binPath).includes(DARWIN_BREW_FORMULA);
  } catch {
    return false;
  }
}

async function main() {
  if (process.platform === "darwin") {
    if (DARWIN_BINS.every(isHealthyBrewLink)) {
      console.log(`[setup-ffmpeg] ya enlazado en ${VENDOR_DIR}, nada que hacer.`);
      return;
    }
    try {
      await setupDarwin();
    } catch (err) {
      // Someone who dropped their own binaries into vendor/ffmpeg (as the error suggests)
      // shouldn't have `npm install` fail just because Homebrew isn't around.
      if (DARWIN_BINS.every((binName) => existsSync(path.join(VENDOR_DIR, binName)))) {
        console.warn(`[setup-ffmpeg] aviso: ${err.message}\n[setup-ffmpeg] se conservan los binarios existentes en ${VENDOR_DIR}.`);
        return;
      }
      throw err;
    }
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
