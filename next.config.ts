import type { NextConfig } from "next";

// Browsers are installed into node_modules/playwright-core/.local-browsers by the
// postinstall script (PLAYWRIGHT_BROWSERS_PATH=0), so the same value must be set at
// runtime or Playwright falls back to the per-user cache (%LOCALAPPDATA%\ms-playwright),
// where nothing is installed. This file is evaluated by the Next server process itself
// (next dev / next start / embedded server), which is where chromium.launch() runs.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";

const nextConfig: NextConfig = {
  serverExternalPackages: ["playwright", "ffmpeg-static"],
};

export default nextConfig;
