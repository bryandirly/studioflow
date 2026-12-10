const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");

const { BackendManager, findFreePort } = require("./backendManager");
const { SyncManager } = require("./syncManager");
const { StudioFlowUpdater } = require("./updater");

// Pin canonical userData folder to %APPDATA%\StudioFlow (never %APPDATA%\studioflow-desktop)
app.setName("StudioFlow");
if (process.platform === "win32") {
  app.setAppUserModelId("com.studioflow.desktop");
}
const CANONICAL_USER_DATA = path.join(app.getPath("appData"), "StudioFlow");
app.setPath("userData", CANONICAL_USER_DATA);

// Ensure single instance across Windows
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

let mainWindow = null;
let staticServer = null;
let uiPort = null;
let backendManager = null;
let syncManager = null;
let updater = null;
let activeApiBaseUrl = "http://127.0.0.1:8000";
let activeRuntimeMode = "initializing";
let activeDataDir = "";
let isQuitting = false;

function getConfigPath() {
  return path.join(app.getPath("userData"), "desktop-config.json");
}

function readDesktopConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeDesktopConfig(patch) {
  const next = { ...readDesktopConfig(), ...patch };
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(next, null, 2), "utf8");
  } catch {
    // Non-blocking config write
  }
  return next;
}

/**
 * Smart Library Folder Resolution Priority:
 * 1. Valid user-configured `dataDir` in `%APPDATA%\StudioFlow\desktop-config.json`
 * 2. Existing `%APPDATA%\StudioFlow\storage` (contains `studioflow.db`, `audio/`, or `tracks/`) -> auto-adopted
 * 3. Clean empty `%APPDATA%\StudioFlow\storage` initialized on brand-new installs
 */
function resolveDataDir() {
  const defaultDir = path.join(CANONICAL_USER_DATA, "storage");
  const defaultHasLibrary =
    fs.existsSync(path.join(defaultDir, "studioflow.db")) ||
    fs.existsSync(path.join(defaultDir, "audio")) ||
    fs.existsSync(path.join(defaultDir, "tracks"));

  const cfg = readDesktopConfig();
  if (cfg.dataDir && typeof cfg.dataDir === "string") {
    const candidate = path.resolve(cfg.dataDir);
    if (fs.existsSync(candidate)) {
      // Guard against stale accidental studioflow-desktop empty folder if canonical StudioFlow library exists
      const isLegacyEmptyDir =
        candidate.toLowerCase().includes("studioflow-desktop") &&
        defaultHasLibrary;
      if (!isLegacyEmptyDir) {
        return candidate;
      }
    }
  }

  fs.mkdirSync(defaultDir, { recursive: true });
  writeDesktopConfig({ dataDir: defaultDir });
  if (defaultHasLibrary) {
    console.log(`[StudioFlow] Adopted existing library folder: ${defaultDir}`);
  } else {
    console.log(`[StudioFlow] Initialized clean library folder: ${defaultDir}`);
  }
  return defaultDir;
}

function getResourcePaths() {
  if (app.isPackaged) {
    const unpackedIco = path.join(process.resourcesPath, "icon.ico");
    const bundledIco = path.join(__dirname, "assets", "icon.ico");
    const bundledPng = path.join(__dirname, "assets", "icon.png");
    const iconPath = fs.existsSync(unpackedIco)
      ? unpackedIco
      : fs.existsSync(bundledIco)
        ? bundledIco
        : bundledPng;
    return {
      repoRoot: null,
      frontendDir: path.join(process.resourcesPath, "frontend"),
      backendDir: path.join(process.resourcesPath, "backend"),
      iconPath,
    };
  }
  const repoRoot = path.resolve(__dirname, "..");
  const devIco = path.join(__dirname, "assets", "icon.ico");
  const devPng = path.join(__dirname, "assets", "icon.png");
  return {
    repoRoot,
    frontendDir: path.join(repoRoot, "frontend", "out"),
    backendDir: path.join(repoRoot, "backend"),
    iconPath: process.platform === "win32" && fs.existsSync(devIco) ? devIco : devPng,
  };
}

