const { app, BrowserWindow, ipcMain, dialog, Menu, shell, nativeTheme } = require("electron");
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
// Loopback only: the embedded server has no auth, so it shouldn't be reachable from the LAN.
const EMBEDDED_SERVER_HOST = "127.0.0.1";
const EMBEDDED_SERVER_URL = `http://${EMBEDDED_SERVER_HOST}:${EMBEDDED_SERVER_PORT}`;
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

// Download history lives in its own file: it changes on every finished download and
// rewriting settings.json each time would risk clobbering the user's settings.
const HISTORY_PATH = path.join(app.getPath("userData"), "history.json");
const HISTORY_MAX_ENTRIES = 100;

function readHistory() {
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeHistory(entries) {
  fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(entries.slice(-HISTORY_MAX_ENTRIES)));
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
    width: 960,
    height: 720,
    minWidth: 640,
    minHeight: 520,
    // Matches the app's --bg token so there is no white flash before the page paints.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1e1e20" : "#f6f6f7",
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

// Runs the app's own Next.js server inside Electron's main process instead of spawning a
// separate `next start` child process, so the whole thing lives and dies with the Electron
// app (jobs.ts keeps its state on globalThis, which the close-confirmation flow relies on).
// Only used when packaged — in dev, `npm run electron:dev` already has a real `next dev`
// running with hot reload.
//
// The packaged app ships Next's *standalone* output (resources/server, see `extraResources`
// in package.json) rather than the whole node_modules. Its server.js starts listening as a
// side effect of being required, so we only have to configure it through env vars and wait
// until it answers. Note server.js calls process.chdir() into its own folder; nothing in
// the main process relies on the cwd (all paths here are absolute).
async function startEmbeddedServer() {
  process.env.PORT = String(EMBEDDED_SERVER_PORT);
  process.env.HOSTNAME = EMBEDDED_SERVER_HOST;
  require(path.join(process.resourcesPath, "server", "server.js"));
  await waitForServer(EMBEDDED_SERVER_URL, 30000);
}

function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() > deadline) reject(new Error(`El servidor interno no arrancó en ${url}`));
        else setTimeout(attempt, 200);
      });
    };
    attempt();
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

    ipcMain.handle("get-default-download-dir", () => app.getPath("downloads"));

    // Both only act on files the app itself produced (paths come from the download
    // history), and report a readable error instead of throwing when the file is gone.
    ipcMain.handle("open-path", async (_event, target) => {
      if (typeof target !== "string" || !fs.existsSync(target)) return "El archivo ya no existe.";
      return (await shell.openPath(target)) || null;
    });

    ipcMain.handle("show-in-folder", (_event, target) => {
      if (typeof target !== "string" || !fs.existsSync(target)) return "El archivo ya no existe.";
      shell.showItemInFolder(target);
      return null;
    });

    ipcMain.handle("path-exists", (_event, target) => typeof target === "string" && fs.existsSync(target));

    ipcMain.handle("read-history", () => readHistory());
    ipcMain.handle("write-history", (_event, entries) => {
      if (Array.isArray(entries)) writeHistory(entries);
    });

    if (app.isPackaged) {
      await startEmbeddedServer();
      createWindow(EMBEDDED_SERVER_URL);
    } else {
      createWindow(DEV_SERVER_URL);
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow(app.isPackaged ? EMBEDDED_SERVER_URL : DEV_SERVER_URL);
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
