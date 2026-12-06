// One-off script: regenerate build/icon.ico, build/icon.icns and src/app/icon.png from
// assets/img/logo.png. Not run automatically (not part of postinstall) — only needed
// again if the source logo changes.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import pngToIco from "png-to-ico";

const PROJECT_ROOT = path.join(import.meta.dirname, "..");
const SOURCE_LOGO = path.join(PROJECT_ROOT, "assets", "img", "logo.png");
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
// electron-builder's Linux icon is a directory of PNGs named <size>x<size>.png.
const PNG_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
// .iconset entries required by `iconutil -c icns` (size + @2x variant of each).
const ICNS_ENTRIES = [
  [16, "icon_16x16.png"],
  [32, "icon_16x16@2x.png"],
  [32, "icon_32x32.png"],
  [64, "icon_32x32@2x.png"],
  [128, "icon_128x128.png"],
  [256, "icon_128x128@2x.png"],
  [256, "icon_256x256.png"],
  [512, "icon_256x256@2x.png"],
  [512, "icon_512x512.png"],
  [1024, "icon_512x512@2x.png"],
];

async function main() {
  const pngBuffers = await Promise.all(
    ICO_SIZES.map((size) => sharp(SOURCE_LOGO).resize(size, size).png().toBuffer())
  );

  const icoBuffer = await pngToIco(pngBuffers);
  const buildDir = path.join(PROJECT_ROOT, "build");
  await mkdir(buildDir, { recursive: true });
  await writeFile(path.join(buildDir, "icon.ico"), icoBuffer);
  console.log("Wrote build/icon.ico");

  const iconsDir = path.join(buildDir, "icons");
  await mkdir(iconsDir, { recursive: true });
  for (const size of PNG_SIZES) {
    const buffer = await sharp(SOURCE_LOGO).resize(size, size).png().toBuffer();
    await writeFile(path.join(iconsDir, `${size}x${size}.png`), buffer);
  }
  console.log("Wrote build/icons/*.png");

  // macOS icon. `iconutil` only exists on macOS, but the generated .icns is
  // committed (like icon.ico), so building on Linux/Windows never needs it.
  if (process.platform === "darwin") {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "blobdl-icon-"));
    const iconsetDir = path.join(tmpRoot, "icon.iconset");
    await mkdir(iconsetDir, { recursive: true });
    for (const [size, name] of ICNS_ENTRIES) {
      const buffer = await sharp(SOURCE_LOGO).resize(size, size).png().toBuffer();
      await writeFile(path.join(iconsetDir, name), buffer);
    }
    execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", path.join(buildDir, "icon.icns")]);
    await rm(tmpRoot, { recursive: true, force: true });
    console.log("Wrote build/icon.icns");
  } else {
    console.log("Skipping build/icon.icns (iconutil is macOS-only)");
  }

  const faviconBuffer = await sharp(SOURCE_LOGO).resize(256, 256).png().toBuffer();
  await writeFile(path.join(PROJECT_ROOT, "src", "app", "icon.png"), faviconBuffer);
  console.log("Wrote src/app/icon.png");
}

main();
