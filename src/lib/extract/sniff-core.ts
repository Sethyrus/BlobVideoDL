// Engine-agnostic half of the media sniffer: what counts as a media URL, how candidates are
// collected/deduplicated and when collection stops. Both engines feed it —
//   - browser.ts   (Playwright; used for unattended/headless analysis)
//   - cdp-sniffer.ts (a raw, Network-only CDP client; used for manual mode)
// so a candidate looks the same no matter which engine found it.

import { appendFileSync } from "node:fs";

export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

// .mpd is a MPEG-DASH manifest — the DASH equivalent of an HLS master playlist.
export const MEDIA_URL_RE = /\.(m3u8|mp4|mpd)(\?|$)/i;
// Global so one body can yield several distinct candidates (master playlists, ad-free
// site configs listing multiple renditions, ...).
// Global + greedy: bodies often embed media URLs mid-path (some sites sign their
// streams as .../video.mp4/video.m3u8?md5=...), and a lazy match would truncate
// them at the first extension. Greedy is safe because every legal separator
// (quote, whitespace, angle bracket) is already excluded from the character class.
export const MEDIA_URL_FULL_RE = /https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4|mpd)(?:\?[^\s"'<>\\]*)?/gi;
const PACKED_SCRIPT_RE =
  /eval\(function\(p,a,c,k,e,[dr]?\)\{.*?\}\('(.*?)',(\d+),(\d+),'(.*?)'\.split\('\|'\)/s;
// Only inspect bodies we can reasonably scan as text (API JSON responses, HTML,
// inline scripts); skip binaries and anything suspiciously large.
export const SNIFFABLE_CONTENT_TYPE_RE = /(?:application|text)\/(?:json|plain|javascript|x-javascript)/i;
export const MAX_SNIFF_BODY_BYTES = 2 * 1024 * 1024;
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
// In manual (headed) mode the first candidate after the user interacts with the page
// is sometimes a real pre-roll/mid-roll ad, not the target content — give it enough
// room to finish playing before closing collection, instead of the short grace window
// meant for the unattended flow.
export const INTERACTIVE_GRACE_MS = 60000;

export interface MediaCandidate {
  mediaUrl: string;
  headers: Record<string, string>;
  kind: "hls" | "mp4" | "dash";
  source: "network" | "body" | "page";
}

/** What an engine hands back: the raw candidates plus the page's title, when it had one. */
export interface ExtractionResult {
  candidates: MediaCandidate[];
  pageTitle?: string;
}

/** Normalises a page title; Chromium reports the URL itself as the title of an untitled page. */
export function cleanPageTitle(title: string | undefined | null): string | undefined {
  const t = (title ?? "").replace(/\s+/g, " ").trim();
  if (!t || t === "about:blank" || /^https?:\/\//i.test(t)) return undefined;
  return t.slice(0, 300);
}

/**
 * Debugging aid, off by default: with `BLOBDL_TRACE=<file>` the CDP engine appends one line per
 * network response (type, status, mime, size, URL) to that file, so you can see what a page that
 * "plays but isn't detected" actually requests. The file is wherever you point it — outside the
 * repo — because the URLs in it are real ones.
 */
export function traceNetwork(line: string): void {
  const file = process.env.BLOBDL_TRACE;
  if (!file) return;
  try {
    appendFileSync(file, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
  } catch {
    // tracing must never break an analysis
  }
}

export function makeAbortError(): Error {
  const err = new Error("Extracción cancelada.");
  err.name = "AbortError";
  return err;
}

export function mergeCandidates(a: MediaCandidate[], b: MediaCandidate[]): MediaCandidate[] {
  const seen = new Set(a.map((c) => c.mediaUrl));
  const merged = [...a];
  for (const c of b) {
    if (seen.has(c.mediaUrl)) continue;
    seen.add(c.mediaUrl);
    merged.push(c);
  }
  return merged;
}

// Manifests whose URL carries no extension (`/play/HD/<id>/<token>`) still announce what they
// are in Content-Type — hls.js/dash.js players commonly request them that way.
const HLS_MIME_RE = /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)|audio\/(?:x-)?mpegurl)\b/i;
const DASH_MIME_RE = /^application\/dash\+xml\b/i;

/** The manifest kind a response's Content-Type declares, or null for anything else. */
export function manifestKindFromMime(contentType: string | undefined | null): "hls" | "dash" | null {
  const type = (contentType ?? "").trim();
  if (HLS_MIME_RE.test(type)) return "hls";
  if (DASH_MIME_RE.test(type)) return "dash";
  return null;
}

export function kindOf(mediaUrl: string): "hls" | "mp4" | "dash" {
  if (/\.m3u8(\?|$)/i.test(mediaUrl)) return "hls";
  if (/\.mpd(\?|$)/i.test(mediaUrl)) return "dash";
  return "mp4";
}

/** Default request headers for a candidate: the UA we browse with plus the page's origin as Referer. */
export function defaultHeadersFor(pageUrl: string, userAgent: string = USER_AGENT): Record<string, string> {
  return { "user-agent": userAgent, referer: new URL(pageUrl).origin + "/" };
}

/** Media URLs inside a text-like response body (capped), e.g. a site's resolve-API JSON. */
export function urlsFromBody(body: string): string[] {
  return [...body.matchAll(MEDIA_URL_FULL_RE)].map((m) => m[0]).slice(0, MAX_URLS_PER_BODY);
}

/**
 * Media URLs inside documents' HTML, unpacking Dean Edwards-packed inline scripts. Last
 * resort when the network sniffer finds nothing because the site's player failed to
 * start on its own. Deduplicated across all the given documents.
 */
export function candidatesFromHtmls(
  htmls: string[],
  headers: Record<string, string>
): MediaCandidate[] {
  const candidates: MediaCandidate[] = [];
  const push = (mediaUrl: string) => {
    if (candidates.some((c) => c.mediaUrl === mediaUrl)) return;
    candidates.push({ mediaUrl, headers: { ...headers }, kind: kindOf(mediaUrl), source: "page" });
  };

  for (const html of htmls) {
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
      // malformed/unexpected packer variant — keep scanning other documents
    }
  }
  return candidates;
}

export interface Collector {
  /** Resolves with every distinct candidate once the grace window / timeout / abort ends collection. */
  done: Promise<MediaCandidate[]>;
  add: (candidate: MediaCandidate) => void;
  hasNetworkFind: () => boolean;
  isFinished: () => boolean;
  finishNow: () => void;
}

export function createCollector(
  timeoutMs: number,
  opts: { signal?: AbortSignal; graceMs?: number } = {}
): Collector {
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

  return {
    done,
    add,
    hasNetworkFind: () => networkFound,
    isFinished: () => finished,
    finishNow: finish,
  };
}