async function startStaticUiServer(frontendDir) {
  if (staticServer && uiPort) {
    return `http://127.0.0.1:${uiPort}`;
  }
  const resolvedRoot = path.resolve(frontendDir);
  const port = await findFreePort(0);

  await new Promise((resolve, reject) => {
    staticServer = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
        let relPath = decodeURIComponent(reqUrl.pathname || "/");
        if (relPath === "/" || relPath === "") {
          relPath = "/index.html";
        }
        let target = path.resolve(resolvedRoot, "." + relPath);
        if (!target.startsWith(resolvedRoot)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }
        if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
          target = path.join(target, "index.html");
        }
        if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
          target = path.join(resolvedRoot, "index.html");
        }
        const ext = path.extname(target).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        const headers = {
          "Content-Type": contentType,
          "Cache-Control":
            ext === ".html" ? "no-cache" : "public, max-age=31536000, immutable",
        };
        res.writeHead(200, headers);
        fs.createReadStream(target).pipe(res);
      } catch {
        res.writeHead(500);
        res.end("Internal Server Error");
      }
    });
    staticServer.on("error", reject);
    staticServer.listen(port, "127.0.0.1", () => {
      uiPort = port;
      resolve();
    });
  });

  return `http://127.0.0.1:${uiPort}`;
}

function sendSplashStatus(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("studioflow:splash-status", payload);
  }
}

function createMainWindow(iconPath) {
  const cfg = readDesktopConfig();
  const bounds = cfg.windowBounds || {};
  const width =
    typeof bounds.width === "number" && bounds.width >= 960
      ? bounds.width
      : 1400;
  const height =
    typeof bounds.height === "number" && bounds.height >= 640
      ? bounds.height
      : 880;

  mainWindow = new BrowserWindow({
    width,
    height,
    x: typeof bounds.x === "number" ? bounds.x : undefined,
    y: typeof bounds.y === "number" ? bounds.y : undefined,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#0B0B0D",
    title: "StudioFlow",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once("ready-to-show", () => {
    if (bounds.maximized) {
      mainWindow.maximize();
    }
    mainWindow.show();
  });

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFullScreen()) return;
    const isMax = mainWindow.isMaximized();
    const normal = isMax
      ? mainWindow.getNormalBounds()
      : mainWindow.getBounds();
    writeDesktopConfig({
      windowBounds: {
        width: normal.width,
        height: normal.height,
        x: normal.x,
        y: normal.y,
        maximized: isMax,
      },
    });
  };

  mainWindow.on("resize", persistBounds);
  mainWindow.on("move", persistBounds);
  mainWindow.on("close", persistBounds);

  mainWindow.on("enter-full-screen", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("studioflow:fullscreen-change", true);
    }
  });
  mainWindow.on("leave-full-screen", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("studioflow:fullscreen-change", false);
    }
  });

  // Open external links safely in default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  return mainWindow;
}

async function bootAppServices() {
  const { frontendDir } = getResourcePaths();
  // Milestone 1 (18%): splash window ready
  sendSplashStatus({ progress: 0.18, stage: "window-ready" });

  try {
    // Milestone 2 (45%): launching local Python / FastAPI audio engine
    sendSplashStatus({ progress: 0.45, stage: "starting-engine" });
    const backend = await backendManager.start({
      dataDir: activeDataDir,
      preferredPort: 8000,
    });
    activeApiBaseUrl = backend.apiBaseUrl;
    activeRuntimeMode = backend.runtimeMode;

    // Milestone 3 (78%): audio engine healthy, preparing library & static UI server
    sendSplashStatus({ progress: 0.78, stage: "loading-library" });

    // In dev mode, load Next dev server if STUDIOFLOW_DEV_URL is passed; otherwise serve compiled static export
    let appUrl;
    if (!app.isPackaged && process.env.STUDIOFLOW_DEV_URL) {
      const base = process.env.STUDIOFLOW_DEV_URL.replace(/\/+$/, "");
      appUrl = `${base}/?api=${encodeURIComponent(activeApiBaseUrl)}`;
    } else {
      if (!fs.existsSync(path.join(frontendDir, "index.html"))) {
        throw new Error(
          `Compiled static frontend not found at ${frontendDir}. Run 'npm run frontend:build' first.`
        );
      }
      const uiBase = await startStaticUiServer(frontendDir);
      appUrl = `${uiBase}/?api=${encodeURIComponent(activeApiBaseUrl)}`;
    }

    // Milestone 4 (100%): smooth completion + fade out into main StudioFlow workspace
    sendSplashStatus({ progress: 1.0, stage: "ready", done: true });
    await new Promise((resolve) => setTimeout(resolve, 260));

    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(appUrl);
    }

    // Silent background update check after UI loads (never blocks or shows offline error popups)
    if (updater && app.isPackaged) {
      setTimeout(() => {
        void updater.checkForUpdates({ silent: true });
      }, 4000);
    }
  } catch (err) {
    sendSplashStatus({
      message: "Audio engine could not start",
      error: err && err.message ? String(err.message) : String(err),
      code: err && err.code ? String(err.code) : "STARTUP_ERROR",
    });
  }
}

