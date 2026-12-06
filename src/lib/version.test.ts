import test from "node:test";
import assert from "node:assert/strict";
import { isNewerVersion, pickUpdateAsset } from "./version";

test("isNewerVersion compares numeric components", () => {
  assert.equal(isNewerVersion("1.0.1", "1.0.0"), true);
  assert.equal(isNewerVersion("1.1.0", "1.0.9"), true);
  assert.equal(isNewerVersion("2.0.0", "1.9.9"), true);
  assert.equal(isNewerVersion("1.0.0", "1.0.1"), false);
  assert.equal(isNewerVersion("1.0.0", "1.0.0"), false);
});

test("isNewerVersion accepts a v prefix and shorter versions", () => {
  assert.equal(isNewerVersion("v1.0.1", "1.0.0"), true);
  assert.equal(isNewerVersion("2", "1.9.9"), true);
  assert.equal(isNewerVersion("1.0", "1.0.0"), false);
});

test("isNewerVersion ignores prerelease/build suffixes and rejects garbage", () => {
  assert.equal(isNewerVersion("1.0.0-rc1", "1.0.0"), false);
  assert.equal(isNewerVersion("1.0.1-beta", "1.0.0"), true);
  assert.equal(isNewerVersion("not-a-version", "1.0.0"), false);
  assert.equal(isNewerVersion("1.0.0", ""), false);
});

const assets = [
  { name: "Blob.Video.DL.Setup.1.0.1.exe", url: "https://github.com/o/r/releases/download/v1.0.1/win.exe" },
  { name: "Blob.Video.DL-1.0.1-arm64.dmg", url: "https://github.com/o/r/releases/download/v1.0.1/mac.dmg" },
  { name: "Blob.Video.DL-1.0.1-arm64.zip", url: "https://github.com/o/r/releases/download/v1.0.1/mac.zip" },
  { name: "Blob.Video.DL-1.0.1.AppImage", url: "https://github.com/o/r/releases/download/v1.0.1/app.AppImage" },
  { name: "blob-video-dl_1.0.1_amd64.deb", url: "https://github.com/o/r/releases/download/v1.0.1/app.deb" },
];

test("pickUpdateAsset selects the Windows installer", () => {
  assert.equal(pickUpdateAsset("win32", "x64", assets)?.name, "Blob.Video.DL.Setup.1.0.1.exe");
});

test("pickUpdateAsset selects the macOS disk image for the running arch", () => {
  assert.equal(pickUpdateAsset("darwin", "arm64", assets)?.name, "Blob.Video.DL-1.0.1-arm64.dmg");
});

test("pickUpdateAsset falls back to the macOS zip when there is no dmg", () => {
  const onlyZip = assets.filter((a) => !a.name.endsWith(".dmg"));
  assert.equal(pickUpdateAsset("darwin", "arm64", onlyZip)?.name, "Blob.Video.DL-1.0.1-arm64.zip");
});

test("pickUpdateAsset selects the Linux AppImage and falls back to deb", () => {
  assert.equal(pickUpdateAsset("linux", "x64", assets)?.name, "Blob.Video.DL-1.0.1.AppImage");
  const onlyDeb = assets.filter((a) => !a.name.endsWith(".AppImage"));
  assert.equal(pickUpdateAsset("linux", "x64", onlyDeb)?.name, "blob-video-dl_1.0.1_amd64.deb");
});

test("pickUpdateAsset returns null when no asset matches", () => {
  assert.equal(pickUpdateAsset("win32", "x64", [{ name: "notes.txt", url: "x" }]), null);
  assert.equal(pickUpdateAsset("freebsd", "x64", assets), null);
});
