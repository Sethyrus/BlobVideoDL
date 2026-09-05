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

const TERMINAL_JOB_STATUSES = new Set(["done", "error", "cancelled"]);

/** Download jobs (not analyze jobs) that haven't reached a terminal status yet. */
function activeDownloadJobs() {
  const jobs = globalThis.__blobdlJobs;
  if (!jobs) return [];
  return Array.from(jobs.values()).filter(
    (job) => job.kind === "download" && !TERMINAL_JOB_STATUSES.has(job.status)
  );
}

/**
 * Cancelling a job only *requests* it stop — the actual cleanup (killing ffmpeg,
 * deleting the partial file) finishes asynchronously afterwards. This polls until
 * every job has actually settled, so quitting doesn't race that cleanup and leave a
 * partial .mp4 behind. Capped so a stuck job can never make the app unclosable.
 */
function waitForJobsToSettle(timeoutMs) {
  const start = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (activeDownloadJobs().length === 0 || Date.now() - start > timeoutMs) {
        resolve();
        return;
      }
      setTimeout(check, 150);
    };
    check();
  });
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

  // Standard Electron "confirm before quit" recipe: prevent the window from actually
  // closing, ask, and only close for real once the user confirms — this is the hook
  // that fires for every real close path (the window's X, Alt+F4, Cmd+Q), since they
  // all go through attempting to close this BrowserWindow.
  let forceClose = false;
  mainWindow.on("close", (event) => {
    if (forceClose) return;
    const active = activeDownloadJobs();
    if (active.length === 0) return;

    event.preventDefault();
    dialog
      .showMessageBox(mainWindow, {
        type: "warning",
        buttons: ["Cancelar", "Salir de todos modos"],
        defaultId: 0,
        cancelId: 0,
        message:
          active.length === 1
            ? "Hay 1 descarga en curso. Si sales ahora se cancelará y se borrará el archivo parcial."
            : `Hay ${active.length} descargas en curso. Si sales ahora se cancelarán y se borrarán los archivos parciales.`,
      })
      .then(async ({ response }) => {
        if (response !== 1) return;
        cancelAllServerJobs();
        await waitForJobsToSettle(5000);
        forceClose = true;
        mainWindow.close();
      });
  });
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

    ipcMain.handle("choose-file", async (_event, filters) => {
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ["openFile"],
        filters: filters || [{ name: "All Files", extensions: ["*"] }],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      return result.filePaths[0];
    });

    // Generic pair backed by the same settings.json, so a new setting never needs new
    // IPC plumbing — just a new key from the renderer side (see src/lib/settings.ts).
    ipcMain.handle("get-setting", (_event, key) => readSettings()[key] ?? null);

    ipcMain.handle("set-setting", (_event, key, value) => {
      writeSettings({ [key]: value });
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
}
