import test from "node:test";
import assert from "node:assert/strict";
import { buildHeaderLines, networkInputFlags } from "./ffmpeg";

test("networkInputFlags always whitelists protocols and sets an idle timeout", () => {
  const flags = networkInputFlags("https://cdn.example/a.mp4");
  assert.ok(flags.includes("-protocol_whitelist"));
  assert.ok(flags.includes("-rw_timeout"));
  assert.ok(!flags.includes("-allowed_extensions"));
});

test("networkInputFlags trusts kind over the URL extension for HLS", () => {
  const flags = networkInputFlags("https://cdn.example/play/HD/abc/tok", "hls");
  assert.ok(flags.includes("-allowed_extensions"));
  assert.ok(flags.includes("-extension_picky"));
});

test("networkInputFlags never adds HLS-only options to DASH, even with a .m3u8 URL", () => {
  const flags = networkInputFlags("https://cdn.example/manifest.m3u8", "dash");
  assert.ok(!flags.includes("-allowed_extensions"));
  assert.ok(!flags.includes("-extension_picky"));
});

test("networkInputFlags falls back to the URL when no kind is given", () => {
  assert.ok(networkInputFlags("https://cdn.example/a.m3u8").includes("-allowed_extensions"));
  assert.ok(!networkInputFlags("https://cdn.example/a.mp4").includes("-allowed_extensions"));
});

test("buildHeaderLines drops pseudo-headers and joins with CRLF", () => {
  assert.equal(
    buildHeaderLines({ "user-agent": "UA", ":authority": "x", referer: "R" }),
    "user-agent: UA\r\nreferer: R\r\n"
  );
});
