import test from "node:test";
import assert from "node:assert/strict";
import { isMediaKind, isSniffEngine, parseHeaders } from "./contracts";

test("isMediaKind accepts only the three known kinds", () => {
  for (const kind of ["hls", "mp4", "dash"]) assert.equal(isMediaKind(kind), true);
  for (const bad of ["HLS", "m3u8", "", null, undefined, 1, {}]) assert.equal(isMediaKind(bad), false);
});

test("isSniffEngine accepts only the known engines", () => {
  assert.equal(isSniffEngine("playwright"), true);
  assert.equal(isSniffEngine("cdp"), true);
  for (const bad of ["Playwright", "puppeteer", "", null, undefined, 0]) assert.equal(isSniffEngine(bad), false);
});

test("parseHeaders keeps string entries and drops everything else", () => {
  assert.deepEqual(parseHeaders({ "user-agent": "UA", referer: "https://x/" }), {
    "user-agent": "UA",
    referer: "https://x/",
  });
  assert.deepEqual(parseHeaders({ a: "x", b: 1, c: null, d: undefined, e: {} }), { a: "x" });
  assert.deepEqual(parseHeaders(null), {});
  assert.deepEqual(parseHeaders(undefined), {});
  assert.deepEqual(parseHeaders(["a"]), {});
  assert.deepEqual(parseHeaders("nope"), {});
});
