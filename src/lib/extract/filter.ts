import type { MediaCandidate } from "./browser";

// Player libraries ship placeholder media baked into their own bundles (e.g. Plyr's
// blank.mp4) and ad networks load tiny real videos. These patterns plus a minimum
// size check keep that junk out of the candidate list the user has to pick from.
const JUNK_URL_RE = /(?:blank|placeholder|sample|silent)[^/?]*\.(?:mp4|m3u8)(?:$|\?)/i;
const JUNK_HOST_RE = /^(?:cdn\.)?plyr\.io$/i;
// Documentation/i18n placeholders that leak into page JS ("https://example.com/video.mp4"
// as an upload-form hint, etc.) — never a real stream.
const PLACEHOLDER_HOST_RE =
  /^(?:www\.)?(?:example|test|demo|invalid)\.(?:com|net|org|io|dev)$/i;
const MIN_MP4_BYTES = 2 * 1024 * 1024;
const MASTER_M3U8_HINT_RE = /#EXT-X-STREAM-INF/i;
const STREAM_INF_RESOLUTION_RE = /RESOLUTION=(\d+)x(\d+)/i;
// Liveness checks hit the candidate's own CDN. A node that accepts the connection but never
// answers (seen with a half-dead CDN edge node) would otherwise stall the whole analysis.
const REQUEST_TIMEOUT_MS = 10000;

export interface AnalyzedCandidate {
  id: string;
  mediaUrl: string;
  headers: Record<string, string>;
  kind: "hls" | "mp4" | "dash";
  source: MediaCandidate["source"];
  /** Total size in bytes when the server reports it; null otherwise. */
  bytes: number | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  /** Filled in later by probe.ts's makeThumbnail; null when unavailable. */
  thumbnailDataUrl: string | null;
}

export interface FilterOutcome {
  kept: AnalyzedCandidate[];
  discarded: number;
  /** Subset of `discarded` dropped because the URL didn't answer (dead link / CDN down), not because it looked like junk. */
  unreachable: number;
}

