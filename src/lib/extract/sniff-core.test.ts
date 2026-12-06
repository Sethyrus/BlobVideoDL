import test from "node:test";
import assert from "node:assert/strict";
import {
  candidatesFromHtmls,
  cleanPageTitle,
  kindOf,
  manifestKindFromMime,
  mergeCandidates,
  urlsFromBody,
} from "./sniff-core";
import type { SniffedMedia } from "../contracts";

test("kindOf derives the kind from the URL extension", () => {
  assert.equal(kindOf("https://x/a.m3u8?t=1"), "hls");
  assert.equal(kindOf("https://x/a.mpd"), "dash");
  assert.equal(kindOf("https://x/a.mp4"), "mp4");
  assert.equal(kindOf("https://x/play/HD/abc/tok"), "mp4");
});

test("manifestKindFromMime recognises HLS and DASH content types", () => {
  assert.equal(manifestKindFromMime("application/vnd.apple.mpegurl"), "hls");
  assert.equal(manifestKindFromMime("audio/mpegurl"), "hls");
  assert.equal(manifestKindFromMime("application/x-mpegURL; charset=utf-8"), "hls");
  assert.equal(manifestKindFromMime("application/dash+xml"), "dash");
  assert.equal(manifestKindFromMime("video/mp4"), null);
  assert.equal(manifestKindFromMime(undefined), null);
});

test("cleanPageTitle normalises and rejects URL/about:blank titles", () => {
  assert.equal(cleanPageTitle("  A   title  "), "A title");
  assert.equal(cleanPageTitle("https://example.com/x"), undefined);
  assert.equal(cleanPageTitle("about:blank"), undefined);
  assert.equal(cleanPageTitle(""), undefined);
  assert.equal(cleanPageTitle("x".repeat(400))?.length, 300);
});

test("urlsFromBody finds media URLs and is greedy across path segments", () => {
  const body = '{"a":"https://cdn.example/video.mp4/video.m3u8?md5=x","b":"https://cdn.example/b.mpd"}';
  assert.deepEqual(urlsFromBody(body), [
    "https://cdn.example/video.mp4/video.m3u8?md5=x",
    "https://cdn.example/b.mpd",
  ]);
});

test("urlsFromBody caps the number of candidates per body", () => {
  const body = Array.from({ length: 20 }, (_, i) => `https://cdn.example/${i}.mp4`).join(" ");
  assert.equal(urlsFromBody(body).length, 10);
});

test("candidatesFromHtmls finds plain URLs, tags the page source and dedupes", () => {
  const html =
    '<video src="https://cdn.example/a.m3u8"></video><script>fetch("https://cdn.example/a.m3u8")</script>';
  const found = candidatesFromHtmls([html], { referer: "https://page.example/" });
  assert.deepEqual(found.map((c) => c.mediaUrl), ["https://cdn.example/a.m3u8"]);
  assert.deepEqual(found[0].headers, { referer: "https://page.example/" });
  assert.equal(found[0].kind, "hls");
  assert.equal(found[0].source, "page");
});

test("mergeCandidates dedupes by mediaUrl and keeps the first", () => {
  const a: SniffedMedia[] = [
    { mediaUrl: "https://x/a.mp4", headers: {}, kind: "mp4", source: "network" },
  ];
  const b: SniffedMedia[] = [
    { mediaUrl: "https://x/a.mp4", headers: { a: "1" }, kind: "mp4", source: "page" },
    { mediaUrl: "https://x/b.mp4", headers: {}, kind: "mp4", source: "page" },
  ];
  const merged = mergeCandidates(a, b);
  assert.deepEqual(merged.map((c) => c.mediaUrl), ["https://x/a.mp4", "https://x/b.mp4"]);
  assert.equal(merged[0].source, "network");
});
