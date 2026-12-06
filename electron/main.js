const { app, BrowserWindow, ipcMain, dialog, Menu, shell, nativeTheme, net } = require("electron");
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

// --- Update check ---------------------------------------------------------
// The app is unsigned (ad-hoc on macOS), so Squirrel.Mac / electron-updater cannot
// install updates silently: macOS requires a Developer ID signature. Instead we read
// the latest GitHub Release and let the renderer offer the right asset to download.
// One request per app launch; `force` is there for a future "check now" button.
const UPDATE_REPO = "Sethyrus/BlobVideoDL";
const UPDATE_TIMEOUT_MS = 8000;
let updateCheckPromise = null;

async function fetchLatestRelease() {
  const res = await net.fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": `blob-video-dl/${app.getVersion()}`,
    },
    signal: AbortSignal.timeout(UPDATE_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const release = await res.json();
  if (!release || typeof release.tag_name !== "string" || release.draft || release.prerelease) return null;
  return {
    currentVersion: app.getVersion(),
    latestVersion: release.tag_name.replace(/^v/i, ""),
    releaseUrl: typeof release.html_url === "string" ? release.html_url : "",
    assets: Array.isArray(release.assets)
      ? release.assets
          .filter((asset) => asset && typeof asset.name === "string" && typeof asset.browser_download_url === "string")
          .map((asset) => ({ name: asset.name, url: asset.browser_download_url }))
      : [],
    platform: process.platform,
    arch: process.arch,
  };
}

/** Only links to this project's GitHub pages may be opened from the renderer. */
function isAllowedExternalUrl(target) {
  if (typeof target !== "string") return false;
  try {
    const url = new URL(target);
    return (
      url.protocol === "https:" &&
      url.hostname === "github.com" &&
      (url.pathname === `/${UPDATE_REPO}` || url.pathname.startsWith(`/${UPDATE_REPO}/`))
    );
  } catch {
    return false;
  }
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

// jobs.ts is bundled into the embedded Next server, which runs inside this same process
// when packaged (see startEmbeddedServer). It publishes one explicit bridge object on
// globalThis — instead of Electron reaching into its internal maps — so quitting can
// abort in-flight extraction/download jobs (killing their Playwright/ffmpeg child
// processes) and wait for the partial-file cleanup to finish.
function jobsBridge() {
  return globalThis.__blobdlJobsBridge;
}

function cancelAllServerJobs() {
  const bridge = jobsBridge();
  if (!bridge) return 0;
  return bridge.cancelAll();
}

/** Download jobs (not analyze jobs) that haven't reached a terminal status yet. */
function activeDownloadJobs() {
  const bridge = jobsBridge();
  return bridge ? bridge.activeDownloads() : [];
}

/**
 * Cancelling a job only *requests* it stop — the actual cleanup (killing ffmpeg,
 * deleting the partial file) finishes asynchronously afterwards. The bridge polls until
 * every job has actually settled, so quitting doesn't race that cleanup and leave a
 * partial .mp4 behind. Capped so a stuck job can never make the app unclosable.
 */
function waitForJobsToSettle(timeoutMs) {
  const bridge = jobsBridge();
  if (!bridge) return Promise.resolve();
  return bridge.waitForDownloadsToSettle(timeoutMs);
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 960,
    height: 720,
    minWidth: 640,
    minHeight: 520,
    // Matches the app's --bg token so there is no white flash before the page paints.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1e1e20" : "#f6f6f7",
    // Windows gets its taskbar icon from the .exe itself, but a Linux AppImage launched
    // without desktop integration has no .desktop entry for KDE to read, so the window
    // must carry its own icon or Wayland falls back to its generic placeholder.
    icon:
      process.platform === "win32"
        ? path.join(PROJECT_ROOT, "build", "icon.ico")
        : path.join(PROJECT_ROOT, "build", "icons", "512x512.png"),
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
// app (jobs.ts publishes its jobs bridge on globalThis, which the close-confirmation flow uses).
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

    ipcMain.handle("check-for-update", (_event, force = false) => {
      if (force === true) updateCheckPromise = null;
      updateCheckPromise ??= fetchLatestRelease().catch(() => null);
      return updateCheckPromise;
    });

    ipcMain.handle("open-external", async (_event, target) => {
      if (!isAllowedExternalUrl(target)) return "Solo se pueden abrir enlaces de GitHub del proyecto.";
      await shell.openExternal(target);
      return null;
    });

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
