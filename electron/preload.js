const { contextBridge, ipcRenderer } = require("electron");

function resolveInitialApiBaseUrl() {
  try {
    const param = new URLSearchParams(window.location.search).get("api");
    if (param && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(param)) {
      return param.replace(/\/+$/, "");
    }
  } catch {
    // Ignore when running on file:// splash page
  }
  const arg = process.argv.find((a) => a.startsWith("--studioflow-api-url="));
  if (arg) {
    return arg.slice("--studioflow-api-url=".length).replace(/\/+$/, "");
  }
  return "http://127.0.0.1:8000";
}

let cachedApiBaseUrl = resolveInitialApiBaseUrl();

const bridge = {
  get apiBaseUrl() {
    return cachedApiBaseUrl;
  },
  getAppVersion: () => ipcRenderer.invoke("studioflow:get-version"),
  getDesktopInfo: async () => {
    const info = await ipcRenderer.invoke("studioflow:get-info");
    if (info && typeof info.apiBaseUrl === "string" && info.apiBaseUrl) {
      cachedApiBaseUrl = info.apiBaseUrl.replace(/\/+$/, "");
    }
    return info;
  },
  checkForUpdates: () => ipcRenderer.invoke("studioflow:check-updates"),
  downloadUpdate: () => ipcRenderer.invoke("studioflow:download-update"),
  installUpdate: () => ipcRenderer.invoke("studioflow:install-update"),
  onUpdateStatus: (listener) => {
    if (typeof listener !== "function") return () => {};
    const handler = (_event, status) => listener(status);
    ipcRenderer.on("studioflow:update-status", handler);
    return () => ipcRenderer.removeListener("studioflow:update-status", handler);
  },
  selectLibraryFolder: async () => {
    const res = await ipcRenderer.invoke("studioflow:select-library-folder");
    if (res && !res.canceled && res.apiBaseUrl) {
      cachedApiBaseUrl = String(res.apiBaseUrl).replace(/\/+$/, "");
    }
    return res;
  },
  openExternal: (url) => ipcRenderer.invoke("studioflow:open-external", url),
  setFullScreen: (flag) => ipcRenderer.invoke("studioflow:set-fullscreen", Boolean(flag)),
  isFullScreen: () => ipcRenderer.invoke("studioflow:is-fullscreen"),
  onFullScreenChange: (listener) => {
    if (typeof listener !== "function") return () => {};
    const handler = (_event, isFull) => listener(Boolean(isFull));
    ipcRenderer.on("studioflow:fullscreen-change", handler);
    return () => ipcRenderer.removeListener("studioflow:fullscreen-change", handler);
  },
  getShortcuts: () => ipcRenderer.invoke("studioflow:get-shortcuts"),
  saveShortcuts: (shortcuts) => ipcRenderer.invoke("studioflow:save-shortcuts", shortcuts),
  getSurfaceTexture: () => ipcRenderer.invoke("studioflow:get-surface-texture"),
  saveSurfaceTexture: (texture) => ipcRenderer.invoke("studioflow:save-surface-texture", texture),
  getSyncStatus: () => ipcRenderer.invoke("studioflow:get-sync-status"),
  startSync: (opts) => ipcRenderer.invoke("studioflow:start-sync", opts),
  stopSync: () => ipcRenderer.invoke("studioflow:stop-sync"),
  onSyncStatus: (listener) => {
    if (typeof listener !== "function") return () => {};
    const handler = (_event, status) => listener(status);
    ipcRenderer.on("studioflow:sync-status", handler);
    return () => ipcRenderer.removeListener("studioflow:sync-status", handler);
  },
  retryStartup: () => ipcRenderer.invoke("studioflow:retry-startup"),
  runRuntimeSetup: () => ipcRenderer.invoke("studioflow:run-runtime-setup"),
  onSplashStatus: (listener) => {
    if (typeof listener !== "function") return () => {};
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on("studioflow:splash-status", handler);
    return () => ipcRenderer.removeListener("studioflow:splash-status", handler);
  },
};

contextBridge.exposeInMainWorld("studioflowDesktop", bridge);
