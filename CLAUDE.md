# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

A personal-use Next.js app that downloads videos served via `blob:`/MediaSource URLs (hls.js, JWPlayer, etc. wrapping HLS) by pasting the page URL that plays them — not the `blob:` URL itself, which is meaningless outside the tab that created it.

The core constraint driving the whole architecture: a `blob:` URL is a pointer into the memory of the specific browser tab/origin that created it. It cannot be fetched by a server, another tab, or any external process. The only way to get the underlying video is to run real code inside that page's own context and observe what it actually requests over the network. See `docs/SITES.md` for which target sites are confirmed working and why.

## Commands

```bash
npm install       # also runs postinstall: downloads Chromium (Playwright, into node_modules/playwright-core/.local-browsers
                   # via PLAYWRIGHT_BROWSERS_PATH=0) and vendors ffmpeg for the host OS (scripts/setup-ffmpeg.mjs)
npm run dev        # Next.js dev server (plain browser at localhost:3000)
npm run build      # production build
npm start          # run the production build
npm run electron:dev  # desktop shell: `next dev` + an Electron window pointed at it, with hot reload
npm run dist:win   # `next build` + electron-builder: produces an NSIS installer and a portable .exe in release/
npx tsc --noEmit   # type-check (no test suite exists yet; electron/*.js is plain JS, not part of this check)
```

There is no linter/test suite configured beyond `next build`'s built-in type checking.

## Architecture

This is a job-based flow, not a single synchronous request — a full run (headless browser boot + downloading a potentially feature-length video) can take minutes, and the UI shows real progress for that whole time.

