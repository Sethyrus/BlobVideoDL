// Local fixture site for regression-testing the sniffer without touching any real website.
//
//   node scripts/fixtures/server.mjs          # serve on :8790 to poke at the pages by hand
//   (scripts/fixtures/run.mjs starts it itself)
//
// Pages (/p/<name>) each reproduce one behaviour real players show; media is generated once with
// the vendored ffmpeg into the OS temp dir. The `node-*` pages simulate a CDN with numbered edge
// nodes (node-0.localhost, node-1.localhost, ...) behaving differently per scenario — the server
// tells nodes apart by the Host header, so it listens dual-stack (`::`).
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, createReadStream, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PORT = 8790;
const MEDIA_VERSION = "v1";

function ffmpegPath() {
  if (process.env.BLOBDL_FFMPEG_PATH) return process.env.BLOBDL_FFMPEG_PATH;
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  return path.join(root, "vendor", "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
}

/** Generates the tiny media files once (HLS, a >2MB mp4, DASH, a master playlist). */
export function ensureMedia() {
  const dir = path.join(tmpdir(), `blobdl-fixtures-${MEDIA_VERSION}`);
  const marker = path.join(dir, ".done");
  if (existsSync(marker)) return dir;

  const ff = ffmpegPath();
  if (!existsSync(ff)) throw new Error(`No se encontró ffmpeg en ${ff}. Ejecuta \`npm install\`.`);
  const run = (args) => execFileSync(ff, ["-loglevel", "error", "-y", ...args], { stdio: "inherit" });
  mkdirSync(path.join(dir, "v", "hls"), { recursive: true });
  mkdirSync(path.join(dir, "v", "dash"), { recursive: true });

  // HLS: mpeg2video because it's native to MPEG-TS (mpeg4 in TS probes with width=0).
  run(["-f", "lavfi", "-i", "testsrc=size=320x240:rate=15", "-f", "lavfi", "-i", "sine", "-t", "6",
       "-c:v", "mpeg2video", "-c:a", "aac", "-f", "hls", "-hls_time", "2", "-hls_list_size", "0",
       "-hls_segment_filename", path.join(dir, "v", "hls", "seg%d.ts"), path.join(dir, "v", "hls", "video.m3u8")]);
  // mp4: noisy on purpose so it clears the 2MB "real file" threshold in filter.ts.
  run(["-f", "lavfi", "-i", "testsrc=size=640x360:rate=25,noise=alls=60:allf=t", "-f", "lavfi", "-i", "sine",
       "-t", "5", "-c:v", "mpeg4", "-q:v", "2", "-c:a", "aac", "-movflags", "+faststart", path.join(dir, "v", "clip.mp4")]);
  run(["-i", path.join(dir, "v", "clip.mp4"), "-c", "copy", "-f", "dash", path.join(dir, "v", "dash", "manifest.mpd")]);
  writeFileSync(path.join(dir, "v", "master.m3u8"),
    "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=320x240\nhls/video.m3u8\n" +
    "#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=640x480\nhls/video.m3u8?q=hi\n");
  writeFileSync(marker, "ok");
  return dir;
}

/** Behaviour of a numbered node per scenario. `undefined` = serve normally. */
const NODE_SCENARIOS = {
  // assigned node (1) accepts and never answers; a sibling serves the same URL -> must move
  dead: { 1: { hang: true } },
  // assigned node dead, siblings reject the token (403) -> must be left alone
  bound: { 1: { hang: true }, other: { forbidden: true } },
  // everything healthy -> must be left alone
  healthy: {},
  // assigned node answers but only after 4s, a sibling is instant -> must move
  slow: { 1: { delayMs: 4000 } },
  // assigned node 0.5s behind an instant sibling: comparable -> must be left alone
  comparable: { 1: { delayMs: 500 } },
};

export function startFixtureServer({ port = DEFAULT_PORT } = {}) {
  const root = ensureMedia();
  const origin = `http://127.0.0.1:${port}`;
  const nodeOrigin = `http://node-1.localhost:${port}`;

  const pages = {
    hls: `<video></video><script>fetch("/v/hls/video.m3u8")</script>`,
    // What hls.js-style players on some CDNs do: the master and media playlists live at URLs with
    // no extension (only Content-Type says "playlist") and the segments have none either.
    noext: `<video></video><script>fetch("/play/MASTER/abc/tok").then(()=>fetch("/play/HD/abc/tok"))</script>`,
    master: `<video></video><script>fetch("/v/master.m3u8")</script>`,
    mp4: `<video></video><script>fetch("/v/clip.mp4",{headers:{Range:"bytes=0-1"}})</script>`,
    dash: `<video></video><script>fetch("/v/dash/manifest.mpd")</script>`,
    // URL only inside a JSON body; the player never requests it (some sites kill the page first)
    jsonbody: `<video></video><script>fetch("/api/resolve")</script>`,
    // URL hidden in a Dean Edwards-packed inline script, never requested
    packed: `<video></video><script>eval(function(p,a,c,k,e,d){return p}('0',10,1,'${origin}/v/hls/video.m3u8?from=packed'.split('|'),0,{}))</script>`,
    iframe: `<iframe src="/p/hls"></iframe>`,
    // a placeholder mp4 and an i18n-style example URL: must all be dropped as junk
    junk: `<video></video><script>fetch("/api/junk");fetch("/blank.mp4")</script>`,
    ...Object.fromEntries(
      Object.keys(NODE_SCENARIOS).map((s) => [`node-${s}`, `<video></video><script>fetch("${nodeOrigin}/n/${s}/v/hls/video.m3u8")</script>`])
    ),
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, origin);
    const host = (req.headers.host || "").split(":")[0];
    const pageMatch = url.pathname.match(/^\/p\/(.+)$/);
    if (pageMatch && pages[pageMatch[1]]) {
      return res.writeHead(200, { "content-type": "text/html" }).end(`<html><body>${pages[pageMatch[1]]}</body></html>`);
    }
    if (url.pathname === "/api/resolve") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ signedVideoUrl: `${origin}/v/hls/video.m3u8?token=abc` }));
    }
    if (url.pathname === "/api/junk") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ placeholder: "https://example.com/video.mp4" }));
    }
    if (url.pathname === "/blank.mp4") return res.writeHead(200, { "content-type": "video/mp4" }).end(Buffer.alloc(1500));

    if (url.pathname.startsWith("/play/") || url.pathname.startsWith("/buffer/")) {
      const hls = path.join(root, "v", "hls");
      if (url.pathname.startsWith("/play/MASTER/")) {
        return res.writeHead(200, { "content-type": "audio/mpegurl" })
          .end("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=320x240\n/play/HD/abc/tok\n");
      }
      if (url.pathname.startsWith("/play/HD/")) {
        const playlist = readFileSync(path.join(hls, "video.m3u8"), "utf8").replace(/seg(\d+)\.ts/g, "/buffer/HD/seg$1");
        return res.writeHead(200, { "content-type": "audio/mpegurl" }).end(playlist);
      }
      const seg = path.join(hls, `${url.pathname.split("/").pop()}.ts`);
      if (!existsSync(seg)) return res.writeHead(404).end();
      return res.writeHead(200, { "content-type": "application/octet-stream" }).end(readFileSync(seg));
    }

    // Static media, optionally behind a numbered-node scenario (/n/<scenario>/v/...)
    let rel = url.pathname;
    let behaviour;
    const nodeMatch = url.pathname.match(/^\/n\/([a-z]+)(\/v\/.*)$/);
    if (nodeMatch && NODE_SCENARIOS[nodeMatch[1]]) {
      rel = nodeMatch[2];
      const node = host.match(/^node-(\d)\.localhost$/)?.[1];
      const sc = NODE_SCENARIOS[nodeMatch[1]];
      behaviour = sc[node] ?? (node !== "1" ? sc.other : undefined);
    }
    const respond = () => {
      if (behaviour?.forbidden) return res.writeHead(403).end("token bound to another node");
      const file = path.join(root, rel);
      if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) return res.writeHead(404).end();
      const size = statSync(file).size;
      const type = file.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : file.endsWith(".mpd") ? "application/dash+xml"
        : file.endsWith(".mp4") || file.endsWith(".m4s") ? "video/mp4" : "video/mp2t";
      const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
      if (range) {
        const start = +range[1], end = Math.min(size - 1, range[2] ? +range[2] : size - 1);
        res.writeHead(206, { "content-type": type, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1, "access-control-allow-origin": "*" });
        return req.method === "HEAD" ? res.end() : createReadStream(file, { start, end }).pipe(res);
      }
      res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes", "access-control-allow-origin": "*" });
      return req.method === "HEAD" ? res.end() : createReadStream(file).pipe(res);
    };
    if (behaviour?.hang) return; // accepts the connection, never answers
    if (behaviour?.delayMs) return void setTimeout(respond, behaviour.delayMs);
    return respond();
  });

  return new Promise((resolve) => server.listen(port, "::", () => resolve({ server, port, pages: Object.keys(pages) })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { port, pages } = await startFixtureServer();
  console.log(`Fixtures en http://127.0.0.1:${port}/p/<nombre> — páginas: ${pages.join(", ")}`);
}
