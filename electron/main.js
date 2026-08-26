const { app, BrowserWindow, ipcMain, dialog, Menu } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");

// Browsers are installed into node_modules/playwright-core/.local-browsers by the
// postinstall script (PLAYWRIGHT_BROWSERS_PATH=0), so the same value must be set at
// runtime or Playwright falls back to the per-user cache (%LOCALAPPDATA%\ms-playwright),
// where nothing is installed. Must be set before the embedded Next server (and therefore
// playwright) is ever loaded.
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || "0";

const PROJECT_ROOT = path.join(__dirname, "..");
const EMBEDDED_SERVER_PORT = 4173;
const DEV_SERVER_URL = "http://localhost:3000";

// In a packaged app, process.cwd() isn't the project root, and the vendored ffmpeg
// binaries ship under process.resourcesPath (see the `extraResources` build config)
// instead of vendor/ffmpeg. ffmpeg.ts/probe.ts read these env vars before falling
// back to process.cwd()-relative resolution. Must be set before Next's request
// handler (and therefore ffmpeg.ts) is ever loaded.
if (app.isPackaged) {
  const ext = process.platform === "win32" ? ".exe" : "";
  process.env.BLOBDL_FFMPEG_PATH = path.join(process.resourcesPath, "ffmpeg", "ffmpeg" + ext);
  process.env.BLOBDL_FFPROBE_PATH = path.join(process.resourcesPath, "ffmpeg", "ffprobe" + ext);
}

const SETTINGS_PATH = path.join(app.getPath("userData"), "settings.json");

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8"));
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify({ ...readSettings(), ...patch }));
}

let mainWindow;

/**
 * Checks the ffmpeg/ffprobe paths set above actually exist before the app relies on
 * them — otherwise the first failure a user sees is an opaque ENOENT deep inside a
 * download, instead of a clear message at startup.
 */
function verifyVendorBinaries() {
  if (!app.isPackaged) return true;
  const missing = [process.env.BLOBDL_FFMPEG_PATH, process.env.BLOBDL_FFPROBE_PATH].filter(
    (p) => !fs.existsSync(p)
  );
  if (missing.length > 0) {
    dialog.showErrorBox(
      "Faltan componentes necesarios",
      `No se encontraron estos archivos necesarios para el funcionamiento de la app:\n\n${missing.join(
        "\n"
      )}\n\nReinstala la aplicación.`
    );
    return false;
  }
  return true;
}

// jobs.ts (bundled into the embedded Next server, which runs inside this same
// process when packaged — see startEmbeddedServer) keeps its job/AbortController
// maps on globalThis specifically so they survive HMR; that also makes them reachable
// from here without any extra plumbing, which is what lets us abort in-flight
// extraction/download jobs (killing their Playwright/ffmpeg child processes) instead
// of leaving them orphaned when the user quits the app.
function cancelAllServerJobs() {
  const controllers = globalThis.__blobdlAbort;
  if (!controllers) return;
  for (const controller of controllers.values()) {
    try {
      controller.abort();
    } catch {
      // best effort
    }
  }
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 760,
    height: 640,
    // A packaged app already gets its window/taskbar icon from the .exe itself
    // (see build.win.icon in package.json) — this only matters for `electron:dev`,
    // which runs the unpackaged electron.exe and would otherwise show its default icon.
    icon: path.join(PROJECT_ROOT, "build", "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadURL(url);
}

// Runs the app's own Next.js server inside Electron's main process (custom-server
// pattern) instead of spawning a separate `next start` child process, so the whole
// thing lives and dies with the Electron app. Only used when packaged — in dev,
// `npm run electron:dev` already has a real `next dev` running with hot reload.
async function startEmbeddedServer() {
  const next = require("next");
  const nextApp = next({ dev: false, dir: PROJECT_ROOT });
  const handle = nextApp.getRequestHandler();
  await nextApp.prepare();
  await new Promise((resolve) => {
    http.createServer((req, res) => handle(req, res)).listen(EMBEDDED_SERVER_PORT, resolve);
  });
}

// A second launch of the portable .exe would otherwise try to bind
// EMBEDDED_SERVER_PORT again and fail/hang with no explanation — focus the existing
// window instead.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // The app has no File/Edit/View functionality of its own — the default menu
    // Electron provides is generic (undo/redo, devtools, zoom) and just adds
    // visual noise to a single-window personal tool.
    Menu.setApplicationMenu(null);

    if (!verifyVendorBinaries()) {
      app.quit();
      return;
    }

    ipcMain.handle("choose-directory", async () => {
      const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
      if (result.canceled || !result.filePaths[0]) return null;
      writeSettings({ lastDirectory: result.filePaths[0] });
      return result.filePaths[0];
    });

    ipcMain.handle("get-last-directory", () => readSettings().lastDirectory ?? null);

    ipcMain.handle("get-max-concurrent-downloads", () => readSettings().maxConcurrentDownloads ?? null);

    ipcMain.handle("set-max-concurrent-downloads", (_event, value) => {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 1) return;
      writeSettings({ maxConcurrentDownloads: Math.floor(n) });
    });

    if (app.isPackaged) {
      await startEmbeddedServer();
      createWindow(`http://localhost:${EMBEDDED_SERVER_PORT}`);
    } else {
      createWindow(DEV_SERVER_URL);
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow(app.isPackaged ? `http://localhost:${EMBEDDED_SERVER_PORT}` : DEV_SERVER_URL);
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    cancelAllServerJobs();
  });
}
