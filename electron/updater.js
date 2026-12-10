const { app } = require("electron");

class StudioFlowUpdater {
  constructor({ onStatus }) {
    this.onStatus = typeof onStatus === "function" ? onStatus : () => {};
    this.currentVersion = app.getVersion();
    this.status = {
      state: app.isPackaged ? "idle" : "dev",
      currentVersion: this.currentVersion,
      availableVersion: null,
      percent: null,
      message: null,
    };
    this.autoUpdater = null;

    if (app.isPackaged) {
      try {
        const { autoUpdater } = require("electron-updater");
        autoUpdater.autoDownload = false;
        autoUpdater.autoInstallOnAppQuit = true;
        autoUpdater.allowPrerelease = false;
        this.autoUpdater = autoUpdater;
        this._bindEvents();
      } catch (err) {
        this._emit({
          state: "error",
          message: `Updater unavailable: ${err.message}`,
        });
      }
    }
  }

  _emit(patch) {
    this.status = {
      ...this.status,
      ...patch,
      currentVersion: this.currentVersion,
    };
    this.onStatus(this.status);
    return this.status;
  }

  _bindEvents() {
    if (!this.autoUpdater) return;

    this.autoUpdater.on("checking-for-update", () => {
      this._emit({ state: "checking", percent: null, message: null });
    });

    this.autoUpdater.on("update-available", (info) => {
      this._emit({
        state: "available",
        availableVersion: info && info.version ? String(info.version) : null,
        percent: null,
        message: null,
      });
    });

    this.autoUpdater.on("update-not-available", () => {
      this._emit({
        state: "not-available",
        availableVersion: null,
        percent: null,
        message: null,
      });
    });

    this.autoUpdater.on("download-progress", (progress) => {
      this._emit({
        state: "downloading",
        percent:
          progress && typeof progress.percent === "number"
            ? Math.max(0, Math.min(100, progress.percent))
            : 0,
        message: null,
      });
    });

    this.autoUpdater.on("update-downloaded", (info) => {
      this._emit({
        state: "downloaded",
        availableVersion:
          (info && info.version ? String(info.version) : null) ||
          this.status.availableVersion,
        percent: 100,
        message: null,
      });
    });

    this.autoUpdater.on("error", (err) => {
      // Quietly handle offline / network errors without crashing or spamming alerts
      const raw = err && err.message ? String(err.message) : "Update check failed.";
      const offline =
        /ENOTFOUND|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|ETIMEDOUT|net::/i.test(
          raw
        );
      this._emit({
        state: "error",
        percent: null,
        message: offline ? "Offline — connect to the internet to check for updates." : raw,
      });
    });
  }

  async checkForUpdates({ silent = false } = {}) {
    if (!app.isPackaged || !this.autoUpdater) {
      return this._emit({ state: "dev", message: null });
    }
    try {
      this._emit({ state: "checking", message: null });
      await this.autoUpdater.checkForUpdates();
      return this.status;
    } catch (err) {
      if (silent) {
        return this._emit({ state: "idle", message: null });
      }
      const raw = err && err.message ? String(err.message) : "Unable to check for updates.";
      const offline =
        /ENOTFOUND|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|ETIMEDOUT|net::/i.test(
          raw
        );
      return this._emit({
        state: "error",
        message: offline ? "Offline — unable to reach GitHub Releases." : raw,
      });
    }
  }

  async downloadUpdate() {
    if (!app.isPackaged || !this.autoUpdater) {
      return this.status;
    }
    try {
      this._emit({ state: "downloading", percent: 0, message: null });
      await this.autoUpdater.downloadUpdate();
      return this.status;
    } catch (err) {
      return this._emit({
        state: "error",
        message: err && err.message ? String(err.message) : "Update download failed.",
      });
    }
  }

  installUpdate() {
    if (!app.isPackaged || !this.autoUpdater) return;
    // Silent in-place NSIS differential update (`isSilent=true`) + automatic relaunch (`isForceRunAfter=true`)
    this.autoUpdater.quitAndInstall(true, true);
  }
}

module.exports = { StudioFlowUpdater };
