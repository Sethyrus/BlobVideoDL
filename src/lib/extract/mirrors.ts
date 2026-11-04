import type { MediaCandidate } from "./sniff-core";

/**
 * Picks the best of a CDN's numbered edge nodes for a candidate
 * (`cdn-node-0.example.net`, `cdn-node-1.example.net`, ...).
 *
 * The site's resolve API hands out whichever node it picked for the visitor, and a bad one
 * is a common reason downloads sit forever at "Preparando…" while its siblings serve the very
 * same path + token fine. Measured against example.net, one visitor was always given `node-1`:
 *   - HLS: TCP connect hung, or the node accepted and then stayed silent for 10-30 s
 *   - MP4: 8-10x lower throughput (~0.25x real time vs ~2.2x on `node-0`)
 * while the identical URL on `node-0` answered in 0.15 s.
 *
 * So every candidate on a numbered host races its siblings with a small range request, and the
 * assigned node is only replaced when it's clearly worse. Deliberately conservative — this
 * rewrites a hostname:
 *   - the assigned node wins unless it fails, or takes more than ~2x as long as the best sibling;
 *   - a sibling only counts if it really serves the same path and query (2xx/206) — a CDN whose
 *     tokens are bound to one node answers 403 there and the candidate is left exactly as found;
 *   - hosts without a trailing node number are never touched or probed.
 */

const NODE_HOST_RE = /^(.*-)(\d{1,2})(\..+)$/;
const MAX_NODE_INDEX = 3;
const PROBE_BYTES = 128 * 1024;
const PROBE_TIMEOUT_MS = 6000;
/** The assigned node keeps its place if it finishes within this factor of the fastest node (and at least MIN_GRACE_MS). */
const SLOWER_THAN_BEST_FACTOR = 2;
const MIN_GRACE_MS = 1500;

interface ProbeResult {
  url: string;
  ok: boolean;
  ms: number;
}

/** Fetches up to PROBE_BYTES of the URL; ok = served (2xx/206), ms = how long that took. */
async function probeNode(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<ProbeResult> {
  const start = Date.now();
  const sig = AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]);
  try {
    const res = await fetch(url, { headers: { ...headers, Range: `bytes=0-${PROBE_BYTES - 1}` }, signal: sig });
    if (res.status >= 400) {
      void res.body?.cancel().catch(() => {});
      return { url, ok: false, ms: Date.now() - start };
    }
    const reader = res.body?.getReader();
    let got = 0;
    if (reader) {
      while (got < PROBE_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
      }
      void reader.cancel().catch(() => {});
    }
    return { url, ok: true, ms: Date.now() - start };
  } catch {
    return { url, ok: false, ms: Date.now() - start };
  }
}

/** Resolves with the first probe that succeeded, or null once all of them have failed. */
function firstSuccess(probes: Promise<ProbeResult>[]): Promise<ProbeResult | null> {
  return new Promise((resolve) => {
    let pending = probes.length;
    for (const probe of probes) {
      probe.then((r) => {
        if (r.ok) resolve(r);
        else if (--pending === 0) resolve(null);
      });
    }
  });
}

async function chooseNode(candidate: MediaCandidate, signal?: AbortSignal): Promise<string> {
  let original: URL;
  try {
    original = new URL(candidate.mediaUrl);
  } catch {
    return candidate.mediaUrl;
  }
  const match = original.hostname.match(NODE_HOST_RE);
  if (!match) return candidate.mediaUrl;
  const [, prefix, index, rest] = match;

  const stop = new AbortController();
  const probeSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const start = Date.now();

  // The assigned node is always probed (whatever its number); siblings are the other indices.
  const siblingUrls: string[] = [];
  for (let i = 0; i <= MAX_NODE_INDEX; i++) {
    if (String(i) === index) continue;
    const sibling = new URL(candidate.mediaUrl);
    sibling.hostname = `${prefix}${i}${rest}`;
    siblingUrls.push(sibling.toString());
  }
  const assignedProbe = probeNode(candidate.mediaUrl, candidate.headers, probeSignal);
  const probes = [assignedProbe, ...siblingUrls.map((u) => probeNode(u, candidate.headers, probeSignal))];

  try {
    const fastest = await firstSuccess(probes);
    if (!fastest || fastest.url === candidate.mediaUrl) return candidate.mediaUrl;

    // A sibling answered first. Give the assigned node until ~2x the winner's time before swapping.
    const deadline = Math.max(MIN_GRACE_MS, fastest.ms * SLOWER_THAN_BEST_FACTOR);
    const remaining = Math.max(0, deadline - (Date.now() - start));
    const assigned = await Promise.race([
      assignedProbe,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
    ]);
    return assigned?.ok ? candidate.mediaUrl : fastest.url;
  } finally {
    stop.abort(); // cancel any probe still in flight
  }
}

/** Returns the candidates, each moved to the best node of its host; `moved` counts how many were swapped. */
export async function pickBestNodes(
  candidates: MediaCandidate[],
  opts: { signal?: AbortSignal } = {}
): Promise<{ candidates: MediaCandidate[]; moved: number }> {
  let moved = 0;
  const chosen = await Promise.all(
    candidates.map(async (candidate) => {
      const mediaUrl = await chooseNode(candidate, opts.signal);
      if (mediaUrl === candidate.mediaUrl) return candidate;
      moved++;
      return { ...candidate, mediaUrl };
    })
  );
  return { candidates: chosen, moved };
}
