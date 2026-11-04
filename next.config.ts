import type { NextConfig } from "next";

// Browsers are installed into node_modules/playwright-core/.local-browsers by the
// postinstall script (PLAYWRIGHT_BROWSERS_PATH=0), so the same value must be set at
// runtime or Playwright falls back to the per-user cache (%LOCALAPPDATA%\ms-playwright),
// where nothing is installed. This file is evaluated by the Next server process itself
// (next dev / next start / embedded server), which is where chromium.launch() runs.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";

const nextConfig: NextConfig = {
  serverExternalPackages: ["playwright", "ffmpeg-static"],
  // Only for the Electron package (`npm run dist:win`): emits .next/standalone with just
  // the files the server needs at runtime, instead of shipping all of node_modules. Opt-in
  // because `next start` doesn't support standalone output.
  ...(process.env.BLOBDL_STANDALONE === "1"
    ? {
        output: "standalone" as const,
        // The tracer follows `process.cwd()`-relative paths and picks up far more than the
        // server needs. vendor/ffmpeg already ships via electron-builder's `extraResources`
        // (don't duplicate it), and electron/typescript/sharp are build/shell-only tooling.
        outputFileTracingExcludes: {
          "*": [
            "vendor/**",
            "node_modules/electron/**",
            "node_modules/@electron-internal/**",
            "node_modules/typescript/**",
            "node_modules/sharp/**",
            "node_modules/@img/**",
            "node_modules/playwright-core/.local-browsers/**",
          ],
        },
      }
    : {}),
};

export default nextConfig;
