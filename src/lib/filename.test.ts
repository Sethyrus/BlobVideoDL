import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { filenameFor, sanitizeFileBase, uniqueFileName } from "./filename";

test("sanitizeFileBase removes Windows-forbidden characters and collapses spaces", () => {
  assert.equal(sanitizeFileBase('a<b>c:d"e/f\\g|h?i*j'), "a b c d e f g h i j");
  assert.equal(sanitizeFileBase("  hello   world  "), "hello world");
  assert.equal(sanitizeFileBase("a\u0000b\u001fc"), "a b c");
});

test("sanitizeFileBase strips an existing .mp4 suffix and stray dots", () => {
  assert.equal(sanitizeFileBase("movie.mp4"), "movie");
  assert.equal(sanitizeFileBase("...dots..."), "dots");
  assert.equal(sanitizeFileBase(""), "");
});

test("sanitizeFileBase protects Windows reserved device names", () => {
  assert.equal(sanitizeFileBase("CON"), "CON_");
  assert.equal(sanitizeFileBase("com1"), "com1_");
  assert.equal(sanitizeFileBase("console"), "console");
});

test("sanitizeFileBase bounds the length", () => {
  assert.equal(sanitizeFileBase("x".repeat(500)).length, 120);
});

test("filenameFor uses a usable preferred name", () => {
  assert.equal(filenameFor("https://x/v.mp4", "My Video"), "My Video.mp4");
  assert.equal(filenameFor("https://x/v.mp4", '  bad:name?  '), "bad name.mp4");
});

test("filenameFor falls back to the URL slug plus a timestamp", () => {
  assert.match(filenameFor("https://cdn.example/a/b/clip.m3u8"), /^clip-\d+\.mp4$/);
  assert.match(filenameFor("https://cdn.example/play/HD/abc/tok"), /^tok-\d+\.mp4$/);
  assert.match(filenameFor("not a url"), /^video-\d+\.mp4$/);
});

test("uniqueFileName appends (2), (3)… instead of overwriting", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "blobdl-name-"));
  assert.equal(uniqueFileName(dir, "clip.mp4"), "clip.mp4");
  writeFileSync(path.join(dir, "clip.mp4"), "x");
  assert.equal(uniqueFileName(dir, "clip.mp4"), "clip (2).mp4");
  writeFileSync(path.join(dir, "clip (2).mp4"), "x");
  assert.equal(uniqueFileName(dir, "clip.mp4"), "clip (3).mp4");
});
