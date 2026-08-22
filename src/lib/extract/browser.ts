import { chromium, type Page, type Response } from "playwright";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

const MEDIA_URL_RE = /\.(m3u8|mp4)(\?|$)/i;
// Global so one body can yield several distinct candidates (master playlists, ad-free
// site configs listing multiple renditions, ...).
// Global + greedy: bodies often embed media URLs mid-path (the site signs its
// streams as .../video.mp4/video.m3u8?md5=...), and a lazy match would truncate
// them at the first extension. Greedy is safe because every legal separator
// (quote, whitespace, angle bracket) is already excluded from the character class.
const MEDIA_URL_FULL_RE = /https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi;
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
// than always burning the whole timeout.
const FIRST_FOUND_GRACE_MS = 6000;

export interface MediaCandidate {
  mediaUrl: string;
  headers: Record<string, string>;
  kind: "hls" | "mp4";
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
  opts: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<MediaCandidate[]> {
  const timeoutMs = opts.timeoutMs ?? 25000;
  const signal = opts.signal;

  if (signal?.aborted) throw makeAbortError();

  const browser = await chromium.launch({ headless: true });

  const onAbort = () => {
    browser.close().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort);

  try {
    const context = await browser.newContext({ userAgent: USER_AGENT });
    const page = await context.newPage();

    context.on("page", (popup) => {
      if (popup !== page) popup.close().catch(() => {});
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });

    const collection = collectNetworkCandidates(page, pageUrl, timeoutMs);

    // Some sites only start the player (and thus expose the stream) on user gesture.
    await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs }).catch(() => {});
    try {
      await page.mouse.click(200, 200);
    } catch {
      // some sites don't need/allow this; ignore
    }

    let candidates = await collection;

    if (signal?.aborted) throw makeAbortError();
    if (candidates.length === 0) {
      candidates = await extractFromFrames(page, pageUrl);
    }
    if (signal?.aborted) throw makeAbortError();
    return candidates;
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
  timeoutMs: number
): Promise<MediaCandidate[]> {
  return new Promise((resolve) => {
    const seen = new Set<string>();
    const found: MediaCandidate[] = [];
    let finished = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve(found);
    };

    const timer = setTimeout(finish, timeoutMs);

    const add = (candidate: MediaCandidate) => {
      if (finished || seen.has(candidate.mediaUrl)) return;
      seen.add(candidate.mediaUrl);
      found.push(candidate);
      if (!graceTimer) graceTimer = setTimeout(finish, FIRST_FOUND_GRACE_MS);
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
  });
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

function kindOf(mediaUrl: string): "hls" | "mp4" {
  return /\.m3u8(\?|$)/i.test(mediaUrl) ? "hls" : "mp4";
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
