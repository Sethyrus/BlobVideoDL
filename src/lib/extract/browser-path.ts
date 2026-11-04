import { existsSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

/**
 * Decides which Chromium-based executable the sniffer launches.
 *
 * The packaged app does NOT ship Playwright's own Chromium (~550MB) — it drives a
 * browser already installed on the machine instead. Order:
 *
 * 1. The executable chosen by the user in Ajustes (any Chromium-based browser: Brave,
 *    Vivaldi, Chromium, ...). If it was set but doesn't exist we fail loudly rather
 *    than silently falling back to a different browser than the one they asked for.
 * 2. Google Chrome, if installed.
 * 3. Microsoft Edge, if installed.
 * 4. Playwright's bundled Chromium, if present (dev machines, where `npm install`
 *    downloads it — never present in the packaged app).
 *
 * Other browsers (Brave, ...) are intentionally not auto-detected: they're only used
 * when the user explicitly picks them.
 */
export function resolveBrowserExecutable(userPath?: string): string {
  const custom = userPath?.trim();
  if (custom) {
    if (!existsSync(custom)) {
      throw new Error(
        `El navegador configurado en Ajustes no existe: ${custom}. Elige otro o déjalo vacío para usar Chrome/Edge.`
      );
    }
    return custom;
  }

  for (const candidate of [...chromeCandidates(), ...edgeCandidates()]) {
    if (existsSync(candidate)) return candidate;
  }

  try {
    const bundled = chromium.executablePath();
    if (bundled && existsSync(bundled)) return bundled;
  } catch {
    // executablePath() can throw if the browser registry isn't usable; treat as "not installed".
  }

  throw new Error(
    "No se encontró Chrome ni Edge en este equipo. Instala uno de ellos, o elige un navegador basado en Chromium (Brave, Chromium, Vivaldi…) en Ajustes."
  );
}

/** Windows install roots: per-machine (64/32-bit) and per-user installs. */
function windowsRoots(): string[] {
  return [process.env["PROGRAMFILES"], process.env["PROGRAMFILES(X86)"], process.env["LOCALAPPDATA"]].filter(
    (r): r is string => !!r
  );
}

function chromeCandidates(): string[] {
  switch (process.platform) {
    case "win32":
      return windowsRoots().map((root) => path.join(root, "Google", "Chrome", "Application", "chrome.exe"));
    case "darwin":
      return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
    default:
      return ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/opt/google/chrome/chrome"];
  }
}

function edgeCandidates(): string[] {
  switch (process.platform) {
    case "win32":
      return windowsRoots().map((root) => path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"));
    case "darwin":
      return ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
    default:
      return ["/usr/bin/microsoft-edge-stable", "/usr/bin/microsoft-edge", "/opt/microsoft/msedge/msedge"];
  }
}
