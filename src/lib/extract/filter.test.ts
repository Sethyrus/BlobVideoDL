import test from "node:test";
import assert from "node:assert/strict";
import { sortForDisplay, type AnalyzedCandidate } from "./filter";

function candidate(overrides: Partial<AnalyzedCandidate>): AnalyzedCandidate {
  return {
    id: "",
    mediaUrl: "https://cdn.example/a.mp4",
    headers: {},
    kind: "mp4",
    source: "network",
    bytes: null,
    width: null,
    height: null,
    durationSeconds: null,
    thumbnailDataUrl: null,
    ...overrides,
  };
}

test("sortForDisplay orders by pixels, then bytes, then duration", () => {
  const small = candidate({ mediaUrl: "small", width: 640, height: 360 });
  const big = candidate({ mediaUrl: "big", width: 1920, height: 1080 });
  const bigHeavier = candidate({ mediaUrl: "bigHeavier", width: 1920, height: 1080, bytes: 10 });
  const bigLonger = candidate({ mediaUrl: "bigLonger", width: 1920, height: 1080, durationSeconds: 99 });

  const sorted = sortForDisplay([small, big, bigHeavier, bigLonger]).map((c) => c.mediaUrl);
  assert.deepEqual(sorted, ["bigHeavier", "bigLonger", "big", "small"]);
});

test("sortForDisplay tolerates missing metadata", () => {
  const a = candidate({ mediaUrl: "a" });
  const b = candidate({ mediaUrl: "b", width: 1, height: 1 });
  assert.deepEqual(sortForDisplay([a, b]).map((c) => c.mediaUrl), ["b", "a"]);
});