function registerIpcHandlers() {
  ipcMain.handle("studioflow:get-version", () => app.getVersion());

  ipcMain.handle("studioflow:get-info", () => ({
    isDesktop: true,
    isPackaged: app.isPackaged,
    version: app.getVersion(),
    apiBaseUrl: activeApiBaseUrl,
    dataDir: activeDataDir,
    platform: process.platform,
    runtimeMode: activeRuntimeMode,
  }));

  ipcMain.handle("studioflow:check-updates", async () => {
    if (!updater) {
      return { state: "dev", currentVersion: app.getVersion() };
    }
    return updater.checkForUpdates({ silent: false });
  });

  ipcMain.handle("studioflow:download-update", async () => {
    if (!updater) {
      return { state: "dev", currentVersion: app.getVersion() };
    }
    return updater.downloadUpdate();
  });

  ipcMain.handle("studioflow:install-update", async () => {
    if (!updater) return;
    isQuitting = true;
    if (staticServer) {
      try {
        staticServer.close();
      } catch {
        // Ignore
      }
      staticServer = null;
    }
    if (syncManager) {
      await syncManager.stop();
    }
    await backendManager.stop();
    updater.installUpdate();
  });

  ipcMain.handle("studioflow:select-library-folder", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { canceled: true };
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Select StudioFlow Library Folder",
      defaultPath: activeDataDir || app.getPath("userData"),
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const chosen = path.resolve(result.filePaths[0]);
    if (chosen === activeDataDir) {
      return {
        canceled: false,
        dataDir: activeDataDir,
        apiBaseUrl: activeApiBaseUrl,
      };
    }

    try {
      activeDataDir = chosen;
      writeDesktopConfig({ dataDir: chosen });
      const restarted = await backendManager.start({
        dataDir: chosen,
        preferredPort: 8000,
      });
      activeApiBaseUrl = restarted.apiBaseUrl;
      activeRuntimeMode = restarted.runtimeMode;
      return {
        canceled: false,
        dataDir: activeDataDir,
        apiBaseUrl: activeApiBaseUrl,
      };
    } catch (err) {
      return {
        canceled: false,
        error:
          err && err.message
            ? String(err.message)
            : "Failed to restart audio engine for selected folder.",
      };
    }
  });

  ipcMain.handle("studioflow:open-external", async (_event, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle("studioflow:set-fullscreen", (_event, flag) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const next = Boolean(flag);
    if (mainWindow.isFullScreen() !== next) {
      mainWindow.setFullScreen(next);
    }
    return mainWindow.isFullScreen();
  });

  ipcMain.handle("studioflow:is-fullscreen", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    return mainWindow.isFullScreen();
  });

  ipcMain.handle("studioflow:get-shortcuts", () => {
    const cfg = readDesktopConfig();
    return cfg.shortcuts && typeof cfg.shortcuts === "object" ? cfg.shortcuts : null;
  });

  ipcMain.handle("studioflow:save-shortcuts", (_event, shortcuts) => {
    if (!shortcuts || typeof shortcuts !== "object") return false;
    writeDesktopConfig({ shortcuts });
    return true;
  });

  ipcMain.handle("studioflow:get-surface-texture", () => {
    const cfg = readDesktopConfig();
    const val = cfg.surfaceTexture;
    return val === "plain" || val === "marble" || val === "paper" || val === "grain"
      ? val
      : null;
  });

  ipcMain.handle("studioflow:save-surface-texture", (_event, texture) => {
    if (
      texture !== "plain" &&
      texture !== "marble" &&
      texture !== "paper" &&
      texture !== "grain"
    ) {
      return false;
    }
    writeDesktopConfig({ surfaceTexture: texture });
    return true;
  });

  ipcMain.handle("studioflow:get-sync-status", () => {
    return syncManager ? syncManager.getStatus() : { active: false, status: "stopped", mode: "lan" };
  });

  ipcMain.handle("studioflow:start-sync", async (_event, opts) => {
    if (!syncManager) {
      return { active: false, status: "error", error: "Sync manager is not ready yet." };
    }
    return syncManager.start(opts || { mode: "lan" });
  });

  ipcMain.handle("studioflow:stop-sync", async () => {
    if (!syncManager) {
      return { active: false, status: "stopped", mode: "lan" };
    }
    return syncManager.stop();
  });

  ipcMain.handle("studioflow:retry-startup", async () => {
    await bootAppServices();
  });

  ipcMain.handle("studioflow:run-runtime-setup", async () => {
    const { backendDir } = getResourcePaths();
    const setupScript = path.join(backendDir, "setup-runtime.ps1");
    if (process.platform !== "win32" || !fs.existsSync(setupScript)) {
      sendSplashStatus({
        message: "Manual Python setup required",
        error: `Could not locate setup script at ${setupScript}.`,
        code: "RUNTIME_MISSING",
      });
      return;
    }

    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        setupScript,
        "-RequirementsPath",
        path.join(backendDir, "requirements.txt"),
      ],
      { windowsHide: false, stdio: "ignore" }
    );
    child.on("exit", (code) => {
      if (code === 0) {
        void bootAppServices();
      } else {
        sendSplashStatus({
          message: "Audio engine setup did not complete",
          error: `Installer exited with code ${code}. Ensure Python 3.10+ is installed and try again.`,
          code: "RUNTIME_MISSING",
        });
      }
    });
  });
}

