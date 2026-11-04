import { existsSync, readdirSync, statSync } from "node:fs";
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
    return normalizeUserPath(custom);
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

/**
 * On macOS an app is a folder (`Brave Browser.app`) and the file picker hands back that
 * folder, not the executable inside it — launching it fails with EACCES. Resolve it to
 * `<app>/Contents/MacOS/<binary>`; any other directory is rejected with a clear message.
 */
function normalizeUserPath(raw: string): string {
  const p = raw.length > 1 ? raw.replace(/[\\/]+$/, "") : raw; // tolerate a trailing slash
  if (!statSync(p).isDirectory()) return p;

  const macosDir = path.join(p, "Contents", "MacOS");
  if (p.toLowerCase().endsWith(".app") && existsSync(macosDir)) {
    const bins = readdirSync(macosDir);
    // Usually the binary is named like the bundle ("Brave Browser"); otherwise take the only one.
    const preferred = path.basename(p).replace(/\.app$/i, "");
    const bin = bins.includes(preferred) ? preferred : bins.length === 1 ? bins[0] : undefined;
    if (bin) return path.join(macosDir, bin);
  }
  throw new Error(
    `El navegador configurado en Ajustes es una carpeta, no un ejecutable: ${p}. Elige el archivo del navegador (en macOS, el binario dentro de Contents/MacOS).`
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
