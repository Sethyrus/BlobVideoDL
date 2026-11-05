import { chromium, type Frame, type Page, type Response } from "playwright";
import { resolveBrowserExecutable } from "./browser-path";
import { CdpLaunchError, extractWithCdp } from "./cdp-sniffer";
import {
  INTERACTIVE_GRACE_MS,
  MAX_SNIFF_BODY_BYTES,
  MEDIA_URL_RE,
  SNIFFABLE_CONTENT_TYPE_RE,
  USER_AGENT,
  candidatesFromHtmls,
  cleanPageTitle,
  createCollector,
  defaultHeadersFor,
  kindOf,
  manifestKindFromMime,
  makeAbortError,
  mergeCandidates,
  urlsFromBody,
  type ExtractionResult,
  type MediaCandidate,
} from "./sniff-core";

export type { MediaCandidate } from "./sniff-core";

/** Which engine drives the browser: Playwright (full-featured, but its CDP use is detectable) or the minimal Network-only CDP client. */
export type SniffEngine = "playwright" | "cdp";


// Some players only start (and expose the stream) after a user gesture on a
// play control inside an iframe — sometimes behind an automatic challenge the
// client solves itself (proof-of-work). If no real media request has been seen
// by these offsets after navigation, poke the frames' play controls.
const PLAYER_POKE_DELAYS_MS = [3000, 9000, 15000];
const PLAY_CONTROL_SELECTOR = "video, [class*='play' i], [role='button']";
// Never poke inside a known captcha/consent widget — clicking blindly into one of
// these mid-challenge can corrupt or reset it instead of starting the player.
const UNSAFE_FRAME_HOST_RE = /(?:recaptcha|hcaptcha|turnstile|challenges\.cloudflare\.com)/i;

/**
 * Loads a page that plays video via blob:/MediaSource (hls.js, JWPlayer, Plyr, ...) in
 * a real headless browser and gathers every .m3u8/.mp4 candidate it can find, from
 * three vantage points:
 *
 * 1. Network requests whose URL is itself a media URL (classic sniffing). Masking
 *    navigator.webdriver is required — several embed hosts refuse to initialize the
 *    player when they detect automation.
 * 2. Response bodies of text-like responses (some sites resolve their stream via an
 *    internal API whose JSON carries the signed .m3u8, and its anti-bot scripts
 *    navigate the page away before the player ever requests the manifest).
 * 3. Frame HTML, scanned unconditionally and merged with whatever network turned up
 *    (some players ship the signed URL obfuscated with the Dean Edwards packer inside
 *    the player iframe; its JWPlayer setup races its own jwplayer.js load and
 *    sometimes never starts, so nothing hits the network — but a single unrelated
 *    network hit elsewhere on the page must not suppress this scan).
 *
 * Callers are expected to run the results through filter.ts — raw candidates include
 * player placeholders (e.g. Plyr's blank.mp4 baked into its own JS bundle).
 */
export async function extractMediaCandidates(
  pageUrl: string,
  opts: {
    timeoutMs?: number;
    signal?: AbortSignal;
    headless?: boolean;
    executablePath?: string;
    incognito?: boolean;
    userAgent?: string;
    /**
     * Defaults to "playwright" for unattended analysis and "cdp" for manual (headed) mode:
     * a human has to be able to use the page, and some sites blank it the moment they
     * detect Playwright's CDP footprint (see cdp-sniffer.ts).
     */
    engine?: SniffEngine;
  } = {}
): Promise<ExtractionResult> {
  const timeoutMs = opts.timeoutMs ?? 25000;
  const signal = opts.signal;
  const headless = opts.headless ?? true;
  const incognito = opts.incognito ?? false;
  const customUserAgent = opts.userAgent;

  if (signal?.aborted) throw makeAbortError();

  // Throws a user-facing error (surfaced as the job's error) if no usable browser exists.
  const executablePath = resolveBrowserExecutable(opts.executablePath);

  const engine = opts.engine ?? (headless ? "playwright" : "cdp");
  if (engine === "cdp") {
    try {
      return await extractWithCdp(pageUrl, {
        executablePath,
        headless,
        timeoutMs,
        signal,
        incognito,
        userAgent: customUserAgent,
      });
    } catch (err) {
      // Only a failure to start/attach the browser falls back to Playwright; anything
      // that happened after navigation started (including cancellation) is the result.
      if (!(err instanceof CdpLaunchError) || signal?.aborted) throw err;
      console.warn(`[sniffer] el motor CDP no pudo arrancar (${err.message}); se usa Playwright.`);
    }
  }

  const launchArgs: string[] = [];
  if (incognito) launchArgs.push("--incognito");

  const browser = await chromium.launch({
    headless,
    executablePath,
    ...(launchArgs.length > 0 ? { args: launchArgs } : {}),
  });

  const onAbort = () => {
    browser.close().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort);

  try {
    // A fixed viewport would letterbox a real visible window; let it use the OS
    // window's natural size instead so the user can comfortably solve a captcha.
    const context = await browser.newContext({
      userAgent: customUserAgent || USER_AGENT,
      ...(headless ? {} : { viewport: null }),
    });
    const page = await context.newPage();

    context.on("page", (popup) => {
      if (popup !== page) popup.close().catch(() => {});
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });

    const collection = collectNetworkCandidates(page, pageUrl, timeoutMs, {
      signal,
      graceMs: headless ? undefined : INTERACTIVE_GRACE_MS,
    });

    // Some sites only start the player (and thus expose the stream) on user gesture.
    let navigationError: Error | null = null;
    await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs }).catch((err) => {
      navigationError = err instanceof Error ? err : new Error(String(err));
    });

    // These automated pokes exist for the unattended flow (self-solving PoW-gated
    // players). In manual mode a real user is driving the page — poking blindly
    // clicks into whatever frame sits at those coordinates, including a mid-solve
    // verification challenge.
    if (headless) {
      try {
        await page.mouse.click(200, 200);
      } catch {
        // some sites don't need/allow this; ignore
      }
    }

    const pokeTimers = headless
      ? PLAYER_POKE_DELAYS_MS.map((delay) =>
          setTimeout(() => {
            if (!collection.hasNetworkFind()) void pokePlayControls(page);
          }, delay)
        )
      : [];

    // A hard navigation failure (DNS down, redirect loop, dead host) means nothing is
    // ever going to show up on the network — stop waiting out the rest of the
    // collection window instead of burning the full timeout before reporting nothing.
    if (navigationError) collection.finishNow();

    try {
      let candidates = await collection.done;
      if (signal?.aborted) throw makeAbortError();

      if (candidates.length === 0 && navigationError) {
        // Playwright's own error carries a multi-line, ANSI-colored "Call log" — only
        // the first line is a human-readable reason (e.g. "net::ERR_NAME_NOT_RESOLVED").
        const reason = (navigationError as Error).message.split("\n")[0].replace(/^page\.goto:\s*/, "");
        throw new Error(`No se pudo cargar la página (${reason}). Comprueba la URL o tu conexión.`);
      }

      const frameCandidates = await extractFromFrames(page, pageUrl).catch(() => []);
      candidates = mergeCandidates(candidates, frameCandidates);
      if (signal?.aborted) throw makeAbortError();
      const pageTitle = cleanPageTitle(await page.title().catch(() => ""));
      return { candidates, pageTitle };
    } finally {
      for (const timer of pokeTimers) clearTimeout(timer);
    }
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await browser.close().catch(() => {});
  }
}

