# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

A personal-use Next.js app that downloads videos served via `blob:`/MediaSource URLs (hls.js, JWPlayer, etc. wrapping HLS) by pasting the page URL that plays them — not the `blob:` URL itself, which is meaningless outside the tab that created it.

The core constraint driving the whole architecture: a `blob:` URL is a pointer into the memory of the specific browser tab/origin that created it. It cannot be fetched by a server, another tab, or any external process. The only way to get the underlying video is to run real code inside that page's own context and observe what it actually requests over the network. See `docs/SITES.md` for which target sites are confirmed working and why.

## Commands

```bash
npm install     # also runs postinstall: downloads Chromium (Playwright) and vendors ffmpeg (scripts/setup-ffmpeg.mjs)
npm run dev     # Next.js dev server
npm run build   # production build
npm start       # run the production build
npx tsc --noEmit  # type-check (no test suite exists yet)
```

There is no linter/test suite configured beyond `next build`'s built-in type checking.

## Architecture

This is a job-based flow, not a single synchronous request — a full run (headless browser boot + downloading a potentially feature-length video) can take minutes, and the UI shows real progress for that whole time.

1. `POST /api/download` (`src/app/api/download/route.ts`) validates the URL, creates a job via `src/lib/jobs.ts` (an in-memory `Map`, kept on `globalThis` so it survives Next dev-mode HMR — fine for a single-process personal tool, not meant to survive a server restart), and immediately returns `{ jobId }`. The actual work runs in a fire-and-forget async function in the same request handler process; this only works because the app runs as a long-lived Node process (`next start`/`next dev`), not on a serverless platform that would kill the function after the response is sent.
2. `src/lib/extract/browser.ts` (`extractMediaUrl`) launches headless Chromium via Playwright, navigates to the given page URL, and races the page's network responses against a timeout looking for the first `.m3u8`/`.mp4` request. This is a generic sniffer, not a per-site scraper — it has worked out of the box on every target site tried so far, with no site-specific extraction code.
3. `src/lib/extract/ffmpeg.ts` (`downloadToMp4`) takes that media URL plus the original request headers (Referer/User-Agent/etc — CDN tokens are sometimes bound to them) and shells out to ffmpeg with `-progress pipe:1` to download and remux into a single `.mp4`. It parses ffmpeg's own reported input `Duration:` (stderr) against the streamed `out_time_us=` progress lines (stdout) to compute a real percentage — not a fake/animated bar.
4. `GET /api/download/[jobId]/stream` is a Server-Sent Events endpoint that polls the in-memory job every 400ms and pushes `{status, message, percent, error}` until the job reaches `done`/`error`.
5. `GET /api/download/[jobId]/file` streams the finished file and deletes its temp dir once the response stream closes. `src/lib/jobs.ts` also schedules a 30-minute orphan cleanup in case the client abandons the job before ever fetching the file.
6. `src/app/page.tsx` POSTs to start the job, opens an `EventSource` on the stream endpoint to drive the progress bar, and only fetches `/file` once it sees `status: "done"`.

### Things that look like bugs but are deliberate

- **`navigator.webdriver` is masked via `addInitScript`** in `browser.ts`. Several target sites detect default Playwright/Chromium automation and refuse to initialize their player when they see it. Do not remove this.
- **ffmpeg is NOT installed via the `ffmpeg-static` or `@ffmpeg-installer/ffmpeg` npm packages.** Those bundle old static builds (johnvansickle.com, gnutls-based) that segfault the instant they try to open *any* network input — HTTP or HTTPS — on this project's target environment. `scripts/setup-ffmpeg.mjs` instead downloads a current build from BtbN/FFmpeg-Builds into `vendor/ffmpeg/ffmpeg` (gitignored, wired into `postinstall`). If ffmpeg calls start segfaulting again, this is the first thing to check — do not "fix" it by reintroducing those npm packages.
- **No per-site extractor modules exist (yet).** The generic sniffer in `browser.ts` has been enough for every confirmed-working site. Only add site-specific logic (custom click sequences, header overrides, MSE `appendBuffer` interception as a fallback for sites that never expose a plain network URL) when a real target site actually needs it, and keep it isolated rather than complicating the generic path.

### Hard limits (not bugs to fix)

- **DRM-protected streams (Widevine/PlayReady/FairPlay) are out of scope.** Segments are encrypted end-to-end; capturing bytes without the device-bound license keys produces nothing usable, regardless of extraction technique.
- Target sites can change their obfuscation or anti-automation checks at any time. This tool is closer in spirit to yt-dlp (a maintained set of extraction heuristics) than to a permanent, universal solution — treat new breakage as expected maintenance, not a regression in this codebase.

## Keeping docs in sync

`docs/SITES.md` tracks which target sites are confirmed working, which are broken/untested, and why. Update it whenever you validate or break support for a site — it's the living state that changes fast; this file (CLAUDE.md) should stay focused on architecture that doesn't.
