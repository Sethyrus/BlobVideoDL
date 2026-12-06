// Builds a static, LGPL-only ffmpeg + ffprobe for macOS arm64 from a pinned
// upstream source tarball.
//
// Why compile instead of download: BtbN publishes no macOS builds, and every
// maintained alternative is unsuitable for this app — GPL (x264/x265), missing
// hls/dash/https or ffprobe, Intel-only, or a rolling "latest" URL whose SHA
// drifts. Compiling lets us pin the exact source, keep it LGPL v2.1+, and ship
// binaries that link only to macOS system frameworks:
//   - TLS via SecureTransport (no OpenSSL dylib to bundle). It validates against
//     the system trust store and, unlike OpenSSL, it hangs instead of failing fast
//     on a self-signed cert (bounded in the app by -rw_timeout), so exercise it
//     against a real HTTPS host rather than a local self-signed server.
//   - DASH via the system libxml2 (the SDK ships the headers and the .tbd).
// scripts/check-ffmpeg.mjs is the feature gate; the checks at the end of this
// file are the licence/portability gate.
//
// Run directly (`node scripts/build-ffmpeg-macos.mjs`) or via
// scripts/setup-ffmpeg.mjs, which is wired into `npm install`.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";

// Bump these together. The SHA is the official release tarball's digest
// (independently published by other reproducible LGPL builders as well).
const FFMPEG_VERSION = "8.1.2";
const FFMPEG_SHA256 = "464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c";
const FFMPEG_URL = `https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz`;

// First macOS version with Apple Silicon support. Keeping it at the floor makes
// the binaries run on any Mac that can run the app at all.
const MIN_MACOS = "11.0";

// Stable across builds, so it is what SOURCE.txt records (the temp --prefix is not).
const CONFIGURE_ARGS = [
  "--arch=arm64",
  "--target-os=darwin",
  "--cc=clang -arch arm64",
  "--disable-gpl",
  "--disable-nonfree",
  "--disable-version3",
  "--disable-autodetect",
  "--enable-static",
  "--disable-shared",
  "--disable-programs",
  "--enable-ffmpeg",
  "--enable-ffprobe",
  "--disable-doc",
  "--disable-debug",
  "--enable-network",
  "--enable-zlib",
  "--enable-libxml2",
  "--enable-securetransport",
  `--extra-cflags=-arch arm64 -mmacosx-version-min=${MIN_MACOS}`,
  `--extra-ldflags=-arch arm64 -mmacosx-version-min=${MIN_MACOS}`,
];

function writeMetadata(vendorDir) {
  writeFileSync(
    path.join(vendorDir, "SOURCE.txt"),
    `FFmpeg ${FFMPEG_VERSION} (LGPL v2.1 or later)
Source:        ${FFMPEG_URL}
SHA256:        ${FFMPEG_SHA256}
Target:        macOS arm64 (minimum ${MIN_MACOS})
TLS backend:   SecureTransport (macOS system framework)
DASH demuxer:  system libxml2
Configure:     ${CONFIGURE_ARGS.join(" ")}
Build script:  scripts/build-ffmpeg-macos.mjs (this repository)

This binary is LGPL v2.1+. Per LGPL section 6, the complete corresponding
source is the unmodified official tarball above (matching the SHA256), built
with the script and flags listed here.
`
  );
}

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", ...options });
}

