"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Download,
  FolderOpen,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Sun,
} from "lucide-react";
import { api, setRuntimeApiBaseUrl } from "@/lib/api";
import type {
  CacheStats,
  DesktopInfo,
  DesktopUpdateStatus,
  HealthResponse,
} from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { ThemeMode, useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import { ToolbarButton } from "@/components/ui/controls";

interface SettingsViewProps {
  onLibraryFolderChanged?: () => void;
}

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  description: string;
  icon: typeof Moon;
}> = [
  {
    id: "light",
    label: "Light",
    description: "Light appearance",
    icon: Sun,
  },
  {
    id: "dark",
    label: "Dark",
    description: "Dark appearance",
    icon: Moon,
  },
  {
    id: "system",
    label: "System",
    description: "Match system",
    icon: Monitor,
  },
];

const SHORTCUTS: Array<[string, string]> = [
  ["Play or pause", "Space"],
  ["Seek backward or forward 5s", "← / →"],
  ["Toggle A-B loop", "L"],
  ["Mute or unmute", "M"],
  ["Exit full-screen player", "Esc"],
];

export function SettingsView({ onLibraryFolderChanged }: SettingsViewProps) {
  const { mode, resolvedTheme, setThemeMode } = useTheme();
  const { setStemMixerEnabled, refreshCurrentStems } = usePlayer();
  const { showToast } = useToast();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [desktopInfo, setDesktopInfo] = useState<DesktopInfo | null>(null);
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus | null>(
    null
  );
  const [changingFolder, setChangingFolder] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [lastClearedText, setLastClearedText] = useState<string | null>(null);
  const [clearingMixerStems, setClearingMixerStems] = useState(false);
  const [lastClearedMixerText, setLastClearedMixerText] = useState<
    string | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isLight = resolvedTheme === "light";

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const desktopBridge =
        typeof window !== "undefined" ? window.studioflowDesktop : undefined;
      const [healthData, cacheData, infoData] = await Promise.all([
        api.getHealth(),
        api.getStorageCache().catch(() => null),
        desktopBridge ? desktopBridge.getDesktopInfo().catch(() => null) : null,
      ]);
      setHealth(healthData);
      if (cacheData) {
        setCacheStats(cacheData);
      }
      if (infoData) {
        setDesktopInfo(infoData);
        setUpdateStatus((prev) =>
          prev ?? {
            state: infoData.isPackaged ? "idle" : "dev",
            currentVersion: infoData.version,
          }
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to reach backend server."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.studioflowDesktop) return;
    return window.studioflowDesktop.onUpdateStatus((status) => {
      setUpdateStatus(status);
    });
  }, []);

  const handleChangeLibraryFolder = async () => {
    const bridge =
      typeof window !== "undefined" ? window.studioflowDesktop : undefined;
    if (!bridge) return;
    setChangingFolder(true);
    try {
      const res = await bridge.selectLibraryFolder();
      if (res.canceled) return;
      if (res.error) {
        showToast(res.error, "error");
        return;
      }
      if (res.apiBaseUrl) {
        setRuntimeApiBaseUrl(res.apiBaseUrl);
      }
      showToast(
        `Library folder linked to ${res.dataDir ?? "selected folder"}.`,
        "success"
      );
      await loadHealth();
      onLibraryFolderChanged?.();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to switch library folder.",
        "error"
      );
    } finally {
      setChangingFolder(false);
    }
  };

  const handleCheckForUpdates = async () => {
    const bridge =
      typeof window !== "undefined" ? window.studioflowDesktop : undefined;
    if (!bridge) return;
    try {
      const status = await bridge.checkForUpdates();
      setUpdateStatus(status);
      if (status.state === "not-available") {
        showToast("StudioFlow is up to date.", "info");
      } else if (status.state === "error" && status.message) {
        showToast(status.message, "info");
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Unable to check for updates.",
        "error"
      );
    }
  };

  const handleDownloadUpdate = async () => {
    const bridge =
      typeof window !== "undefined" ? window.studioflowDesktop : undefined;
    if (!bridge) return;
    try {
      const status = await bridge.downloadUpdate();
      setUpdateStatus(status);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to download update.",
        "error"
      );
    }
  };

  const handleInstallUpdate = async () => {
    const bridge =
      typeof window !== "undefined" ? window.studioflowDesktop : undefined;
    if (!bridge) return;
    await bridge.installUpdate();
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    setLastClearedText(null);
    try {
      const res = await api.clearStorageCache();
      const updated = await api.getStorageCache().catch(() => null);
      if (updated) {
        setCacheStats(updated);
      }
      const message =
        res.cleared_files > 0
          ? `Freed ${res.freed_mb.toFixed(1)} MB (${res.cleared_files} temporary ${res.cleared_files === 1 ? "file" : "files"} removed).`
          : "Temporary cache is already empty.";
      setLastClearedText(message);
      showToast(message, "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to clear temporary cache.",
        "error"
      );
    } finally {
      setClearingCache(false);
    }
  };

  const handleClearMixerStems = async () => {
    const confirmed = window.confirm(
      `Clear all saved stems (${cacheStats?.mixer_stems_mb.toFixed(1) ?? "0.0"} MB)? Original tracks, playlists, lyrics, chord analyses, and sheet music will remain untouched.`
    );
    if (!confirmed) return;
    setClearingMixerStems(true);
    setLastClearedMixerText(null);
    try {
      setStemMixerEnabled(false);
      const res = await api.clearSavedMixerStems();
      const updated = await api.getStorageCache().catch(() => null);
      if (updated) {
        setCacheStats(updated);
      }
      await refreshCurrentStems();
      const message =
        res.cleared_files > 0
          ? `Freed ${res.freed_mb.toFixed(1)} MB (${res.cleared_tracks} ${res.cleared_tracks === 1 ? "track" : "tracks"} cleared).`
          : "No saved stems to clear.";
      setLastClearedMixerText(message);
      showToast(message, "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to clear saved stems.",
        "error"
      );
    } finally {
      setClearingMixerStems(false);
    }
  };

  const cardSurface = isLight
    ? "border-slate-900/[0.08] bg-white"
    : "border-white/[0.08] bg-white/[0.03]";
  const dividerClass = isLight
    ? "divide-slate-900/[0.08]"
    : "divide-white/[0.08]";

  const audioEngineLabel = health
    ? health.hardware.cuda_available && health.hardware.gpu_name
      ? `${health.hardware.gpu_name} (CUDA)`
      : health.hardware.cuda_available
        ? "CUDA GPU"
        : "CPU"
    : "Checking...";

  const savedStemsSummary = cacheStats
    ? `${cacheStats.mixer_stems_mb.toFixed(1)} MB · ${cacheStats.mixer_stems_tracks} ${cacheStats.mixer_stems_tracks === 1 ? "track" : "tracks"}`
    : "0.0 MB · 0 tracks";

  const displayedLibraryPath =
    desktopInfo?.dataDir || health?.storage_path || "";

  const appVersionLabel = desktopInfo?.version
    ? `StudioFlow v${desktopInfo.version}`
    : "StudioFlow v1.0.0";

  const updateSubtext = (() => {
    if (!desktopInfo?.isDesktop) {
      return "Differential patching is available in the installed desktop app.";
    }
    if (!updateStatus || updateStatus.state === "idle") {
      return "Patches download only changed blocks without touching your library.";
    }
    switch (updateStatus.state) {
      case "checking":
        return "Checking GitHub Releases for updates...";
      case "available":
        return `Version ${updateStatus.availableVersion ?? "new"} is ready to download.`;
      case "downloading":
        return `Downloading patch (${Math.round(updateStatus.percent ?? 0)}%)...`;
      case "downloaded":
        return `Version ${updateStatus.availableVersion ?? "update"} is ready to install.`;
      case "not-available":
        return "You are running the latest version.";
      case "dev":
        return "Running in development mode; updates check in packaged builds.";
      case "error":
        return updateStatus.message || "Unable to reach update server (offline).";
      default:
        return "Patches download only changed blocks without touching your library.";
    }
  })();

  return (
    <div className="mx-auto max-w-2xl space-y-8 p-6 sm:p-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.02em] text-[var(--text-primary)]">
            Settings
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Appearance, audio engine, updates, and local storage preferences.
          </p>
        </div>
        <ToolbarButton
          isLight={isLight}
          onClick={() => void loadHealth()}
          disabled={loading}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </ToolbarButton>
      </div>

      {/* Section 1: Appearance */}
      <section className="space-y-3">
        <h2 className="text-xs font-medium text-[var(--text-secondary)]">
          Appearance
        </h2>
        <div className="grid gap-2.5 sm:grid-cols-3">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const selected = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setThemeMode(opt.id)}
                aria-pressed={selected}
                className={`flex items-center gap-3 rounded-2xl border px-4 py-3.5 text-left transition-colors ${
                  selected
                    ? isLight
                      ? "border-slate-900/30 bg-slate-900/[0.06] text-slate-950"
                      : "border-white/30 bg-white/[0.10] text-white"
                    : isLight
                      ? "border-slate-900/[0.08] bg-white text-slate-800 hover:bg-slate-900/[0.03]"
                      : "border-white/[0.08] bg-white/[0.03] text-white/85 hover:bg-white/[0.06]"
                }`}
              >
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                    selected
                      ? isLight
                        ? "bg-slate-900/[0.10] text-slate-950"
                        : "bg-white/[0.14] text-white"
                      : isLight
                        ? "bg-slate-900/[0.05] text-slate-600"
                        : "bg-white/[0.06] text-white/65"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{opt.label}</p>
                  <p className="truncate text-xs text-[var(--text-secondary)]">
                    {opt.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {error && (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-600 dark:text-red-300">
          Backend unreachable: {error}
        </div>
      )}

      {/* Section 2: System */}
      {health && (
        <section className="space-y-3">
          <h2 className="text-xs font-medium text-[var(--text-secondary)]">
            System
          </h2>
          <div
            className={`divide-y rounded-2xl border ${cardSurface} ${dividerClass}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Audio Engine
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Hardware used for local chords, lyrics, and stem separation
                </p>
              </div>
              <span className="text-sm font-medium text-[var(--text-primary)]">
                {audioEngineLabel}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Library Folder
                </p>
                <p
                  title={displayedLibraryPath}
                  className="select-text mt-0.5 truncate text-xs text-[var(--text-secondary)]"
                >
                  {displayedLibraryPath}
                </p>
              </div>
              {desktopInfo?.isDesktop && (
                <ToolbarButton
                  isLight={isLight}
                  onClick={() => void handleChangeLibraryFolder()}
                  disabled={changingFolder}
                >
                  {changingFolder ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="h-3.5 w-3.5" />
                  )}
                  <span>Change / Link Folder</span>
                </ToolbarButton>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Updates
                </p>
                <p className="mt-0.5 text-xs tabular-nums text-[var(--text-secondary)]">
                  <span className="font-medium text-[var(--text-primary)]">
                    {appVersionLabel}
                  </span>{" "}
                  · {updateSubtext}
                </p>
              </div>

              {desktopInfo?.isDesktop && (
                <div className="flex shrink-0 items-center gap-2">
                  {updateStatus?.state === "available" ? (
                    <ToolbarButton
                      isLight={isLight}
                      onClick={() => void handleDownloadUpdate()}
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download Update</span>
                    </ToolbarButton>
                  ) : updateStatus?.state === "downloaded" ? (
                    <ToolbarButton
                      isLight={isLight}
                      onClick={() => void handleInstallUpdate()}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Restart to Update</span>
                    </ToolbarButton>
                  ) : (
                    <ToolbarButton
                      isLight={isLight}
                      onClick={() => void handleCheckForUpdates()}
                      disabled={
                        updateStatus?.state === "checking" ||
                        updateStatus?.state === "downloading"
                      }
                    >
                      {updateStatus?.state === "checking" ||
                      updateStatus?.state === "downloading" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {updateStatus?.state === "downloading"
                          ? `${Math.round(updateStatus.percent ?? 0)}%`
                          : "Check for Updates"}
                      </span>
                    </ToolbarButton>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Section 3: Storage */}
      {health && (
        <section className="space-y-3">
          <h2 className="text-xs font-medium text-[var(--text-secondary)]">
            Storage
          </h2>
          <div
            className={`divide-y rounded-2xl border ${cardSurface} ${dividerClass}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Temporary Cache
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Pitch transpose and temporary analysis files
                </p>
                {lastClearedText && (
                  <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                    <span>{lastClearedText}</span>
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="text-sm font-medium tabular-nums text-[var(--text-primary)]">
                  {cacheStats ? `${cacheStats.total_mb.toFixed(1)} MB` : "0.0 MB"}
                </span>
                <ToolbarButton
                  isLight={isLight}
                  onClick={() => void handleClearCache()}
                  disabled={
                    clearingCache || !cacheStats || cacheStats.total_bytes === 0
                  }
                >
                  {clearingCache && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>Clear</span>
                </ToolbarButton>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Saved Stems
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  6-stem mixer tracks stored for quick playback
                </p>
                {lastClearedMixerText && (
                  <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                    <span>{lastClearedMixerText}</span>
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="text-sm font-medium tabular-nums text-[var(--text-primary)]">
                  {savedStemsSummary}
                </span>
                <ToolbarButton
                  isLight={isLight}
                  onClick={() => void handleClearMixerStems()}
                  disabled={
                    clearingMixerStems ||
                    !cacheStats ||
                    cacheStats.mixer_stems_bytes === 0
                  }
                >
                  {clearingMixerStems && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>Clear</span>
                </ToolbarButton>
              </div>
            </div>
          </div>

          <p className="px-1 text-xs leading-relaxed text-[var(--text-subdued)]">
            Original tracks, playlists, lyrics, chord analyses, and sheet music
            are never affected.
          </p>
        </section>
      )}

      {/* Section 4: Keyboard Shortcuts */}
      <section className="space-y-3">
        <h2 className="text-xs font-medium text-[var(--text-secondary)]">
          Keyboard Shortcuts
        </h2>
        <div
          className={`divide-y rounded-2xl border ${cardSurface} ${dividerClass}`}
        >
          {SHORTCUTS.map(([label, key]) => (
            <div
              key={label}
              className="flex items-center justify-between gap-4 px-5 py-3 text-sm"
            >
              <span className="text-[var(--text-secondary)]">{label}</span>
              <kbd
                className={`rounded-lg border px-2.5 py-0.5 text-xs font-medium text-[var(--text-primary)] ${
                  isLight
                    ? "border-slate-900/[0.10] bg-slate-900/[0.04]"
                    : "border-white/[0.10] bg-white/[0.06]"
                }`}
              >
                {key}
              </kbd>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