app.on("second-instance", () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
    if (typeof mainWindow.moveTop === "function") {
      mainWindow.moveTop();
    }
  }
});

app.whenReady().then(async () => {
  const { backendDir, repoRoot, iconPath } = getResourcePaths();
  activeDataDir = resolveDataDir();

  backendManager = new BackendManager({
    isPackaged: app.isPackaged,
    backendDir,
    repoRoot,
    onLog: (line) => console.log(`[Backend] ${line}`),
  });

  syncManager = new SyncManager({
    getBackendBaseUrl: () => activeApiBaseUrl,
    onStatusChange: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("studioflow:sync-status", status);
      }
    },
  });

  updater = new StudioFlowUpdater({
    onStatus: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("studioflow:update-status", status);
      }
    },
  });

  registerIpcHandlers();
  createMainWindow(iconPath);
  await mainWindow.loadFile(path.join(__dirname, "splash.html"));
  await bootAppServices();
});

async function shutdownCleanly() {
  if (isQuitting) return;
  isQuitting = true;
  if (staticServer) {
    try {
      staticServer.close();
    } catch {
      // Ignore
    }
    staticServer = null;
  }
  if (syncManager) {
    await syncManager.stop();
  }
  if (backendManager) {
    await backendManager.stop();
  }
}

app.on("before-quit", (event) => {
  if (!isQuitting) {
    event.preventDefault();
    // Use app.quit() (not app.exit(0)) once cleaned up so electron-updater's
    // autoInstallOnAppQuit hook runs cleanly on will-quit/quit when an update is staged.
    void shutdownCleanly().finally(() => app.quit());
  }
});

app.on("window-all-closed", () => {
  void shutdownCleanly().finally(() => app.quit());
});
