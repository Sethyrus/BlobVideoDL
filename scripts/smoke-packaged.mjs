// End-to-end smoke test of a *packaged* build (used by CI, runnable locally too):
//   node scripts/smoke-packaged.mjs --app <path to the app executable> --ffmpeg <path to the bundled ffmpeg> [--browser <chromium executable>] [--no-sandbox]
// (--browser only for machines without Chrome/Edge, e.g. a Mac with just Brave; CI relies on autodetection.)
//
// 1. Uses the bundled ffmpeg to make a tiny real HLS stream and serves it from a local page.
// 2. Launches the packaged app (embedded Next server on 127.0.0.1:4173).
// 3. POST /api/analyze  -> must find the .m3u8 AND have ffprobe metadata (width) — exercises the
//    system browser resolution (Chrome/Edge) plus the bundled ffprobe.
// 4. POST /api/download -> must produce a non-empty .mp4 — exercises the bundled ffmpeg remux.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const arg = (name) => args[args.indexOf(`--${name}`) + 1];
const appPath = arg("app");
const ffmpegPath = arg("ffmpeg");
const browserPath = args.includes("--browser") ? arg("browser") : undefined;
// Linux CI runs Electron under xvfb; Ubuntu 24.04's AppArmor restrictions can make
// Chromium's sandbox refuse to start, so allow opting out explicitly.
const appArgs = args.includes("--no-sandbox") ? ["--no-sandbox"] : [];
if (!appPath || !ffmpegPath) {
  console.error("Uso: node scripts/smoke-packaged.mjs --app <exe> --ffmpeg <ffmpeg>");
  process.exit(2);
}

const APP_URL = "http://127.0.0.1:4173";
const SITE_PORT = 8765;
const work = mkdtempSync(path.join(tmpdir(), "blobdl-smoke-"));
const siteDir = path.join(work, "site");
const outDir = path.join(work, "out");
let app;
let site;
let appOutput = "";

function fail(msg) {
  if (appOutput.trim()) {
    console.error("--- salida de la app (últimas líneas) ---");
    console.error(appOutput.trim().split("\n").slice(-40).join("\n"));
    console.error("------------------------------------------");
  }
  console.error(`SMOKE FAIL: ${msg}`);
  cleanup();
  process.exit(1);
}

function cleanup() {
  try {
    if (app?.pid) {
      if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(app.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(app.pid, "SIGKILL");
    }
  } catch {}
  site?.close();
}

async function waitFor(url, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  fail(`El servidor no respondió en ${url} tras ${ms / 1000}s`);
}

// Reads a job's SSE stream until it reaches a terminal status; returns the last event.
async function waitJob(jobId, ms) {
  const res = await fetch(`${APP_URL}/api/download/${jobId}/stream`, { signal: AbortSignal.timeout(ms) });
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop();
    for (const ev of events) {
      const line = ev.split("\n").find((l) => l.startsWith("data: "));
      if (!line) continue;
      const data = JSON.parse(line.slice(6));
      if (["done", "error", "cancelled"].includes(data.status)) return data;
    }
  }
  fail(`El stream del job ${jobId} terminó sin estado final`);
}

const post = async (url, body) => {
  const res = await fetch(APP_URL + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return res.json();
};

try {
  // 1. A real (tiny) HLS stream made with the bundled ffmpeg. mpeg2video + native aac: the lgpl
  //    build has no x264, and that's exactly the point — we only ever need `-c copy`.
  //    mpeg2video because it's native to MPEG-TS (mpeg4 in TS probes with width=0).
  mkdirSync(siteDir, { recursive: true });
  mkdirSync(outDir, { recursive: true }); // the app's folder picker always hands it an existing dir
  execFileSync(ffmpegPath, [
    "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15",
    "-f", "lavfi", "-i", "sine=frequency=440",
    "-t", "4", "-c:v", "mpeg2video", "-c:a", "aac",
    "-f", "hls", "-hls_time", "2", "-hls_list_size", "0",
    "-hls_segment_filename", path.join(siteDir, "seg%d.ts"),
    path.join(siteDir, "video.m3u8"),
  ]);
  const page = '<html><body><video></video><script>fetch("/video.m3u8");</script></body></html>';
  site = createServer((req, res) => {
    const file = req.url === "/" || req.url === "/index.html" ? null : path.join(siteDir, req.url.split("?")[0]);
    if (!file) return res.writeHead(200, { "content-type": "text/html" }).end(page);
    if (!existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": file.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp2t" }).end(readFileSync(file));
  }).listen(SITE_PORT, "127.0.0.1");

  // 2. The packaged app. A leftover server on the port would silently answer in its place.
  if (await fetch(APP_URL).then(() => true, () => false)) fail(`${APP_URL} ya está en uso: cierra la app/servidor que lo ocupa`);
  // ELECTRON_RUN_AS_NODE (set by some editors' terminals) would make Electron behave as plain Node.
  const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
  // Keep the app's own output: if it crashes instead of opening the server, the generic
  // "no respondió" timeout would hide the actual reason (missing lib, sandbox, ...).
  app = spawn(appPath, appArgs, { stdio: ["ignore", "pipe", "pipe"], detached: false, env });
  const capture = (chunk) => {
    appOutput += chunk.toString();
    if (appOutput.length > 20000) appOutput = appOutput.slice(-20000);
  };
  app.stdout?.on("data", capture);
  app.stderr?.on("data", capture);
  await waitFor(APP_URL, 60000);

  // 3. Analyze.
  const { jobId } = await post("/api/analyze", { url: `http://127.0.0.1:${SITE_PORT}/index.html`, executablePath: browserPath });
  const analyzed = await waitJob(jobId, 90000);
  if (analyzed.status !== "done") fail(`analyze terminó en "${analyzed.status}": ${analyzed.error}`);
  const cand = analyzed.candidates?.[0];
  if (!cand) fail("analyze no devolvió candidatos");
  if (!cand.width) fail(`el candidato no trae metadatos de ffprobe (width): ${JSON.stringify(cand).slice(0, 400)}`);
  console.log(`analyze OK: ${cand.mediaUrl} (${cand.width}x${cand.height})`);

  // 4. Download straight into a folder (the Electron "direct-save" mode).
  const dl = await post("/api/download", { url: cand.mediaUrl, kind: cand.kind, headers: cand.headers, outputDir: outDir });
  const downloaded = await waitJob(dl.jobId, 90000);
  if (downloaded.status !== "done") fail(`descarga terminó en "${downloaded.status}": ${downloaded.error}`);
  const files = existsSync(outDir) ? readdirSync(outDir) : [];
  const mp4 = files.find((f) => f.endsWith(".mp4"));
  if (!mp4 || statSync(path.join(outDir, mp4)).size === 0) fail(`no hay .mp4 en ${outDir} (archivos: ${files.join(", ")})`);
  console.log(`download OK: ${mp4} (${statSync(path.join(outDir, mp4)).size} bytes)`);

  console.log("SMOKE OK");
  cleanup();
  process.exit(0);
} catch (err) {
  fail(err instanceof Error ? err.stack : String(err));
}
