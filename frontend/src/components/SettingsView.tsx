"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  CopyMinus,
  Download,
  FolderOpen,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { api, setRuntimeApiBaseUrl } from "@/lib/api";
import type {
  CacheStats,
  DesktopInfo,
  DesktopUpdateStatus,
  DuplicatesListResponse,
  HealthResponse,
} from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import {
  eventToShortcutCombo,
  formatShortcutLabel,
  SHORTCUT_META,
  ShortcutAction,
  useShortcuts,
} from "@/context/ShortcutsContext";
import { SurfaceTexture, ThemeMode, useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import { ToolbarButton } from "@/components/ui/controls";

interface SettingsViewProps {
  onLibraryFolderChanged?: () => void;
  onLibraryMutated?: () => void;
  onOpenConnectPhone?: () => void;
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
    description: "Soft warm paper",
    icon: Sun,
  },
  {
    id: "dark",
    label: "Dark",
    description: "Obsidian dark",
    icon: Moon,
  },
  {
    id: "system",
    label: "System",
    description: "Match OS theme",
    icon: Monitor,
  },
];

const SURFACE_TEXTURE_OPTIONS: Array<{
  id: SurfaceTexture;
  label: string;
  subtitle: string;
  swatchClass: string;
}> = [
  {
    id: "plain",
    label: "Plain",
    subtitle: "Clean matte",
    swatchClass: "texture-swatch-plain",
  },
  {
    id: "marble",
    label: "Marble",
    subtitle: "Veined stone",
    swatchClass: "texture-swatch-marble",
  },
  {
    id: "paper",
    label: "Paper",
    subtitle: "Tactile paper",
    swatchClass: "texture-swatch-paper",
  },
  {
    id: "grain",
    label: "Fine Grain",
    subtitle: "Subtle grain",
    swatchClass: "texture-swatch-grain",
  },
];

