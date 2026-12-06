// One-off script: regenerate build/icon.ico and src/app/icon.png from assets/img/logo.png.
// Not run automatically (not part of postinstall) — only needed again if the source logo changes.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import pngToIco from "png-to-ico";

const PROJECT_ROOT = path.join(import.meta.dirname, "..");
const SOURCE_LOGO = path.join(PROJECT_ROOT, "assets", "img", "logo.png");
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
// electron-builder's Linux icon is a directory of PNGs named <size>x<size>.png.
const PNG_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];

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

  const faviconBuffer = await sharp(SOURCE_LOGO).resize(256, 256).png().toBuffer();
  await writeFile(path.join(PROJECT_ROOT, "src", "app", "icon.png"), faviconBuffer);
  console.log("Wrote src/app/icon.png");
}

main();
