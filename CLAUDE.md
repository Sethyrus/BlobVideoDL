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

Request flow for `POST /api/download` (`src/app/api/download/route.ts`):

1. `src/lib/extract/browser.ts` (`extractMediaUrl`) launches headless Chromium via Playwright, navigates to the given page URL, and races the page's network responses against a timeout looking for the first `.m3u8`/`.mp4` request. This is a generic sniffer, not a per-site scraper — it has worked out of the box on every target site tried so far, with no site-specific extraction code.
2. `src/lib/extract/ffmpeg.ts` (`downloadToMp4`) takes that media URL plus the original request headers (Referer/User-Agent/etc — CDN tokens are sometimes bound to them) and shells out to ffmpeg to download and remux into a single `.mp4`.
3. The route streams the resulting file back and deletes the temp dir once the stream closes. There is no job queue or progress tracking — this is a single-user local tool, so a synchronous request that can take minutes (headless browser boot + full video download) is an acceptable tradeoff, not an oversight.

### Things that look like bugs but are deliberate

- **`navigator.webdriver` is masked via `addInitScript`** in `browser.ts`. Several target sites detect default Playwright/Chromium automation and refuse to initialize their player when they see it. Do not remove this.
- **ffmpeg is NOT installed via the `ffmpeg-static` or `@ffmpeg-installer/ffmpeg` npm packages.** Those bundle old static builds (johnvansickle.com, gnutls-based) that segfault the instant they try to open *any* network input — HTTP or HTTPS — on this project's target environment. `scripts/setup-ffmpeg.mjs` instead downloads a current build from BtbN/FFmpeg-Builds into `vendor/ffmpeg/ffmpeg` (gitignored, wired into `postinstall`). If ffmpeg calls start segfaulting again, this is the first thing to check — do not "fix" it by reintroducing those npm packages.
- **No per-site extractor modules exist (yet).** The generic sniffer in `browser.ts` has been enough for every confirmed-working site. Only add site-specific logic (custom click sequences, header overrides, MSE `appendBuffer` interception as a fallback for sites that never expose a plain network URL) when a real target site actually needs it, and keep it isolated rather than complicating the generic path.

### Hard limits (not bugs to fix)

- **DRM-protected streams (Widevine/PlayReady/FairPlay) are out of scope.** Segments are encrypted end-to-end; capturing bytes without the device-bound license keys produces nothing usable, regardless of extraction technique.
- Target sites can change their obfuscation or anti-automation checks at any time. This tool is closer in spirit to yt-dlp (a maintained set of extraction heuristics) than to a permanent, universal solution — treat new breakage as expected maintenance, not a regression in this codebase.

## Keeping docs in sync

`docs/SITES.md` tracks which target sites are confirmed working, which are broken/untested, and why. Update it whenever you validate or break support for a site — it's the living state that changes fast; this file (CLAUDE.md) should stay focused on architecture that doesn't.