export function SettingsView({
  onLibraryFolderChanged,
  onLibraryMutated,
  onOpenConnectPhone,
}: SettingsViewProps) {
  const { mode, resolvedTheme, surfaceTexture, setThemeMode, setSurfaceTexture } =
    useTheme();
  const { setStemMixerEnabled, refreshCurrentStems } = usePlayer();
  const {
    shortcuts,
    setIsRecordingShortcut,
    setShortcut,
    resetShortcuts,
  } = useShortcuts();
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
  const [cleaningTitles, setCleaningTitles] = useState(false);
  const [lastCleanedTitlesText, setLastCleanedTitlesText] = useState<
    string | null
  >(null);
  const [duplicatesInfo, setDuplicatesInfo] =
    useState<DuplicatesListResponse | null>(null);
  const [dedupModalOpen, setDedupModalOpen] = useState(false);
  const [deduplicating, setDeduplicating] = useState(false);
  const [lastDedupText, setLastDedupText] = useState<string | null>(null);
  const [recordingAction, setRecordingAction] =
    useState<ShortcutAction | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isLight = resolvedTheme === "light";

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const desktopBridge =
        typeof window !== "undefined" ? window.studioflowDesktop : undefined;
      const [healthData, cacheData, dupData, infoData] = await Promise.all([
        api.getHealth(),
        api.getStorageCache().catch(() => null),
        api.listLibraryDuplicates().catch(() => null),
        desktopBridge ? desktopBridge.getDesktopInfo().catch(() => null) : null,
      ]);
      setHealth(healthData);
      if (cacheData) setCacheStats(cacheData);
      if (dupData) setDuplicatesInfo(dupData);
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

  // Capture key press while rebinding a shortcut
  useEffect(() => {
    setIsRecordingShortcut(recordingAction !== null);
    if (!recordingAction) return;

    const handleKeyCapture = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();

      if (event.code === "Escape") {
        setRecordingAction(null);
        return;
      }

      const combo = eventToShortcutCombo(event);
      if (!combo) return; // Ignore standalone Shift/Ctrl/Alt presses

      const { conflictAction } = setShortcut(recordingAction, combo);
      const targetMeta = SHORTCUT_META.find((m) => m.action === recordingAction);
      if (conflictAction) {
        const conflictMeta = SHORTCUT_META.find(
          (m) => m.action === conflictAction
        );
        showToast(
          `Assigned ${formatShortcutLabel(combo)} to ${targetMeta?.label ?? recordingAction} (unbound ${conflictMeta?.label ?? conflictAction}).`,
          "info"
        );
      } else {
        showToast(
          `${targetMeta?.label ?? recordingAction} set to ${formatShortcutLabel(combo)}.`,
          "success"
        );
      }
      setRecordingAction(null);
    };

    const handleWindowBlur = () => setRecordingAction(null);
    window.addEventListener("keydown", handleKeyCapture, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyCapture, true);
      window.removeEventListener("blur", handleWindowBlur);
      setIsRecordingShortcut(false);
    };
  }, [recordingAction, setIsRecordingShortcut, setShortcut, showToast]);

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
      if (updated) setCacheStats(updated);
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
      if (updated) setCacheStats(updated);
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

  const handleCleanTrackTitles = async () => {
    setCleaningTitles(true);
    setLastCleanedTitlesText(null);
    try {
      const res = await api.cleanLibraryTitles(false);
      const message =
        res.updated_count > 0
          ? `Cleaned ${res.updated_count} ${res.updated_count === 1 ? "track title" : "track titles"} (scanned ${res.total_scanned}).`
          : `All ${res.total_scanned} track titles are already clean.`;
      setLastCleanedTitlesText(message);
      showToast(message, "success");
      const updatedDups = await api.listLibraryDuplicates().catch(() => null);
      if (updatedDups) setDuplicatesInfo(updatedDups);
      if (res.updated_count > 0) {
        onLibraryMutated?.();
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to clean track titles.",
        "error"
      );
    } finally {
      setCleaningTitles(false);
    }
  };

  const handleConfirmDeduplicate = async () => {
    setDeduplicating(true);
    setLastDedupText(null);
    try {
      const res = await api.deduplicateLibrary();
      setDedupModalOpen(false);
      const updatedDups = await api.listLibraryDuplicates().catch(() => null);
      if (updatedDups) setDuplicatesInfo(updatedDups);
      const freedMb = (res.bytes_freed / (1024 * 1024)).toFixed(1);
      const message =
        res.tracks_removed > 0
          ? `Merged ${res.tracks_removed} duplicate ${res.tracks_removed === 1 ? "track" : "tracks"} (freed ${freedMb} MB).`
          : "No duplicates found.";
      setLastDedupText(message);
      showToast(message, "success");
      if (res.tracks_removed > 0) {
        onLibraryMutated?.();
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to merge duplicates.",
        "error"
      );
    } finally {
      setDeduplicating(false);
    }
  };

  const cardSurface = isLight
    ? "border-[var(--border-panel)] bg-[var(--bg-card)]"
    : "border-white/[0.08] bg-white/[0.03]";
  const dividerClass = isLight
    ? "divide-[var(--border-panel)]"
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

  const duplicateCount = duplicatesInfo?.duplicate_track_count ?? 0;

  const displayedLibraryPath =
    desktopInfo?.dataDir || health?.storage_path || "";

  const appVersionLabel = desktopInfo?.version
    ? `StudioFlow v${desktopInfo.version}`
    : "StudioFlow v1.0.11";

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
            Appearance, audio engine, updates, shortcuts, and local storage.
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
      <section className="space-y-4">
        <div className="space-y-3">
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
                      ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : `${cardSurface} text-[var(--text-primary)] hover:bg-[var(--bg-hover)]`
                  }`}
                >
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                      selected
                        ? "adaptive-accent"
                        : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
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
        </div>

        {/* Surface Texture Selector */}
        <div className="space-y-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium text-[var(--text-secondary)]">
              Surface Texture
            </h3>
            <span className="text-[11px] text-[var(--text-subdued)]">
              Applied subtly to main studio panels
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {SURFACE_TEXTURE_OPTIONS.map((opt) => {
              const selected = surfaceTexture === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-texture-option={opt.id}
                  onClick={() => setSurfaceTexture(opt.id)}
                  aria-pressed={selected}
                  className={`group flex flex-col rounded-2xl border p-2.5 text-left transition-all ${
                    selected
                      ? "border-[var(--accent-color)] bg-[var(--accent-soft)] text-[var(--text-primary)] ring-1 ring-[var(--accent-ring)]"
                      : `${cardSurface} text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]`
                  }`}
                >
                  <div
                    className={`texture-swatch ${opt.swatchClass} relative mb-2.5 flex h-14 w-full flex-col justify-between rounded-xl border p-2 ${
                      selected
                        ? "border-[var(--accent-border)]"
                        : "border-[var(--border-subtle)]"
                    }`}
                  >
                    <div className="relative z-10 flex items-center justify-between">
                      <span
                        className={`h-1.5 w-8 rounded-full ${
                          isLight ? "bg-[#1C1B18]/25" : "bg-white/25"
                        }`}
                      />
                      {selected && (
                        <span className="adaptive-accent flex h-4 w-4 items-center justify-center rounded-full shadow-xs">
                          <Check className="h-2.5 w-2.5 stroke-[3]" />
                        </span>
                      )}
                    </div>
                    <div className="relative z-10 flex items-end gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-sm opacity-80"
                        style={{ backgroundColor: "var(--accent-color)" }}
                      />
                      <span
                        className={`h-1.5 flex-1 rounded-full ${
                          isLight ? "bg-[#1C1B18]/15" : "bg-white/15"
                        }`}
                      />
                    </div>
                  </div>
                  <p className="px-0.5 text-xs font-semibold leading-tight text-[var(--text-primary)]">
                    {opt.label}
                  </p>
                  <p className="mt-0.5 truncate px-0.5 text-[11px] text-[var(--text-secondary)]">
                    {opt.subtitle}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Section: Mobile Sync */}
      {onOpenConnectPhone && (
        <section className="space-y-3">
          <h2 className="text-xs font-medium text-[var(--text-secondary)]">
            Mobile Sync
          </h2>
          <div className={`rounded-2xl border px-5 py-4 ${cardSurface}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="adaptive-accent-soft mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-border)]">
                  <Smartphone className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-[var(--text-primary)]">
                    StudioFlow Mobile Companion (Android)
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Pair via QR code over Same Wi-Fi or Remote Tunnel to sync original lossless/HQ audio, syllable lyrics, and chords for permanent offline listening.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenConnectPhone}
                className="adaptive-accent inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-4 py-2 text-xs font-bold shadow-xs transition-transform hover:scale-[1.02]"
              >
                <Smartphone className="h-3.5 w-3.5" />
                <span>Connect Phone</span>
              </button>
            </div>
          </div>
        </section>
      )}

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

      {/* Section 3: Storage & Library Hygiene */}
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

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Track Titles
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Strip video noise tags, move feat. credits to Artist, and remove redundant prefixes
                </p>
                {lastCleanedTitlesText && (
                  <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                    <span>{lastCleanedTitlesText}</span>
                  </p>
                )}
              </div>
              <ToolbarButton
                isLight={isLight}
                onClick={() => void handleCleanTrackTitles()}
                disabled={cleaningTitles}
              >
                {cleaningTitles ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>Clean Track Titles</span>
              </ToolbarButton>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Remove Duplicates
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  {duplicateCount === 0
                    ? "No duplicates found"
                    : `${duplicateCount} duplicate ${duplicateCount === 1 ? "track" : "tracks"} found across ${duplicatesInfo?.groups.length ?? 0} ${(duplicatesInfo?.groups.length ?? 0) === 1 ? "group" : "groups"}`}
                </p>
                {lastDedupText && (
                  <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                    <span>{lastDedupText}</span>
                  </p>
                )}
              </div>
              <ToolbarButton
                isLight={isLight}
                onClick={() => setDedupModalOpen(true)}
                disabled={duplicateCount === 0 || deduplicating}
              >
                {deduplicating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CopyMinus className="h-3.5 w-3.5" />
                )}
                <span>Clean Up</span>
              </ToolbarButton>
            </div>
          </div>

          <p className="px-1 text-xs leading-relaxed text-[var(--text-subdued)]">
            Original tracks, playlists, lyrics, chord analyses, and sheet music
            are never affected unless you explicitly confirm merging duplicates.
          </p>
        </section>
      )}

      {/* Section 4: Customizable Keyboard Shortcuts */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-medium text-[var(--text-secondary)]">
              Keyboard Shortcuts
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-subdued)]">
              Click any shortcut to rebind. Press Esc to cancel recording.
            </p>
          </div>
          <ToolbarButton
            isLight={isLight}
            onClick={() => {
              setRecordingAction(null);
              resetShortcuts();
              showToast("Keyboard shortcuts reset to defaults.", "info");
            }}
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset Defaults</span>
          </ToolbarButton>
        </div>

        <div
          className={`divide-y rounded-2xl border ${cardSurface} ${dividerClass}`}
        >
          {SHORTCUT_META.map((item) => {
            const isRecording = recordingAction === item.action;
            const combo = shortcuts[item.action] ?? "";
            const label = formatShortcutLabel(combo);
            return (
              <div
                key={item.action}
                className="flex items-center justify-between gap-4 px-5 py-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium text-[var(--text-primary)]">
                    {item.label}
                  </p>
                  <p className="text-xs text-[var(--text-subdued)]">
                    {item.description}
                  </p>
                </div>
                <button
                  type="button"
                  data-shortcut-action={item.action}
                  onClick={() =>
                    setRecordingAction((prev) =>
                      prev === item.action ? null : item.action
                    )
                  }
                  className={`shrink-0 rounded-lg border px-3 py-1 text-xs font-semibold transition-all ${
                    isRecording
                      ? "border-[var(--accent-color)] bg-[var(--accent-soft)] text-[var(--accent-text)] ring-2 ring-[var(--accent-ring)]"
                      : "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-border)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {isRecording ? "Press a key..." : label}
                </button>
              </div>
            );
          })}

          <div className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
            <div className="min-w-0">
              <p className="font-medium text-[var(--text-primary)]">
                Exit Fullscreen / Cancel
              </p>
              <p className="text-xs text-[var(--text-subdued)]">
                Always active for exiting fullscreen or closing dialogs
              </p>
            </div>
            <kbd className="shrink-0 rounded-lg border border-[var(--border-panel)] bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">
              Esc
            </kbd>
          </div>
        </div>
      </section>

      {/* Safe Confirmation Modal for Duplicate Track Merger */}
      {dedupModalOpen && duplicatesInfo && duplicatesInfo.groups.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm duplicate merge"
          onClick={() => {
            if (!deduplicating) setDedupModalOpen(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-card)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-panel)] px-5 py-4">
              <div>
                <h3 className="text-base font-bold text-[var(--text-primary)]">
                  Merge {duplicateCount} Duplicate{" "}
                  {duplicateCount === 1 ? "Track" : "Tracks"}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Playlist memberships, likes, and lyrics will be preserved on each kept track.
                </p>
              </div>
              <button
                type="button"
                disabled={deduplicating}
                onClick={() => setDedupModalOpen(false)}
                aria-label="Close duplicate confirmation"
                className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-scroll max-h-72 divide-y divide-[var(--border-panel)] overflow-y-auto px-5 py-2">
              {duplicatesInfo.groups.map((group) => (
                <div key={group.keep.id} className="space-y-1.5 py-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-[var(--text-primary)]">
                      Keep: {group.keep.title}
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-text)]">
                      {group.keep.artist}
                    </span>
                  </div>
                  {group.duplicates.map((dup) => (
                    <p
                      key={dup.id}
                      className="truncate pl-2 text-[var(--text-secondary)]"
                    >
                      Remove duplicate: {dup.title} ({dup.artist})
                    </p>
                  ))}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-panel)] bg-[var(--bg-panel)] px-5 py-3.5">
              <ToolbarButton
                isLight={isLight}
                disabled={deduplicating}
                onClick={() => setDedupModalOpen(false)}
              >
                Cancel
              </ToolbarButton>
              <button
                type="button"
                disabled={deduplicating}
                onClick={() => void handleConfirmDeduplicate()}
                className="adaptive-accent inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-bold disabled:opacity-50"
              >
                {deduplicating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Merge &amp; Clean Up</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
