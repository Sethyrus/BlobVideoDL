import { chromium, type Page, type Response } from "playwright";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

// .mpd is a MPEG-DASH manifest — the DASH equivalent of an HLS master playlist.
const MEDIA_URL_RE = /\.(m3u8|mp4|mpd)(\?|$)/i;
// Global so one body can yield several distinct candidates (master playlists, ad-free
// site configs listing multiple renditions, ...).
// Global + greedy: bodies often embed media URLs mid-path (the site signs its
// streams as .../video.mp4/video.m3u8?md5=...), and a lazy match would truncate
// them at the first extension. Greedy is safe because every legal separator
// (quote, whitespace, angle bracket) is already excluded from the character class.
const MEDIA_URL_FULL_RE = /https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4|mpd)(?:\?[^\s"'<>\\]*)?/gi;
const PACKED_SCRIPT_RE =
  /eval\(function\(p,a,c,k,e,[dr]?\)\{.*?\}\('(.*?)',(\d+),(\d+),'(.*?)'\.split\('\|'\)/s;
// Only inspect bodies we can reasonably scan as text (API JSON responses, HTML,
// inline scripts); skip binaries and anything suspiciously large.
const SNIFFABLE_CONTENT_TYPE_RE = /(?:application|text)\/(?:json|plain|javascript|x-javascript)/i;
const MAX_SNIFF_BODY_BYTES = 2 * 1024 * 1024;
const MAX_URLS_PER_BODY = 10;

// Collecting every candidate means we can't resolve on first match. Instead, once the
// first one shows up we keep listening for a short grace window to catch slower
// arrivals (the site's resolve-API response, quality variants) and then stop, rather
// than always burning the whole timeout. Each *new* candidate resets the window,
// bounded overall by timeoutMs. The minimum window keeps junk body matches (i18n
// placeholders, player configs) from closing collection before a click-gated player
// even had the chance to start.
const FIRST_FOUND_GRACE_MS = 6000;
const MIN_COLLECT_MS = 12000;
// In interactive (headed) mode the first candidate after a solved captcha is often a
// real pre-roll/mid-roll ad, not the target content — give it enough room to finish
// playing before closing collection, instead of the short grace window meant for the
// unattended flow.
const INTERACTIVE_GRACE_MS = 60000;
// Some players only start (and expose the stream) after a user gesture on a
// play control inside an iframe — sometimes behind an automatic challenge the
// client solves itself (proof-of-work). If no real media request has been seen
// by these offsets after navigation, poke the frames' play controls.
const PLAYER_POKE_DELAYS_MS = [3000, 9000, 15000];
const PLAY_CONTROL_SELECTOR = "video, [class*='play' i], [role='button']";

export interface MediaCandidate {
  mediaUrl: string;
  headers: Record<string, string>;
  kind: "hls" | "mp4" | "dash";
  source: "network" | "body" | "page";
}

/**
 * Loads a page that plays video via blob:/MediaSource (hls.js, JWPlayer, Plyr, ...) in
 * a real headless browser and gathers every .m3u8/.mp4 candidate it can find, from
 * three vantage points:
 *
 * 1. Network requests whose URL is itself a media URL (classic sniffing). Masking
 *    navigator.webdriver is required — several embed hosts refuse to initialize the
 *    player when they detect automation.
 * 2. Response bodies of text-like responses (example.net resolves its stream via an
 *    internal API whose JSON carries the signed .m3u8, and its anti-bot scripts
 *    navigate the page away before the player ever requests the manifest).
 * 3. Frame HTML as a last resort (packed-site.example ships the signed URL obfuscated with
 *    the Dean Edwards packer inside the player iframe; its JWPlayer setup races its
 *    own jwplayer.js load and sometimes never starts, so nothing hits the network).
 *
 * Callers are expected to run the results through filter.ts — raw candidates include
 * player placeholders (e.g. Plyr's blank.mp4 baked into its own JS bundle).
 */
export async function extractMediaCandidates(
  pageUrl: string,
  opts: { timeoutMs?: number; signal?: AbortSignal; headless?: boolean } = {}
): Promise<MediaCandidate[]> {
  const timeoutMs = opts.timeoutMs ?? 25000;
  const signal = opts.signal;
  const headless = opts.headless ?? true;

  if (signal?.aborted) throw makeAbortError();

  const browser = await chromium.launch({ headless });

  const onAbort = () => {
    browser.close().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort);

  try {
    // A fixed viewport would letterbox a real visible window; let it use the OS
    // window's natural size instead so the user can comfortably solve a captcha.
    const context = await browser.newContext({
      userAgent: USER_AGENT,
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
    await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs }).catch(() => {});

    // These automated pokes exist for the unattended flow (self-solving PoW-gated
    // players). In interactive mode a real user is driving the page — poking blindly
    // clicks into whatever frame sits at those coordinates, including a captcha
    // challenge iframe mid-solve.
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

    try {
      let candidates = await collection.done;

      if (signal?.aborted) throw makeAbortError();
      if (candidates.length === 0) {
        candidates = await extractFromFrames(page, pageUrl);
      }
      if (signal?.aborted) throw makeAbortError();
      return candidates;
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

function makeAbortError(): Error {
  const err = new Error("Extracción cancelada.");
  err.name = "AbortError";
  return err;
}

function collectNetworkCandidates(
  page: Page,
  pageUrl: string,
  timeoutMs: number,
  opts: { signal?: AbortSignal; graceMs?: number } = {}
): { done: Promise<MediaCandidate[]>; hasNetworkFind: () => boolean } {
  const { signal, graceMs = FIRST_FOUND_GRACE_MS } = opts;
  const start = Date.now();
  const seen = new Set<string>();
  const found: MediaCandidate[] = [];
  let networkFound = false;
  // A manifest (hls/dash) candidate *is* the stream — once we have one, no need to
  // keep waiting out the long interactive grace window meant for a pre-roll ad.
  let manifestFound = false;
  let finished = false;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (graceTimer) clearTimeout(graceTimer);
    signal?.removeEventListener("abort", finish);
    resolvePromise(found);
  };

  let resolvePromise!: (value: MediaCandidate[]) => void;
  const done = new Promise<MediaCandidate[]>((resolve) => {
    resolvePromise = resolve;
  });

  const timer = setTimeout(finish, timeoutMs);
  // Without this, cancelling only closes the browser — collection.done still
  // hangs until timeoutMs, which is minutes long in interactive mode.
  signal?.addEventListener("abort", finish);

  /** Resets the grace window on every genuinely new candidate, never closing
   *  before MIN_COLLECT_MS so early junk can't starve a slow player. */
  const scheduleGraceClose = () => {
    if (graceTimer) clearTimeout(graceTimer);
    const effectiveGrace = manifestFound ? FIRST_FOUND_GRACE_MS : graceMs;
    const remaining = Math.max(effectiveGrace, MIN_COLLECT_MS - (Date.now() - start));
    graceTimer = setTimeout(finish, remaining);
  };

  const add = (candidate: MediaCandidate) => {
    if (finished || seen.has(candidate.mediaUrl)) return;
    seen.add(candidate.mediaUrl);
    found.push(candidate);
    if (candidate.source === "network") networkFound = true;
    if (candidate.kind === "hls" || candidate.kind === "dash") manifestFound = true;
    scheduleGraceClose();
  };

  page.on("response", (res) => {
    if (finished) return;
    const url = res.url();
    if (MEDIA_URL_RE.test(url)) {
      add({
        mediaUrl: url,
        headers: resultFor(url, pageUrl).headers,
        kind: kindOf(url),
        source: "network",
      });
      return;
    }
    void sniffResponseBody(res).then((urls) => {
      for (const mediaUrl of urls) {
        add({
          mediaUrl,
          headers: resultFor(mediaUrl, pageUrl).headers,
          kind: kindOf(mediaUrl),
          source: "body",
        });
      }
    });
  });

  return { done, hasNetworkFind: () => networkFound };
}

/**
 * Clicks the first few play-looking controls of every frame. Generic heuristic —
 * sites that gate playback behind a "click to prove you're human" overlay usually
 * solve their own challenge (PoW/captcha token) right after and start the player.
 */
async function pokePlayControls(page: Page): Promise<void> {
  for (const frame of page.frames()) {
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

/**
 * Reads a text-like response body and looks for media URLs in it. Sites like
 * example.net fetch the signed stream URL via an internal API whose JSON response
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
    return [...body.matchAll(MEDIA_URL_FULL_RE)]
      .map((m) => m[0])
      .slice(0, MAX_URLS_PER_BODY);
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
  const candidates: MediaCandidate[] = [];
  const push = (mediaUrl: string) => {
    if (candidates.some((c) => c.mediaUrl === mediaUrl)) return;
    candidates.push({
      mediaUrl,
      headers: resultFor(mediaUrl, pageUrl).headers,
      kind: kindOf(mediaUrl),
      source: "page",
    });
  };

  for (const frame of page.frames()) {
    const html = await frame.content().catch(() => null);
    if (!html) continue;

    // Plain URLs in markup/inline config first — cheapest check.
    for (const m of html.matchAll(MEDIA_URL_FULL_RE)) push(m[0]);

    const packed = html.match(PACKED_SCRIPT_RE);
    if (!packed) continue;

    try {
      const [, payload, radixStr, countStr, words] = packed;
      const dict = words.split("|");
      const radix = parseInt(radixStr);
      const count = parseInt(countStr);
      const unpacked = payload.replace(/\w+/g, (token) => {
        const index = parseInt(token, radix);
        return Number.isInteger(index) && index < count && dict[index] ? dict[index] : token;
      });
      for (const m of unpacked.matchAll(MEDIA_URL_FULL_RE)) push(m[0]);
    } catch {
      // malformed/unexpected packer variant — keep scanning other frames
    }
  }
  return candidates;
}

function kindOf(mediaUrl: string): "hls" | "mp4" | "dash" {
  if (/\.m3u8(\?|$)/i.test(mediaUrl)) return "hls";
  if (/\.mpd(\?|$)/i.test(mediaUrl)) return "dash";
  return "mp4";
}

function resultFor(mediaUrl: string, pageUrl: string): ExtractResult {
  return {
    mediaUrl,
    headers: { "user-agent": USER_AGENT, referer: new URL(pageUrl).origin + "/" },
  };
}

interface ExtractResult {
  mediaUrl: string;
  headers: Record<string, string>;
}
