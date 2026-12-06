// Verifies the vendored ffmpeg has the demuxers/protocols/encoders/bsf the app uses.
// Cross-platform: pass the binary path as the first argument.
//
//   node scripts/check-ffmpeg.mjs vendor/ffmpeg/ffmpeg        (Linux/macOS)
//   node scripts/check-ffmpeg.mjs vendor/ffmpeg/ffmpeg.exe    (Windows)
//
// On macOS, pass both binaries and `--macos-portable` to also prove the build is
// actually shippable (arm64, no Homebrew dylibs, no GPL):
//
//   node scripts/check-ffmpeg.mjs vendor/ffmpeg/ffmpeg vendor/ffmpeg/ffprobe --macos-portable
import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const macosPortable = args.includes("--macos-portable");
const binaries = args.filter((arg) => !arg.startsWith("--"));
const ffmpeg = binaries[0];
if (!ffmpeg) {
  console.error("Uso: node scripts/check-ffmpeg.mjs <ruta a ffmpeg> [ruta a ffprobe] [--macos-portable]");
  process.exit(2);
}

const checks = {
  "-demuxers": ["dash", "hls"],
  // mp4 = download output, hls = the smoke test's fixture, mjpeg = thumbnails.
  "-muxers": ["mp4", "hls", "mjpeg"],
  "-protocols": ["https", "tls", "file"],
  "-encoders": ["mjpeg", "aac", "mpeg2video"],
  "-bsfs": ["aac_adtstoasc"],
};

const outputOf = (cmd, cmdArgs) => {
  const result = spawnSync(cmd, cmdArgs, { encoding: "utf8" });
  if (result.error) {
    console.error(`No se pudo ejecutar ${cmd}: ${result.error.message}`);
    process.exit(1);
  }
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
};

let failed = false;
for (const [flag, names] of Object.entries(checks)) {
  const out = outputOf(ffmpeg, ["-hide_banner", flag]);
  for (const name of names) {
    const ok = new RegExp(`(^|\\s)${name}(\\s|$)`, "m").test(out);
    console.log(`${ok ? "OK   " : "FALTA"} ${flag} ${name}`);
    if (!ok) failed = true;
  }
}

if (macosPortable) {
  for (const bin of binaries) {
    const name = path.basename(bin);

    let isRealFile = false;
    try {
      isRealFile = lstatSync(bin).isFile(); // false for a symlink to Homebrew
    } catch {
      // reported below
    }
    console.log(`${isRealFile ? "OK   " : "FALLO"} ${name} es un archivo real (no symlink)`);
    if (!isRealFile) {
      failed = true;
      continue;
    }

    const archs = outputOf("lipo", ["-archs", bin]).trim().split(/\s+/);
    const isArm64 = archs.includes("arm64");
    console.log(`${isArm64 ? "OK   " : "FALLO"} ${name} es arm64 (${archs.join(", ") || "?"})`);
    if (!isArm64) failed = true;

    const deps = outputOf("otool", ["-L", bin])
      .split("\n")
      .slice(1)
      .map((line) => line.trim().split(/\s+/)[0])
      .filter(Boolean)
      .filter((dep) => !dep.startsWith("/usr/lib/") && !dep.startsWith("/System/Library/"));
    const portable = deps.length === 0;
    console.log(`${portable ? "OK   " : "FALLO"} ${name} solo enlaza librerías del sistema`);
    if (!portable) {
      for (const dep of deps) console.log(`       no-sistema: ${dep}`);
      failed = true;
    }
  }

  // Licence checks only need to run on ffmpeg: ffprobe comes from the same build.
  const buildconf = outputOf(ffmpeg, ["-hide_banner", "-buildconf"]);
  for (const forbidden of ["--enable-gpl", "--enable-nonfree", "--enable-version3"]) {
    const clean = !buildconf.includes(forbidden);
    console.log(`${clean ? "OK   " : "FALLO"} ffmpeg sin ${forbidden}`);
    if (!clean) failed = true;
  }

  // FFmpeg wraps the licence text at ~80 columns, so collapse whitespace first.
  const license = outputOf(ffmpeg, ["-hide_banner", "-L"]).replace(/\s+/g, " ");
  const isLgpl = license.includes("GNU Lesser General Public License");
  console.log(`${isLgpl ? "OK   " : "FALLO"} ffmpeg reporta LGPL`);
  if (!isLgpl) failed = true;
}

if (failed) {
  console.error("El ffmpeg no tiene todo lo necesario; valora otra variante de build.");
  process.exit(1);
}