/** A real arm64 Mach-O that still executes — not a leftover Homebrew symlink. */
function isUsable(binPath) {
  try {
    if (!lstatSync(binPath).isFile()) return false;
    const archs = run("lipo", ["-archs", binPath]).trim().split(/\s+/);
    if (!archs.includes("arm64")) return false;
    execFileSync(binPath, ["-hide_banner", "-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function requireTools() {
  const tools = { clang: ["--version"], make: ["--version"], tar: ["--version"], "pkg-config": ["--version"] };
  for (const [tool, args] of Object.entries(tools)) {
    try {
      run(tool, args, { stdio: "ignore" });
    } catch {
      const hint =
        tool === "pkg-config"
          ? " Instálalo con `brew install pkgconf`."
          : tool === "clang" || tool === "make"
            ? " Instala las Command Line Tools con `xcode-select --install`."
            : "";
      throw new Error(`[ffmpeg-macos] falta \`${tool}\` en el PATH.${hint}`);
    }
  }
}

/** The SDK ships libxml2's headers/tbd but no .pc file, and FFmpeg requires one. */
function writeLibxml2Pc(dir, sdkPath) {
  const header = path.join(sdkPath, "usr", "include", "libxml2", "libxml", "xmlversion.h");
  if (!existsSync(header)) {
    throw new Error(`[ffmpeg-macos] no se encontró libxml2 en el SDK: ${header}`);
  }
  mkdirSync(dir, { recursive: true });
  // FFmpeg checks for "libxml2/libxml/xmlversion.h", so the include dir is the
  // SDK's `usr/include`, not `usr/include/libxml2`.
  const pc = `prefix=${sdkPath}/usr
exec_prefix=\${prefix}
libdir=\${prefix}/lib
includedir=\${prefix}/include

Name: libxml
Version: 2.9.14
Description: libXML library version2 (macOS SDK)
Libs: -L\${libdir} -lxml2
Libs.private: -lz -lpthread -lm
Cflags: -I\${includedir}
`;
  writeFileSync(path.join(dir, "libxml-2.0.pc"), pc);
}

export async function ensureMacosFfmpeg({ vendorDir, log = console.log }) {
  if (process.arch !== "arm64") {
    throw new Error(
      `[ffmpeg-macos] este build es solo arm64 (host: ${process.arch}). ` +
        "El proyecto empaqueta macOS únicamente para Apple Silicon."
    );
  }

  const ffmpegPath = path.join(vendorDir, "ffmpeg");
  const ffprobePath = path.join(vendorDir, "ffprobe");
  if (isUsable(ffmpegPath) && isUsable(ffprobePath)) {
    // Keep the provenance record current even when a cache restored the binaries.
    writeMetadata(vendorDir);
    log(`[ffmpeg-macos] ya está en ${vendorDir} (${FFMPEG_VERSION}), nada que hacer.`);
    return;
  }

  requireTools();
  const sdkPath = run("xcrun", ["--sdk", "macosx", "--show-sdk-path"]).trim();
  const work = mkdtempSync(path.join(tmpdir(), "blobdl-ffmpeg-"));
  const tarball = path.join(work, `ffmpeg-${FFMPEG_VERSION}.tar.xz`);
  const srcDir = path.join(work, `ffmpeg-${FFMPEG_VERSION}`);
  const pcDir = path.join(work, "pkgconfig");

  try {
    log(`[ffmpeg-macos] descargando FFmpeg ${FFMPEG_VERSION}...`);
    const res = await fetch(FFMPEG_URL, { redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`Descarga fallida: HTTP ${res.status}`);
    await pipeline(res.body, createWriteStream(tarball));

    const actual = createHash("sha256").update(readFileSync(tarball)).digest("hex");
    if (actual !== FFMPEG_SHA256) {
      throw new Error(`[ffmpeg-macos] SHA256 no coincide.\n  esperado: ${FFMPEG_SHA256}\n  real:     ${actual}`);
    }
    log("[ffmpeg-macos] SHA256 correcto, extrayendo...");
    run("tar", ["xf", tarball, "-C", work], { stdio: "inherit" });

    writeLibxml2Pc(pcDir, sdkPath);

    log("[ffmpeg-macos] configurando (LGPL, sin GPL/nonfree, TLS del sistema)...");
    const configureArgs = [`--prefix=${path.join(work, "install")}`, ...CONFIGURE_ARGS];
    run("./configure", configureArgs, {
      cwd: srcDir,
      stdio: "inherit",
      env: { ...process.env, PKG_CONFIG_PATH: pcDir },
    });

    const jobs = cpus().length;
    log(`[ffmpeg-macos] compilando con ${jobs} procesos...`);
    run("make", [`-j${jobs}`], { cwd: srcDir, stdio: "inherit", env: { ...process.env, PKG_CONFIG_PATH: pcDir } });

    mkdirSync(vendorDir, { recursive: true });
    for (const [name, target] of [
      ["ffmpeg", ffmpegPath],
      ["ffprobe", ffprobePath],
    ]) {
      const built = path.join(srcDir, name);
      if (!existsSync(built)) throw new Error(`[ffmpeg-macos] la compilación no produjo ${built}`);
      // The old dev setup left symlinks to Homebrew here; copyFileSync would follow
      // them and write into Homebrew's Cellar, so drop the link first.
      rmSync(target, { force: true });
      copyFileSync(built, target);
      chmodSync(target, 0o755);
    }

    verify(ffmpegPath);
    verify(ffprobePath);

    const licenseSrc = path.join(srcDir, "COPYING.LGPLv2.1");
    if (existsSync(licenseSrc)) copyFileSync(licenseSrc, path.join(vendorDir, "LICENSE.txt"));
    writeMetadata(vendorDir);

    log("[ffmpeg-macos] listo: binarios arm64 LGPL en vendor/ffmpeg.");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function verify(binPath) {
  const name = path.basename(binPath);
  const archs = run("lipo", ["-archs", binPath]).trim().split(/\s+/);
  if (!archs.includes("arm64")) {
    throw new Error(`[ffmpeg-macos] ${name} no es arm64 (archs: ${archs.join(", ")})`);
  }

  const deps = run("otool", ["-L", binPath])
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/)[0])
    .filter(Boolean);
  const nonSystem = deps.filter((dep) => !dep.startsWith("/usr/lib/") && !dep.startsWith("/System/Library/"));
  if (nonSystem.length > 0) {
    throw new Error(
      `[ffmpeg-macos] ${name} enlaza librerías fuera del sistema (no sería portable):\n  ${nonSystem.join("\n  ")}`
    );
  }

  const buildconf = run(binPath, ["-hide_banner", "-buildconf"]);
  for (const forbidden of ["--enable-gpl", "--enable-nonfree", "--enable-version3"]) {
    if (buildconf.includes(forbidden)) {
      throw new Error(`[ffmpeg-macos] ${name} se compiló con ${forbidden}; debe ser LGPL v2.1+.`);
    }
  }

  // FFmpeg wraps the licence text at ~80 columns, so collapse whitespace first.
  const license = run(binPath, ["-hide_banner", "-L"]).replace(/\s+/g, " ");
  if (!license.includes("GNU Lesser General Public License")) {
    throw new Error(`[ffmpeg-macos] ${name} no reporta LGPL en -L; revisa la configuración.`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const vendorDir = path.join(process.cwd(), "vendor", "ffmpeg");
  ensureMacosFfmpeg({ vendorDir }).catch((err) => {
    console.error("[ffmpeg-macos] error:", err.message ?? err);
    process.exit(1);
  });
}
