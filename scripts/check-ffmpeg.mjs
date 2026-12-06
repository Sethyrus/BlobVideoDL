// Verifies the vendored ffmpeg has the demuxers/protocols/encoders/bsf the app uses.
// Cross-platform: pass the binary path as the first argument.
//
//   node scripts/check-ffmpeg.mjs vendor/ffmpeg/ffmpeg        (Linux/macOS)
//   node scripts/check-ffmpeg.mjs vendor/ffmpeg/ffmpeg.exe    (Windows)
import { spawnSync } from "node:child_process";

const ffmpeg = process.argv[2];
if (!ffmpeg) {
  console.error("Uso: node scripts/check-ffmpeg.mjs <ruta a ffmpeg>");
  process.exit(2);
}

const checks = {
  "-demuxers": ["dash", "hls"],
  "-protocols": ["https", "tls", "file"],
  "-encoders": ["mjpeg", "aac", "mpeg2video"],
  "-bsfs": ["aac_adtstoasc"],
};

let failed = false;
for (const [flag, names] of Object.entries(checks)) {
  const result = spawnSync(ffmpeg, ["-hide_banner", flag], { encoding: "utf8" });
  if (result.error) {
    console.error(`No se pudo ejecutar ${ffmpeg}: ${result.error.message}`);
    process.exit(1);
  }
  const out = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  for (const name of names) {
    const ok = new RegExp(`(^|\\s)${name}(\\s|$)`, "m").test(out);
    console.log(`${ok ? "OK   " : "FALTA"} ${flag} ${name}`);
    if (!ok) failed = true;
  }
}

if (failed) {
  console.error("El ffmpeg no tiene todo lo necesario; valora otra variante de build.");
  process.exit(1);
}