1. `POST /api/download` (`src/app/api/download/route.ts`) validates the URL, creates a job via `src/lib/jobs.ts` (an in-memory `Map`, kept on `globalThis` so it survives Next dev-mode HMR — fine for a single-process personal tool, not meant to survive a server restart), and immediately returns `{ jobId }`. The actual work runs in a fire-and-forget async function in the same request handler process; this only works because the app runs as a long-lived Node process (`next start`/`next dev`, or the Electron shell's embedded server), not on a serverless platform that would kill the function after the response is sent.
2. `src/lib/extract/browser.ts` (`extractMediaUrl`) launches headless Chromium via Playwright, navigates to the given page URL, and races the page's network responses against a timeout looking for the first `.m3u8`/`.mp4` request. This is a generic sniffer, not a per-site scraper — it has worked out of the box on every target site tried so far, with no site-specific extraction code.
3. `src/lib/extract/ffmpeg.ts` (`downloadToMp4`) takes that media URL plus the original request headers (Referer/User-Agent/etc — CDN tokens are sometimes bound to them) and shells out to ffmpeg with `-progress pipe:1` to download and remux into a single `.mp4`. It parses ffmpeg's own reported input `Duration:` (stderr) against the streamed `out_time_us=` progress lines (stdout) to compute a real percentage — not a fake/animated bar.
4. `GET /api/download/[jobId]/stream` is a Server-Sent Events endpoint that polls the in-memory job every 400ms and pushes `{status, message, percent, error, savedPath}` until the job reaches `done`/`cancelled`/`error`.
5. Two mutually exclusive output modes, chosen per-request by whether the client sends `outputDir`:
   - **Plain-browser mode** (no `outputDir`): ffmpeg writes to a temp dir; `GET /api/download/[jobId]/file` streams the finished file and deletes the temp dir once the response stream closes; `src/lib/jobs.ts` also schedules a 30-minute orphan cleanup in case the client abandons the job before ever fetching the file.
   - **Direct-save mode** (`outputDir` given, from the Electron shell's folder picker): ffmpeg writes straight into that directory. There's no temp dir, no `/file` fetch, and no orphan cleanup — the file is the user's real destination, not a temp artifact, so nothing auto-deletes it.
6. Every job gets an `AbortController` (`src/lib/jobs.ts`'s `registerAbortController`/`cancelJob`), threaded through as a `signal` into both `extractMediaUrl` and `downloadToMp4`. `POST /api/download/[jobId]/cancel` just calls `.abort()`; the running job itself is what kills the Playwright browser or the ffmpeg child process, deletes whatever partial output existed, and reports `status: "cancelled"` — cancellation is cooperative and asynchronous, not instantaneous.
7. `src/app/page.tsx` POSTs to start the job, opens an `EventSource` on the stream endpoint to drive the progress bar and a "Cancelar" button, and either fetches `/file` (plain-browser mode) or just displays `savedPath` (direct-save mode) once it sees `status: "done"`.

### Desktop shell (Electron)

`electron/main.js` wraps the same Next.js app as a desktop executable. The key points:

- **No separate `next start` child process.** `main.js` uses Next's programmatic API (`next({ dev: false, dir }).prepare()` + a plain `http.createServer`) to run the server *inside* Electron's own main process, only when `app.isPackaged`. In `npm run electron:dev`, Electron just points a `BrowserWindow` at the real `next dev` server on `localhost:3000` — no embedded server involved, so UI changes hot-reload normally.
- **`electron/preload.js`** exposes `window.electronAPI` (`chooseDirectory`, `getLastDirectory`) via `contextBridge`, with `contextIsolation: true` / `nodeIntegration: false`. `page.tsx` feature-detects this at runtime to decide whether to show the folder-picker UI and send `outputDir`.
- **Native binaries don't travel through the app package by default** — two different mechanisms handle this:
  - ffmpeg: `main.js` sets `BLOBDL_FFMPEG_PATH` (read by `ffmpeg.ts`) to `process.resourcesPath/ffmpeg/...` when packaged, matching the `extraResources` entry in `package.json`'s `build` config.
  - Playwright's Chromium: installed with `PLAYWRIGHT_BROWSERS_PATH=0` (see the `postinstall` script), which puts it inside `node_modules/playwright-core/.local-browsers` — i.e. it just travels along with `node_modules` (which `build.files` already includes) with no extra config needed.
- **`asar: false`** in the `build` config is required, not optional — both the ffmpeg binary and Playwright's Chromium must remain real executable files on disk; they can't be spawned from inside an `.asar` archive.
- `scripts/setup-ffmpeg.mjs` picks the BtbN/FFmpeg-Builds archive matching `process.platform` — run it (via `npm install`) on the OS you're packaging for. It only knows about `linux`/`win32` today; BtbN doesn't publish macOS builds, so mac packaging needs a different ffmpeg source if it's ever added.
- **`build.win.target` is `["nsis", "portable"]`** — `npm run dist:win` produces both a normal installer and a self-contained single-file `.exe` (electron-builder's "portable" target: self-extracts to a temp folder on each launch, no install/admin rights needed). The whole Electron pipeline (main process boot, preload/IPC bridge, embedded Next server, a real download+cancel through it) has been verified on Linux with a real `BrowserWindow`; the actual Windows packaging step (`electron-builder --win`) itself has not been run yet since that needs a Windows host — treat a first `dist:win` run as still needing a smoke test, not as a known-working path.

### Things that look like bugs but are deliberate

- **`navigator.webdriver` is masked via `addInitScript`** in `browser.ts`. Several target sites detect default Playwright/Chromium automation and refuse to initialize their player when they see it. Do not remove this.
- **ffmpeg is NOT installed via the `ffmpeg-static` or `@ffmpeg-installer/ffmpeg` npm packages.** Those bundle old static builds (johnvansickle.com, gnutls-based) that segfault the instant they try to open *any* network input — HTTP or HTTPS — on this project's target environment. `scripts/setup-ffmpeg.mjs` instead downloads a current build from BtbN/FFmpeg-Builds into `vendor/ffmpeg/ffmpeg` (gitignored, wired into `postinstall`). If ffmpeg calls start segfaulting again, this is the first thing to check — do not "fix" it by reintroducing those npm packages.
- **No per-site extractor modules exist (yet).** The generic sniffer in `browser.ts` has been enough for every confirmed-working site. Only add site-specific logic (custom click sequences, header overrides, MSE `appendBuffer` interception as a fallback for sites that never expose a plain network URL) when a real target site actually needs it, and keep it isolated rather than complicating the generic path.

### Hard limits (not bugs to fix)

- **DRM-protected streams (Widevine/PlayReady/FairPlay) are out of scope.** Segments are encrypted end-to-end; capturing bytes without the device-bound license keys produces nothing usable, regardless of extraction technique.
- Target sites can change their obfuscation or anti-automation checks at any time. This tool is closer in spirit to yt-dlp (a maintained set of extraction heuristics) than to a permanent, universal solution — treat new breakage as expected maintenance, not a regression in this codebase.

## Keeping docs in sync

`docs/SITES.md` tracks which target sites are confirmed working, which are broken/untested, and why. Update it whenever you validate or break support for a site — it's the living state that changes fast; this file (CLAUDE.md) should stay focused on architecture that doesn't.