function collectNetworkCandidates(
  page: Page,
  pageUrl: string,
  timeoutMs: number,
  opts: { signal?: AbortSignal; graceMs?: number } = {}
): { done: Promise<MediaCandidate[]>; hasNetworkFind: () => boolean; finishNow: () => void } {
  const collector = createCollector(timeoutMs, opts);

  page.on("response", (res) => {
    if (collector.isFinished()) return;
    const url = res.url();
    if (MEDIA_URL_RE.test(url)) {
      collector.add({
        mediaUrl: url,
        headers: defaultHeadersFor(pageUrl),
        kind: kindOf(url),
        source: "network",
      });
      return;
    }
    const manifestKind = manifestKindFromMime(res.headers()["content-type"]);
    if (manifestKind) {
      collector.add({ mediaUrl: url, headers: defaultHeadersFor(pageUrl), kind: manifestKind, source: "network" });
      return;
    }
    void sniffResponseBody(res).then((urls) => {
      for (const mediaUrl of urls) {
        collector.add({
          mediaUrl,
          headers: defaultHeadersFor(pageUrl),
          kind: kindOf(mediaUrl),
          source: "body",
        });
      }
    });
  });

  return { done: collector.done, hasNetworkFind: collector.hasNetworkFind, finishNow: collector.finishNow };
}

/**
 * Clicks the first few play-looking controls of every frame. Generic heuristic —
 * sites that gate playback behind a "click to prove you're human" overlay usually
 * solve their own challenge (PoW/captcha token) right after and start the player.
 */
async function pokePlayControls(page: Page): Promise<void> {
  for (const frame of page.frames()) {
    if (isUnsafeFrame(frame)) continue;
    const controls = frame.locator(PLAY_CONTROL_SELECTOR);
    const count = Math.min(await controls.count().catch(() => 0), 3);
    for (let i = 0; i < count; i++) {
      try {
        await controls.nth(i).click({ timeout: 1500, force: true });
      } catch {
        // Not clickable / frame gone — try the next one.
      }
    }
  }
}

function isUnsafeFrame(frame: Frame): boolean {
  try {
    return UNSAFE_FRAME_HOST_RE.test(new URL(frame.url()).hostname);
  } catch {
    return false;
  }
}

/**
 * Reads a text-like response body and looks for media URLs in it. Some sites
 * fetch the signed stream URL via an internal API whose JSON response
 * never shows up as a media request (their anti-bot scripts kill the page before
 * the player starts), so the URL is only visible inside the response body.
 */
async function sniffResponseBody(res: Response): Promise<string[]> {
  try {
    const contentType = res.headers()["content-type"] ?? "";
    if (!SNIFFABLE_CONTENT_TYPE_RE.test(contentType)) return [];
    const length = parseInt(res.headers()["content-length"] ?? "", 10);
    if (Number.isInteger(length) && length > MAX_SNIFF_BODY_BYTES) return [];
    const body = await res.text();
    if (body.length > MAX_SNIFF_BODY_BYTES) return [];
    return urlsFromBody(body);
  } catch {
    // Frame navigated away or body already discarded — nothing to sniff here.
    return [];
  }
}

/**
 * Scans every frame's HTML for media URLs, unpacking Dean Edwards-packed inline
 * scripts. Last resort when the network sniffer finds nothing because the site's
 * player failed to start on its own.
 */
async function extractFromFrames(page: Page, pageUrl: string): Promise<MediaCandidate[]> {
  const htmls: string[] = [];
  for (const frame of page.frames()) {
    const html = await frame.content().catch(() => null);
    if (html) htmls.push(html);
  }
  return candidatesFromHtmls(htmls, defaultHeadersFor(pageUrl));
}