/** The caller's cancel signal, plus a per-request timeout. */
function withTimeout(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Drops junk candidates and expands HLS master playlists into one candidate per
 * quality variant (so the user picks 1080p vs 720p instead of downloading an
 * arbitrary rendition). The kept candidates carry whatever dimensions could be read
 * from the manifest; weight/duration enrichment via ffprobe happens separately.
 */
export async function filterAndExpand(
  candidates: MediaCandidate[],
  opts: { signal?: AbortSignal } = {}
): Promise<FilterOutcome> {
  const signal = opts.signal;
  const expanded: AnalyzedCandidate[] = [];
  let discarded = 0;
  let unreachable = 0;

  // A DASH manifest's own init/media segments (init-*.mp4, chunk-*.mp4) live under the
  // same directory and often get sniffed as standalone "mp4" candidates — they're never
  // a real, independently downloadable file, only pieces of the manifest right next to
  // them, so any mp4 candidate under a manifest's directory is dropped below.
  const dashDirs = candidates
    .filter((c) => c.kind === "dash")
    .map((c) => manifestDir(c.mediaUrl))
    .filter((d): d is ManifestDir => d !== null);

  await Promise.all(
    candidates.map(async (candidate) => {
      if (isPatternJunk(candidate)) {
        discarded++;
        return;
      }
      if (signal?.aborted) return;

      if (candidate.kind === "mp4") {
        if (isUnderManifestDir(candidate.mediaUrl, dashDirs)) {
          discarded++;
          return;
        }
        const { bytes, dead } = await probeBytes(candidate.mediaUrl, candidate.headers, signal);
        if (dead || (bytes !== null && bytes < MIN_MP4_BYTES)) {
          discarded++;
          if (dead) unreachable++;
          return;
        }
        expanded.push(toAnalyzed(candidate, bytes));
        return;
      }

      if (candidate.kind === "dash") {
        // Fetching the manifest doubles as a liveness check, mirroring mp4's dead-link
        // probe — ffmpeg itself resolves the manifest's actual media at download time.
        const manifest = await fetchManifest(candidate, signal);
        if (!manifest || !/<MPD[\s>]/i.test(manifest)) {
          discarded++;
          if (!manifest) unreachable++;
          return;
        }
        expanded.push(toAnalyzed(candidate, null));
        return;
      }

      // HLS: fetching the manifest serves double duty — master playlists get
      // expanded into per-quality variants, media playlists are kept as-is.
      const manifest = await fetchManifest(candidate, signal);
      if (!manifest) {
        expanded.push(toAnalyzed(candidate, null));
        return;
      }
      if (MASTER_M3U8_HINT_RE.test(manifest)) {
        const variants = parseMasterVariants(manifest, candidate.mediaUrl);
        if (variants.length > 0) {
          for (const variant of variants) {
            expanded.push({
              ...toAnalyzed(candidate, null),
              mediaUrl: variant.uri,
              width: variant.width,
              height: variant.height,
            });
          }
          return;
        }
      }
      expanded.push(toAnalyzed(candidate, null));
    })
  );

  // Dedupe variants that different sources pointed at identically.
  const seen = new Set<string>();
  const kept = expanded.filter((c) => {
    const key = `${c.kind}|${c.mediaUrl}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return { kept, discarded, unreachable };
}

export function sortForDisplay(candidates: AnalyzedCandidate[]): AnalyzedCandidate[] {
  return [...candidates].sort((a, b) => {
    const byPixels = pixelCount(b) - pixelCount(a);
    if (byPixels !== 0) return byPixels;
    const byBytes = (b.bytes ?? 0) - (a.bytes ?? 0);
    if (byBytes !== 0) return byBytes;
    return (b.durationSeconds ?? 0) - (a.durationSeconds ?? 0);
  });
}

function toAnalyzed(candidate: MediaCandidate, bytes: number | null): AnalyzedCandidate {
  return {
    id: "",
    mediaUrl: candidate.mediaUrl,
    headers: candidate.headers,
    kind: candidate.kind,
    source: candidate.source,
    bytes,
    width: null,
    height: null,
    durationSeconds: null,
    thumbnailDataUrl: null,
  };
}

function isPatternJunk(candidate: MediaCandidate): boolean {
  try {
    const url = new URL(candidate.mediaUrl);
    return (
      JUNK_URL_RE.test(url.pathname + url.search) ||
      JUNK_HOST_RE.test(url.hostname) ||
      PLACEHOLDER_HOST_RE.test(url.hostname)
    );
  } catch {
    return true;
  }
}

function pixelCount(c: AnalyzedCandidate): number {
  return (c.width ?? 0) * (c.height ?? 0);
}

interface ManifestDir {
  origin: string;
  dir: string;
}

function manifestDir(mediaUrl: string): ManifestDir | null {
  try {
    const url = new URL(mediaUrl);
    return { origin: url.origin, dir: url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1) };
  } catch {
    return null;
  }
}

function isUnderManifestDir(mediaUrl: string, dirs: ManifestDir[]): boolean {
  if (dirs.length === 0) return false;
  try {
    const url = new URL(mediaUrl);
    return dirs.some((d) => d.origin === url.origin && url.pathname.startsWith(d.dir));
  } catch {
    return false;
  }
}

/**
 * Returns the mp4's size when the server reports one, plus whether the URL is
 * definitively dead (both HEAD and range-GET answered 4xx/5xx) — dead placeholder
 * links from page JS must not reach the candidate list. Network errors stay
 * fail-open (some CDNs just dislike probing).
 */
async function probeBytes(
  mediaUrl: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<{ bytes: number | null; dead: boolean }> {
  let sawServerError = false;
  const reqSignal = withTimeout(signal); // one budget for HEAD + range GET together
  try {
    let res = await fetch(mediaUrl, { method: "HEAD", headers, signal: reqSignal });
    if (!res.ok) {
      sawServerError = res.status >= 400;
      res = await fetch(mediaUrl, { headers: { ...headers, Range: "bytes=0-0" }, signal: reqSignal });
      if (!res.ok) sawServerError = sawServerError && res.status >= 400;
    }
    const contentLength = res.headers.get("content-length");
    if (contentLength && Number.isFinite(Number(contentLength))) {
      return { bytes: Number(contentLength), dead: false };
    }
    // Range replies report the full size in "bytes 0-0/12345".
    const match = res.headers.get("content-range")?.match(/\/(\d+)$/);
    if (match) return { bytes: Number(match[1]), dead: false };
  } catch {
    // Network hiccup — leave size unknown rather than discarding.
    return { bytes: null, dead: false };
  }
  return { bytes: null, dead: sawServerError };
}

interface MasterVariant {
  uri: string;
  width: number | null;
  height: number | null;
}

function fetchManifest(
  candidate: MediaCandidate,
  signal?: AbortSignal
): Promise<string | null> {
  return fetch(candidate.mediaUrl, { headers: candidate.headers, signal: withTimeout(signal) })
    .then((res) => (res.ok ? res.text() : null))
    .catch(() => null);
}

function parseMasterVariants(manifest: string, manifestUrl: string): MasterVariant[] {
  const lines = manifest.split(/\r?\n/);
  const variants: MasterVariant[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
    // The URI is the next non-empty, non-comment line after the tag.
    let uriLine: string | null = null;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j].trim();
      if (!line || line.startsWith("#")) continue;
      uriLine = line;
      break;
    }
    if (!uriLine) continue;

    const resolution = lines[i].match(STREAM_INF_RESOLUTION_RE);
    try {
      variants.push({
        uri: new URL(uriLine, manifestUrl).toString(),
        width: resolution ? Number(resolution[1]) : null,
        height: resolution ? Number(resolution[2]) : null,
      });
    } catch {
      // Unresolvable relative URI — skip this variant.
    }
  }
  return variants;
}
