// Installs Playwright's Chromium, the dev-only fallback browser `npm install` provides.
// The packaged app never ships it (it drives the system Chrome/Edge instead), so CI sets
// BLOBDL_SKIP_BROWSER_DOWNLOAD=1 to skip this ~150MB download and keep the build fast.
import { spawnSync } from "node:child_process";

if (process.env.BLOBDL_SKIP_BROWSER_DOWNLOAD === "1") {
  console.log("Omitiendo la descarga de Chromium de Playwright (BLOBDL_SKIP_BROWSER_DOWNLOAD=1).");
  process.exit(0);
}

const result = spawnSync(process.execPath, ["node_modules/playwright/cli.js", "install", "chromium"], {
  stdio: "inherit",
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: "0" },
});
process.exit(result.status ?? 1);
