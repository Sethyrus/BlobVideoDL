import type { MediaCandidate } from "./sniff-core";

/**
 * Sibling-node fallback for CDNs that spread one signed URL over numbered edge nodes
 * (`cdn-node-0.example.net`, `cdn-node-1.example.net`, ...).
 *
 * The site's resolve API hands out whichever node it picked for the visitor, and that node
 * can be down or crawling while its siblings serve the very same path + token fine. Seen
 * with example.net: a visitor kept getting `node-1` (HLS never even connected, MP4 at
 * ~70 KB/s) while the identical URL on `node-0` answered in 0.15 s.
 *
 * Deliberately conservative — this rewrites a hostname, so:
 *   - it only touches a candidate whose own host does NOT answer (error, timeout or HTTP >= 400);
 *   - a sibling replaces it only if that sibling actually serves the same path and query
 *     (2xx/206 on a one-byte range request) — a CDN whose tokens are bound to one node answers
 *     403 there and the candidate is left exactly as it was;
 *   - hosts without a trailing node number are never touched, and healthy ones cost one
 *     cheap request.
 */

const NODE_HOST_RE = /^(.*-)(\d{1,2})(\..+)$/;
const MAX_NODE_INDEX = 3;
const CHECK_TIMEOUT_MS = 6000;

async function isServing(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<boolean> {
  const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { ...headers, Range: "bytes=0-0" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    void res.body?.cancel().catch(() => {});
    return res.status < 400;
  } catch {
    return false;
  }
}

/** Returns the candidates with unreachable node hosts swapped for a working sibling; `recovered` counts the swaps. */
export async function recoverUnreachableNodes(
  candidates: MediaCandidate[],
  opts: { signal?: AbortSignal } = {}
): Promise<{ candidates: MediaCandidate[]; recovered: number }> {
  let recovered = 0;

  const fixed = await Promise.all(
    candidates.map(async (candidate) => {
      let url: URL;
      try {
        url = new URL(candidate.mediaUrl);
      } catch {
        return candidate;
      }
      const match = url.hostname.match(NODE_HOST_RE);
      if (!match) return candidate;
      if (await isServing(candidate.mediaUrl, candidate.headers, opts.signal)) return candidate;

      const [, prefix, index, rest] = match;
      const siblings = Array.from({ length: MAX_NODE_INDEX + 1 }, (_, i) => i)
        .filter((i) => String(i) !== index)
        .map((i) => {
          const sibling = new URL(candidate.mediaUrl);
          sibling.hostname = `${prefix}${i}${rest}`;
          return sibling.toString();
        });
      const answers = await Promise.all(siblings.map((s) => isServing(s, candidate.headers, opts.signal)));
      const working = siblings.find((_, i) => answers[i]);
      if (!working) return candidate;

      recovered++;
      return { ...candidate, mediaUrl: working };
    })
  );

  return { candidates: fixed, recovered };
}
