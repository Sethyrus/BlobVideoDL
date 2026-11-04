// Regression check for the sniffer: runs every fixture page through a RUNNING app
// (`npm run dev`) and compares the candidates it returns with scripts/fixtures/expected.json.
//
//   node scripts/fixtures/run.mjs [--app http://localhost:3000] [--browser <path>]
//                                 [--engine playwright|cdp] [--manual] [--only a,b]
//
//   --browser  executable to drive (needed on a machine with neither Chrome nor Edge)
//   --engine   force a sniffing engine (default: the app's own default for the mode)
//   --manual   run in manual (visible window) mode; skips `packed`, which has no network hit
//              and therefore waits out the full 5-minute manual window by design
//   --only     comma-separated page names
//
// Exit code 0 = every case matched. The node-* cases need `*.localhost` to resolve (it does on
// macOS and most Linux; not guaranteed on Windows) and are skipped with a note otherwise.
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFixtureServer, DEFAULT_PORT } from "./server.mjs";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const app = (opt("app") ?? "http://localhost:3000").replace(/\/$/, "");
const browser = opt("browser");
const engine = opt("engine");
const manual = args.includes("--manual");
const only = opt("only")?.split(",");

const expected = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "expected.json"), "utf8"));
const { server, port } = await startFixtureServer({ port: DEFAULT_PORT });

let nodesResolve = true;
try {
  await lookup("node-1.localhost");
} catch {
  nodesResolve = false;
}

function describe(candidate) {
  const u = new URL(candidate.mediaUrl);
  const node = u.hostname.match(/^node-\d/)?.[0];
  return `${candidate.kind} ${node ? node + " " : ""}${u.pathname}${u.search} ${candidate.width ?? "-"}x${candidate.height ?? "-"}`;
}

async function analyze(page) {
  const body = { url: `http://127.0.0.1:${port}/p/${page}` };
  if (browser) body.executablePath = browser;
  if (engine) body.engine = engine;
  if (manual) body.interactive = true;
  const started = await fetch(`${app}/api/analyze`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!started.ok) throw new Error(`/api/analyze respondió ${started.status}`);
  const { jobId } = await started.json();
  const stream = await fetch(`${app}/api/download/${jobId}/stream`, { signal: AbortSignal.timeout(180000) });
  let buffer = "";
  for await (const chunk of stream.body) {
    buffer += new TextDecoder().decode(chunk);
    const events = buffer.split("\n\n");
    buffer = events.pop();
    for (const ev of events) {
      const line = ev.split("\n").find((l) => l.startsWith("data: "));
      if (!line) continue;
      const data = JSON.parse(line.slice(6));
      if (["done", "error", "cancelled"].includes(data.status)) return data;
    }
  }
  throw new Error("el stream terminó sin estado final");
}

let failed = 0;
let skipped = 0;
for (const page of Object.keys(expected)) {
  if (only && !only.includes(page)) continue;
  if (page.startsWith("node-") && !nodesResolve) { console.log(`SKIP  ${page} (node-1.localhost no resuelve en este sistema)`); skipped++; continue; }
  if (manual && page === "packed") { console.log(`SKIP  ${page} (en manual espera la ventana completa de 5 min, por diseño)`); skipped++; continue; }
  const started = Date.now();
  let ok = false;
  let got;
  try {
    const result = await analyze(page);
    got = result.status === "done" ? result.candidates.map(describe).sort() : { error: result.error };
    const want = expected[page];
    ok = Array.isArray(want)
      ? Array.isArray(got) && JSON.stringify(got) === JSON.stringify([...want].sort())
      : !Array.isArray(got) && typeof got.error === "string" && got.error.includes(want.error);
  } catch (err) {
    got = { error: String(err) };
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`${ok ? "OK   " : "FALLA"} ${page.padEnd(16)} (${seconds}s)`);
  if (!ok) {
    failed++;
    console.log(`        esperado: ${JSON.stringify(expected[page])}\n        obtenido: ${JSON.stringify(got)}`);
  }
}
server.close();
console.log(failed === 0 ? `\nTodo correcto${skipped ? ` (${skipped} omitidos)` : ""}.` : `\n${failed} caso(s) con diferencias.`);
process.exit(failed === 0 ? 0 : 1);
