"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { App as CapacitorApp } from "@capacitor/app";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  CloudDownload,
  Disc3,
  Heart,
  Library,
  ListMusic,
  ListPlus,
  ListStart,
  MoreVertical,
  Pause,
  Play,
  Search,
  Settings,
  Shuffle,
  Tag,
  X,
} from "lucide-react";
import { useTheme } from "@/context/ThemeContext";
import type {
  DeltaSyncPreview,
  MobileLibraryState,
  MobilePlaylist,
  MobileTrack,
  PairingConfig,
  SyncProgressState,
} from "@/lib/mobile/types";
import type { RepeatMode } from "@/types/studioflow";
import { splitArtistNames } from "@/lib/artistParser";
import {
  ArtworkPalette,
  DEFAULT_ARTWORK_PALETTE,
  extractArtworkPalette,
} from "@/lib/color";
import {
  deleteLocalTrackAssets,
  isNativeMobile,
  loadMobileLibrary,
  loadPairingConfig,
  resolveMobileCoverUrl,
  resolveNativeCoverFilePath,
  resolvePlayableAudioUrl,
  saveMobileLibrary,
  savePairingConfig,
} from "@/lib/mobile/storage";
import {
  executeDeltaSync,
  fetchDeltaSyncPreview,
  fetchDesktopSyncInfo,
  parsePairingInput,
} from "@/lib/mobile/syncClient";
import {
  bindMobileMediaControls,
  blendSurfaceWithAccent,
  stopMobileMediaService,
  syncMobileMediaMetadata,
  syncMobileSystemBars,
} from "@/lib/mobile/mediaBridge";
import {
  MOBILE_NATIVE_HEADROOM_GAIN,
  MobileAudioEngine,
} from "@/lib/mobile/audioEngine";
import {
  applyEqPreset,
  DEFAULT_MOBILE_EQ_STATE,
  isEqFlat,
  loadMobileEqState,
  saveMobileEqState,
  updateEqBandGain,
  type MobileEqPresetId,
  type MobileEqState,
} from "@/lib/mobile/eqPresets";
import {
  applyMobileUpdate,
  checkForMobileUpdate,
  confirmMobileOtaBoot,
  subscribeMobileUpdateProgress,
  type MobileUpdateCheckResult,
  type MobileUpdateProgressEvent,
} from "@/lib/mobile/updateChecker";
import {
  MobileActionSheet,
  type MobileActionSheetData,
} from "@/components/mobile/MobileActionSheet";
import { MobileCollectionHeader } from "@/components/mobile/MobileCollectionHeader";
import { MobileCoverArt } from "@/components/mobile/MobileCoverArt";
import { MobileEqualizerSheet } from "@/components/mobile/MobileEqualizerSheet";
import { MobileNowPlayingSheet } from "@/components/mobile/MobileNowPlayingSheet";
import { MobileSyncTab } from "@/components/mobile/MobileSyncTab";
import {
  MOBILE_APP_VERSION,
  MobileSettingsView,
} from "@/components/mobile/MobileSettingsView";

type MobileNavTab = "library" | "playlists" | "sync";
type LibraryFilterChip = "all" | "liked" | "artists" | "genres";

const INITIAL_SYNC_PROGRESS: SyncProgressState = {
  running: false,
  phase: "idle",
  completedCount: 0,
  totalCount: 0,
  currentTrackTitle: "",
  downloadedBytes: 0,
  totalBytes: 0,
  message: "",
};

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

function PlaylistMosaicThumb({
  covers,
  sizeClass = "aspect-square w-full",
}: {
  covers: string[];
  sizeClass?: string;
}) {
  const unique = Array.from(new Set(covers)).slice(0, 4);
  if (unique.length >= 4) {
    return (
      <div
        className={`${sizeClass} grid grid-cols-2 grid-rows-2 overflow-hidden rounded-xl bg-[var(--bg-elevated)]`}
      >
        {unique.map((src, i) => (
          <MobileCoverArt
            key={`${src}-${i}`}
            src={src}
            alt=""
            className="h-full w-full rounded-none"
            iconClassName="h-4 w-4"
          />
        ))}
      </div>
    );
  }
  if (unique.length > 0) {
    return (
      <MobileCoverArt
        src={unique[0]}
        alt=""
        className={`${sizeClass} rounded-xl`}
        iconClassName="h-9 w-9"
      />
    );
  }
  return (
    <div
      className={`${sizeClass} flex items-center justify-center rounded-xl bg-[var(--bg-elevated)]`}
    >
      <ListMusic className="h-9 w-9 text-[var(--text-subdued)]" />
    </div>
  );
}

export function MobileApp() {
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === "light";

  const [activeTab, setActiveTab] = useState<MobileNavTab>("library");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterChip, setFilterChip] = useState<LibraryFilterChip>("all");
  const [selectedArtist, setSelectedArtist] = useState<string | null>(null);
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(
    null
  );
  const [scannerOpen, setScannerOpen] = useState(false);
  const [actionSheet, setActionSheet] = useState<MobileActionSheetData | null>(
    null
  );

  const [pairing, setPairing] = useState<PairingConfig | null>(null);
  const [library, setLibrary] = useState<MobileLibraryState>({
    version: 1,
    last_synced_at: null,
    server_name: null,
    tracks: [],
    playlists: [],
  });
  const [coverUrls, setCoverUrls] = useState<Record<string, string>>({});

  // Sync state
  const [deltaPreview, setDeltaPreview] = useState<DeltaSyncPreview | null>(
    null
  );
  const [checkingDelta, setCheckingDelta] = useState(false);
  const [syncProgress, setSyncProgress] = useState<SyncProgressState>(
    INITIAL_SYNC_PROGRESS
  );
  const [lastSyncSummary, setLastSyncSummary] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [desktopReachable, setDesktopReachable] = useState<boolean>(false);
  const syncAbortRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Mobile In-App Hybrid Update state (OTA Web Restart + In-App APK Installer)
  const [updateResult, setUpdateResult] =
    useState<MobileUpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] =
    useState<MobileUpdateProgressEvent | null>(null);
  const [updateStatusMessage, setUpdateStatusMessage] = useState<string | null>(
    null
  );

  // Audio playback, Buzz-Free Signalsmith Transpose & 5-Band Equalizer state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioElementKey, setAudioElementKey] = useState(0);
  const audioEngineRef = useRef<MobileAudioEngine | null>(null);
  const [queue, setQueue] = useState<MobileTrack[]>([]);
  const [queueIndex, setQueueIndex] = useState<number>(-1);
  const [playingContextLabel, setPlayingContextLabel] =
    useState<string>("Library");
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  const [transposeSemitones, setTransposeSemitones] = useState(0);
  const [eqState, setEqState] = useState<MobileEqState>(DEFAULT_MOBILE_EQ_STATE);
  const [eqOpen, setEqOpen] = useState(false);
  const [audioBypassed, setAudioBypassed] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Cover-adaptive palette for top ambient glow, active accents & Android StatusBar
  const [activePalette, setActivePalette] = useState<ArtworkPalette>(
    DEFAULT_ARTWORK_PALETTE
  );

  // Axis-locked Mini-Player gestures (vertical swipe-up expand vs horizontal swipe skip)
  const miniTouchStartRef = useRef<{
    x: number;
    y: number;
    t: number;
    axis: "x" | "y" | null;
  } | null>(null);
  const [miniDragUpY, setMiniDragUpY] = useState(0);
  const [miniDragX, setMiniDragX] = useState(0);

  const currentTrack =
    queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null;
  const currentCoverUrl = currentTrack
    ? coverUrls[currentTrack.id] ?? null
    : null;

  const notify = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 3200);
  }, []);

  // Confirm OTA boot cleanly on mount & subscribe to native update progress events
  useEffect(() => {
    void confirmMobileOtaBoot();
    return subscribeMobileUpdateProgress((ev) => {
      setUpdateProgress(ev);
    });
  }, []);

  // Initialize unified MobileAudioEngine (AudioContext is NOT created while 0 st & EQ Flat!)
  useEffect(() => {
    const engine = new MobileAudioEngine();
    audioEngineRef.current = engine;
    if (audioRef.current) {
      engine.attachAudioElement(audioRef.current);
    }
    return () => {
      engine.dispose();
      audioEngineRef.current = null;
    };
  }, []);

  // Re-attach `<audio>` whenever audioElementKey increments (returning to pure native bypass)
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = MOBILE_NATIVE_HEADROOM_GAIN;
      audioEngineRef.current?.attachAudioElement(audioRef.current);
    }
  }, [audioElementKey]);

  // Load persisted Equalizer settings on boot
  useEffect(() => {
    let active = true;
    void loadMobileEqState().then((loaded) => {
      if (!active) return;
      setEqState(loaded);
      if (audioEngineRef.current) {
        void audioEngineRef.current.setEqState(loaded).then((st) => {
          if (active) setAudioBypassed(st.bypassed);
        });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Reset transpose cleanly to 0 st whenever switching tracks
  const currentTrackId = currentTrack?.id ?? null;
  useEffect(() => {
    setTransposeSemitones(0);
    const engine = audioEngineRef.current;
    if (engine) {
      void engine.setSemitones(0).then((st) => {
        setAudioBypassed(st.bypassed);
      });
    } else {
      setAudioBypassed(isEqFlat(eqState));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrackId]);

  const handleChangeTranspose = useCallback(async (nextSemitones: number) => {
    const clamped = Math.max(-12, Math.min(12, Math.round(nextSemitones)));
    setTransposeSemitones(clamped);
    const engine = audioEngineRef.current;
    if (!engine) return;
    if (audioRef.current) {
      engine.attachAudioElement(audioRef.current);
    }
    const st = await engine.setSemitones(clamped);
    setAudioBypassed(st.bypassed);
  }, []);

  const handleSelectEqPreset = useCallback((presetId: MobileEqPresetId) => {
    setEqState((prev) => {
      const next = applyEqPreset(prev, presetId);
      void saveMobileEqState(next);
      const engine = audioEngineRef.current;
      if (engine) {
        if (audioRef.current) engine.attachAudioElement(audioRef.current);
        void engine.setEqState(next).then((st) => setAudioBypassed(st.bypassed));
      }
      return next;
    });
  }, []);

  const handleChangeEqBand = useCallback((bandIndex: number, gainDb: number) => {
    setEqState((prev) => {
      const next = updateEqBandGain(prev, bandIndex, gainDb);
      void saveMobileEqState(next);
      const engine = audioEngineRef.current;
      if (engine) {
        if (audioRef.current) engine.attachAudioElement(audioRef.current);
        void engine.setEqState(next).then((st) => setAudioBypassed(st.bypassed));
      }
      return next;
    });
  }, []);

  const handleResetEq = useCallback(() => {
    handleSelectEqPreset("flat");
  }, [handleSelectEqPreset]);

  // Extract WCAG-clamped cover-adaptive palette whenever playing track cover changes
  useEffect(() => {
    let active = true;
    if (!currentTrack || !currentCoverUrl) {
      setActivePalette(DEFAULT_ARTWORK_PALETTE);
      return;
    }
    void extractArtworkPalette(currentCoverUrl).then((palette) => {
      if (active && palette) {
        setActivePalette(palette);
      }
    });
    return () => {
      active = false;
    };
  }, [currentTrack, currentCoverUrl]);

  const activeAccent = isLight
    ? activePalette.accentLight
    : activePalette.accentDark;

  const showTopAmbientGlow = Boolean(
    currentTrack &&
      !activePalette.isDefault &&
      !settingsOpen &&
      activeTab !== "sync"
  );

  // Sync Android StatusBar (cover-adaptive top wash) & NavigationBar (opaque bottom bar) independently
  useEffect(() => {
    const baseHex = isLight ? "#EFECE6" : "#121212";
    const navHex = sheetOpen ? (isLight ? "#E6E2DA" : "#121212") : baseHex;
    let topBlendAlpha = 0;

    if (currentTrack && !activePalette.isDefault) {
      if (sheetOpen) {
        topBlendAlpha = isLight ? 0.24 : 0.44;
      } else if (!settingsOpen && activeTab !== "sync") {
        topBlendAlpha = isLight ? 0.20 : 0.36;
      }
    }

    const { hex: statusHex, isLightSurface: isLightStatus } =
      blendSurfaceWithAccent(
        baseHex,
        topBlendAlpha > 0 ? activeAccent.rgb : null,
        topBlendAlpha
      );
    syncMobileSystemBars({
      statusBarColor: statusHex,
      isLightStatus,
      navBarColor: navHex,
      isLightNav: isLight,
    });
  }, [
    isLight,
    currentTrack,
    activePalette.isDefault,
    activeAccent.rgb,
    sheetOpen,
    settingsOpen,
    activeTab,
  ]);

  // Silent non-blocking update check once on launch (for subtle badge dot on Settings gear)
  const handleCheckForUpdate = useCallback(async () => {
    setCheckingUpdate(true);
    setUpdateStatusMessage(null);
    try {
      const res = await checkForMobileUpdate(MOBILE_APP_VERSION);
      setUpdateResult(res);
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  const handleApplyUpdate = useCallback(async () => {
    if (!updateResult || updateResult.status !== "available" || applyingUpdate) {
      return;
    }
    setApplyingUpdate(true);
    setUpdateStatusMessage(null);
    setUpdateProgress({
      stage: "downloading",
      progress: 0,
      message:
        updateResult.updateKind === "ota"
          ? "Starting quick update..."
          : "Starting APK download...",
    });
    try {
      const res = await applyMobileUpdate(updateResult);
      setUpdateStatusMessage(res.message);
      notify(res.message);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not apply update right now.";
      setUpdateStatusMessage(msg);
      notify(msg);
    } finally {
      setApplyingUpdate(false);
      setUpdateProgress(null);
    }
  }, [updateResult, applyingUpdate, notify]);

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    let active = true;
    const tid = window.setTimeout(() => {
      void checkForMobileUpdate(MOBILE_APP_VERSION).then((res) => {
        if (active && res.status !== "error") {
          setUpdateResult(res);
        }
      });
    }, 2500);
    return () => {
      active = false;
      window.clearTimeout(tid);
    };
  }, []);

  // Focus search input when expanded
  useEffect(() => {
    if (searchOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  }, [searchOpen]);

  // Initial offline library & pairing load
  useEffect(() => {
    let active = true;
    void (async () => {
      const [loadedPair, loadedLib] = await Promise.all([
        loadPairingConfig(),
        loadMobileLibrary(),
      ]);
      if (!active) return;
      if (loadedPair) setPairing(loadedPair);
      setLibrary(loadedLib);
    })();
    return () => {
      active = false;
    };
  }, []);

  // Resolve cached/local cover thumbnail URLs
  useEffect(() => {
    let active = true;
    void (async () => {
      const next: Record<string, string> = {};
      for (const t of library.tracks) {
        if (!t.has_cover) continue;
        const url = await resolveMobileCoverUrl(t, pairing);
        if (url) next[t.id] = url;
      }
      if (active) setCoverUrls(next);
    })();
    return () => {
      active = false;
    };
  }, [library.tracks, pairing]);

  const handleCheckDeltaFor = useCallback(
    async (cfg: PairingConfig, lib: MobileLibraryState) => {
      setCheckingDelta(true);
      setSyncError(null);
      try {
        const preview = await fetchDeltaSyncPreview(cfg, lib);
        setDeltaPreview(preview);
        setDesktopReachable(true);
        return preview;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Could not reach StudioFlow Desktop.";
        setSyncError(msg);
        setDeltaPreview(null);
        setDesktopReachable(false);
        return null;
      } finally {
        setCheckingDelta(false);
      }
    },
    []
  );

  const handlePair = useCallback(
    async (cfg: PairingConfig) => {
      const info = await fetchDesktopSyncInfo(cfg);
      const saved: PairingConfig = {
        ...cfg,
        serverName: info.server_name,
        pairedAt: new Date().toISOString(),
      };
      await savePairingConfig(saved);
      setPairing(saved);
      setDesktopReachable(true);
      setSettingsOpen(false);
      setActiveTab("sync");
      notify(`Paired with ${info.server_name}`);
      await handleCheckDeltaFor(saved, library);
    },
    [handleCheckDeltaFor, library, notify]
  );

  // Listen for `studioflow://pair?host=...&token=...` deep-links
  useEffect(() => {
    if (typeof window !== "undefined" && window.location.search) {
      const parsed = parsePairingInput(window.location.href);
      if (parsed) {
        void handlePair(parsed).catch((err) => {
          setSyncError(err instanceof Error ? err.message : "Pairing failed.");
        });
      }
    }

    if (!isNativeMobile()) return;
    let sub: { remove: () => Promise<void> } | null = null;
    void CapacitorApp.addListener("appUrlOpen", ({ url }) => {
      const parsed = parsePairingInput(url);
      if (parsed) {
        void handlePair(parsed).catch((err) => {
          setSyncError(err instanceof Error ? err.message : "Pairing failed.");
        });
      }
    }).then((h) => {
      sub = h;
    });

    return () => {
      void sub?.remove().catch(() => {});
    };
  }, [handlePair]);

  // Auto-check itemized changes when opening Sync tab while paired
  useEffect(() => {
    if (
      activeTab === "sync" &&
      !settingsOpen &&
      pairing &&
      !deltaPreview &&
      !checkingDelta &&
      !syncProgress.running &&
      !lastSyncSummary
    ) {
      void handleCheckDeltaFor(pairing, library);
    }
  }, [
    activeTab,
    settingsOpen,
    pairing,
    deltaPreview,
    checkingDelta,
    syncProgress.running,
    lastSyncSummary,
    handleCheckDeltaFor,
    library,
  ]);

  const handleUnpair = useCallback(async () => {
    await savePairingConfig(null);
    setPairing(null);
    setDeltaPreview(null);
    setLastSyncSummary(null);
    setSyncError(null);
    setDesktopReachable(false);
    notify("Unpaired from PC.");
  }, [notify]);

  const handleStartSync = useCallback(async () => {
    if (!pairing || syncProgress.running) return;
    setSyncError(null);
    let preview = deltaPreview;
    if (!preview) {
      preview = await handleCheckDeltaFor(pairing, library);
      if (!preview) return;
    }

    const controller = new AbortController();
    syncAbortRef.current = controller;
    try {
      const { library: updated, summary } = await executeDeltaSync(
        pairing,
        library,
        preview,
        (prog) => setSyncProgress(prog),
        controller.signal
      );
      setLibrary(updated);
      setDeltaPreview(null);
      setLastSyncSummary(summary);
      setDesktopReachable(true);
      notify(summary);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") {
        setSyncProgress(INITIAL_SYNC_PROGRESS);
        notify("Sync paused. Already downloaded songs are saved.");
        const reloaded = await loadMobileLibrary();
        setLibrary(reloaded);
      } else {
        const msg = err instanceof Error ? err.message : "Sync failed.";
        setSyncError(msg);
        setSyncProgress(INITIAL_SYNC_PROGRESS);
      }
    } finally {
      syncAbortRef.current = null;
    }
  }, [
    pairing,
    syncProgress.running,
    deltaPreview,
    handleCheckDeltaFor,
    library,
    notify,
  ]);

  const handleCancelSync = useCallback(() => {
    syncAbortRef.current?.abort();
  }, []);

  const clearPlaybackCompletely = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    setQueue([]);
    setQueueIndex(-1);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setSheetOpen(false);
    setQueueOpen(false);
    stopMobileMediaService();
  }, []);

  const handleToggleLike = useCallback(
    (trackId: string) => {
      const nextLib: MobileLibraryState = {
        ...library,
        tracks: library.tracks.map((t) =>
          t.id === trackId ? { ...t, is_liked: !t.is_liked } : t
        ),
      };
      setLibrary(nextLib);
      setQueue((prev) =>
        prev.map((t) =>
          t.id === trackId ? { ...t, is_liked: !t.is_liked } : t
        )
      );
      void saveMobileLibrary(nextLib);
    },
    [library]
  );

  // ---------------------------------------------------------------------------
  // Centralized Native Android System Back Stack (`@capacitor/app` `backButton`)
  // Priority: QR Scanner -> Equalizer -> Queue Sheet -> Now Playing -> Search -> Sub-screens -> Library -> Minimize
  // ---------------------------------------------------------------------------
  const navStateRef = useRef({
    actionSheetOpen: Boolean(actionSheet),
    scannerOpen,
    eqOpen,
    queueOpen,
    sheetOpen,
    searchOpen,
    settingsOpen,
    selectedPlaylistId,
    selectedArtist,
    selectedGenre,
    activeTab,
  });
  navStateRef.current = {
    actionSheetOpen: Boolean(actionSheet),
    scannerOpen,
    eqOpen,
    queueOpen,
    sheetOpen,
    searchOpen,
    settingsOpen,
    selectedPlaylistId,
    selectedArtist,
    selectedGenre,
    activeTab,
  };

  const handleSystemBack = useCallback((): string => {
    const s = navStateRef.current;
    if (s.actionSheetOpen) {
      setActionSheet(null);
      return "closed-action-sheet";
    }
    if (s.scannerOpen) {
      setScannerOpen(false);
      return "closed-scanner";
    }
    if (s.eqOpen) {
      setEqOpen(false);
      return "closed-equalizer";
    }
    if (s.queueOpen) {
      setQueueOpen(false);
      return "closed-queue";
    }
    if (s.sheetOpen) {
      setSheetOpen(false);
      return "collapsed-now-playing";
    }
    if (s.searchOpen) {
      setSearchOpen(false);
      setSearchQuery("");
      return "closed-search";
    }
    if (s.settingsOpen) {
      setSettingsOpen(false);
      return "popped-settings";
    }
    if (s.selectedPlaylistId) {
      setSelectedPlaylistId(null);
      return "popped-playlist";
    }
    if (s.selectedArtist) {
      setSelectedArtist(null);
      return "popped-artist";
    }
    if (s.selectedGenre) {
      setSelectedGenre(null);
      return "popped-genre";
    }
    if (s.activeTab !== "library") {
      setActiveTab("library");
      return "returned-library";
    }
    if (isNativeMobile()) {
      void CapacitorApp.minimizeApp().catch(() => {});
    }
    return "minimized-app";
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      (
        window as unknown as { __studioflowMobileHandleBack?: () => string }
      ).__studioflowMobileHandleBack = handleSystemBack;
    }

    if (!isNativeMobile()) return;
    let sub: { remove: () => Promise<void> } | null = null;
    void CapacitorApp.addListener("backButton", () => {
      handleSystemBack();
    }).then((h) => {
      sub = h;
    });

    return () => {
      void sub?.remove().catch(() => {});
    };
  }, [handleSystemBack]);

  // ---------------------------------------------------------------------------
  // Offline Audio Playback Engine
  // ---------------------------------------------------------------------------
  const loadAndPlayTrack = useCallback(
    async (track: MobileTrack) => {
      const src = await resolvePlayableAudioUrl(track, pairing);
      if (!src) {
        notify("Track not downloaded yet. Sync from your PC to listen offline.");
        return;
      }

      // If AudioContext was initialized earlier for Transpose/EQ but BOTH are now off,
      // release AudioContext cleanly on track switch so this track plays on 100% pure native `<audio>`!
      const engine = audioEngineRef.current;
      if (engine && engine.shouldResetElementForPureNativeBypass()) {
        engine.dispose();
        setAudioElementKey((k) => k + 1);
        await new Promise<void>((r) => window.requestAnimationFrame(() => r()));
      }

      const audio = audioRef.current;
      if (!audio) return;
      if (!audioEngineRef.current?.getState().initialized) {
        audio.volume = MOBILE_NATIVE_HEADROOM_GAIN;
      }
      audio.src = src;
      audio.currentTime = 0;
      setCurrentTime(0);
      setDuration(track.duration_sec || 0);
      try {
        await audioEngineRef.current?.resumeIfNeeded();
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    },
    [pairing, notify]
  );

  const playFromList = useCallback(
    (list: MobileTrack[], index: number, contextName = "Library") => {
      if (index < 0 || index >= list.length) return;
      setQueue(list);
      setQueueIndex(index);
      setPlayingContextLabel(contextName);
      void loadAndPlayTrack(list[index]);
    },
    [loadAndPlayTrack]
  );

  const playNextTracks = useCallback(
    (tracksToInsert: MobileTrack[], collectionLabel?: string) => {
      const clean = tracksToInsert.filter(Boolean);
      if (clean.length === 0) {
        notify("No songs available to queue.");
        return;
      }
      if (!currentTrack || queueIndex < 0 || queue.length === 0) {
        setQueue(clean);
        setQueueIndex(0);
        setPlayingContextLabel(collectionLabel || "Queue");
        void loadAndPlayTrack(clean[0]);
        notify(
          clean.length === 1
            ? `Playing "${clean[0].title}"`
            : `Playing ${clean.length} songs${collectionLabel ? ` from ${collectionLabel}` : ""}`
        );
        return;
      }
      setQueue((prev) => {
        const split = Math.min(prev.length, Math.max(0, queueIndex + 1));
        return [...prev.slice(0, split), ...clean, ...prev.slice(split)];
      });
      notify(
        clean.length === 1
          ? `Playing next: "${clean[0].title}"`
          : `Playing next: ${clean.length} songs${collectionLabel ? ` from ${collectionLabel}` : ""}`
      );
    },
    [currentTrack, queueIndex, queue.length, loadAndPlayTrack, notify]
  );

  const addToQueueTracks = useCallback(
    (tracksToAppend: MobileTrack[], collectionLabel?: string) => {
      const clean = tracksToAppend.filter(Boolean);
      if (clean.length === 0) {
        notify("No songs available to queue.");
        return;
      }
      if (!currentTrack || queueIndex < 0 || queue.length === 0) {
        setQueue(clean);
        setQueueIndex(0);
        setPlayingContextLabel(collectionLabel || "Queue");
        void loadAndPlayTrack(clean[0]);
        notify(
          clean.length === 1
            ? `Playing "${clean[0].title}"`
            : `Playing ${clean.length} songs${collectionLabel ? ` from ${collectionLabel}` : ""}`
        );
        return;
      }
      setQueue((prev) => [...prev, ...clean]);
      notify(
        clean.length === 1
          ? `Added "${clean[0].title}" to queue`
          : `Added ${clean.length} songs${collectionLabel ? ` from ${collectionLabel}` : ""} to queue`
      );
    },
    [currentTrack, queueIndex, queue.length, loadAndPlayTrack, notify]
  );

  const handleSelectQueueIndex = useCallback(
    (index: number) => {
      if (index < 0 || index >= queue.length) return;
      setQueueIndex(index);
      void loadAndPlayTrack(queue[index]);
    },
    [queue, loadAndPlayTrack]
  );

  const handleReorderUpcoming = useCallback(
    (fromUpcomingIdx: number, toUpcomingIdx: number) => {
      setQueue((prev) => {
        const split = queueIndex + 1;
        if (split < 0 || split >= prev.length) return prev;
        const head = prev.slice(0, split);
        const upcoming = prev.slice(split);
        if (
          fromUpcomingIdx < 0 ||
          fromUpcomingIdx >= upcoming.length ||
          toUpcomingIdx < 0 ||
          toUpcomingIdx >= upcoming.length ||
          fromUpcomingIdx === toUpcomingIdx
        ) {
          return prev;
        }
        const [moved] = upcoming.splice(fromUpcomingIdx, 1);
        upcoming.splice(toUpcomingIdx, 0, moved);
        return [...head, ...upcoming];
      });
    },
    [queueIndex]
  );

  const handleRemoveUpcoming = useCallback(
    (removeQueueIdx: number) => {
      if (removeQueueIdx <= queueIndex) return;
      setQueue((prev) => {
        if (removeQueueIdx < 0 || removeQueueIdx >= prev.length) return prev;
        const next = prev.slice();
        next.splice(removeQueueIdx, 1);
        return next;
      });
    },
    [queueIndex]
  );

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (audio.paused) {
      void audioEngineRef.current?.resumeIfNeeded();
      void audio.play().then(() => setIsPlaying(true)).catch(() => {});
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [currentTrack]);

  const handleNext = useCallback(() => {
    if (queue.length === 0) return;
    if (repeatMode === "one" && audioRef.current) {
      audioRef.current.currentTime = 0;
      void audioRef.current.play().catch(() => {});
      return;
    }
    let nextIdx: number;
    if (shuffle && queue.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * queue.length);
      } while (nextIdx === queueIndex);
    } else if (queueIndex + 1 < queue.length) {
      nextIdx = queueIndex + 1;
    } else if (repeatMode === "all") {
      nextIdx = 0;
    } else {
      setIsPlaying(false);
      return;
    }
    setQueueIndex(nextIdx);
    void loadAndPlayTrack(queue[nextIdx]);
  }, [queue, queueIndex, shuffle, repeatMode, loadAndPlayTrack]);

  const handlePrev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    if (queue.length === 0) return;
    const prevIdx = queueIndex > 0 ? queueIndex - 1 : queue.length - 1;
    setQueueIndex(prevIdx);
    void loadAndPlayTrack(queue[prevIdx]);
  }, [queue, queueIndex, loadAndPlayTrack]);

  const handleDeleteTrackAudio = useCallback(
    async (track: MobileTrack) => {
      const wasPlayingCurrent = currentTrack?.id === track.id;
      const oldQueue = queue;
      const oldIdx = queueIndex;
      const nextQueue = oldQueue.filter((t) => t.id !== track.id);

      await deleteLocalTrackAssets(track);

      const nextLib: MobileLibraryState = {
        ...library,
        tracks: library.tracks.filter((t) => t.id !== track.id),
      };
      await saveMobileLibrary(nextLib);
      setLibrary(nextLib);
      setCoverUrls((prev) => {
        if (!(track.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[track.id];
        return copy;
      });
      setDeltaPreview(null);

      if (wasPlayingCurrent) {
        if (nextQueue.length === 0) {
          clearPlaybackCompletely();
        } else {
          const nextIdx = Math.min(Math.max(0, oldIdx), nextQueue.length - 1);
          setQueue(nextQueue);
          setQueueIndex(nextIdx);
          void loadAndPlayTrack(nextQueue[nextIdx]);
        }
      } else if (nextQueue.length !== oldQueue.length) {
        const removedBefore = oldQueue
          .slice(0, Math.max(0, oldIdx))
          .filter((t) => t.id === track.id).length;
        setQueue(nextQueue);
        setQueueIndex(Math.max(0, oldIdx - removedBefore));
      }

      notify(`Removed "${track.title}" from phone storage.`);
    },
    [
      currentTrack,
      queue,
      queueIndex,
      library,
      clearPlaybackCompletely,
      loadAndPlayTrack,
      notify,
    ]
  );

  const handleClearAllAudio = useCallback(async () => {
    for (const t of library.tracks) {
      await deleteLocalTrackAssets(t);
    }
    clearPlaybackCompletely();
    const nextLib: MobileLibraryState = {
      ...library,
      tracks: [],
    };
    await saveMobileLibrary(nextLib);
    setLibrary(nextLib);
    setCoverUrls({});
    setDeltaPreview(null);
    notify("Removed all offline tracks from phone.");
  }, [library, clearPlaybackCompletely, notify]);

  const handleSeek = useCallback(
    (sec: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      const target = Math.max(0, sec);
      audio.currentTime = target;
      setCurrentTime(target);
      if (currentTrack) {
        void resolveNativeCoverFilePath(currentTrack).then((nativeCoverPath) => {
          syncMobileMediaMetadata({
            title: currentTrack.title,
            artist: currentTrack.artist,
            album: currentTrack.album,
            artworkUrl: coverUrls[currentTrack.id] ?? null,
            nativeCoverPath,
            durationSec: duration || currentTrack.duration_sec,
            positionSec: target,
            isPlaying,
            isLiked: Boolean(currentTrack.is_liked),
            shuffle,
          });
        });
      }
    },
    [currentTrack, coverUrls, duration, isPlaying, shuffle]
  );

  const getPreciseTime = useCallback(() => {
    const raw = audioRef.current?.currentTime ?? currentTime;
    const audio = audioRef.current;
    if (!audio || audio.paused) return raw;
    const dspLatency = audioEngineRef.current?.getOutputLatencySec() ?? 0;
    return dspLatency > 0 ? Math.max(0, raw - dspLatency) : raw;
  }, [currentTime]);

  // Wire Native Android MediaSessionCompat + Web MediaSession controls (including Like & Shuffle CustomActions)
  useEffect(() => {
    return bindMobileMediaControls({
      onPlay: () => {
        if (audioRef.current && audioRef.current.paused) {
          void audioEngineRef.current?.resumeIfNeeded();
          void audioRef.current
            .play()
            .then(() => setIsPlaying(true))
            .catch(() => {});
        }
      },
      onPause: () => {
        if (audioRef.current && !audioRef.current.paused) {
          audioRef.current.pause();
          setIsPlaying(false);
        }
      },
      onNext: handleNext,
      onPrev: handlePrev,
      onSeekTo: handleSeek,
      onToggleLike: () => {
        if (currentTrack) handleToggleLike(currentTrack.id);
      },
      onToggleShuffle: () => {
        setShuffle((v) => !v);
      },
    });
  }, [handleNext, handlePrev, handleSeek, currentTrack, handleToggleLike]);

  useEffect(() => {
    if (!currentTrack) {
      stopMobileMediaService();
      return;
    }
    let active = true;
    void resolveNativeCoverFilePath(currentTrack).then((nativeCoverPath) => {
      if (!active) return;
      syncMobileMediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album,
        artworkUrl: coverUrls[currentTrack.id] ?? null,
        nativeCoverPath,
        durationSec: duration || currentTrack.duration_sec,
        positionSec: audioRef.current?.currentTime ?? currentTime,
        isPlaying,
        isLiked: Boolean(currentTrack.is_liked),
        shuffle,
      });
    });
    return () => {
      active = false;
    };
    // Sync metadata, album art & lockscreen actions whenever track, cover, duration, play/pause, like, or shuffle changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack, currentTrack?.is_liked, coverUrls, duration, isPlaying, shuffle]);

  // ---------------------------------------------------------------------------
  // Library Filtering, Artists Grouping, Genres Grouping, Playlists
  // ---------------------------------------------------------------------------
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const searchFilteredTracks = useMemo(() => {
    if (!normalizedQuery) return library.tracks;
    return library.tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(normalizedQuery) ||
        t.artist.toLowerCase().includes(normalizedQuery) ||
        t.album.toLowerCase().includes(normalizedQuery) ||
        (t.genre || "").toLowerCase().includes(normalizedQuery)
    );
  }, [library.tracks, normalizedQuery]);

  const likedTracks = useMemo(
    () => searchFilteredTracks.filter((t) => t.is_liked),
    [searchFilteredTracks]
  );

  const artistGroups = useMemo(() => {
    const map = new Map<
      string,
      { name: string; tracks: MobileTrack[]; coverUrl: string | null }
    >();
    for (const track of searchFilteredTracks) {
      const names = splitArtistNames(track.artist);
      for (const name of names) {
        const key = name.toLowerCase();
        const existing = map.get(key);
        if (existing) {
          existing.tracks.push(track);
          if (!existing.coverUrl && coverUrls[track.id]) {
            existing.coverUrl = coverUrls[track.id];
          }
        } else {
          map.set(key, {
            name,
            tracks: [track],
            coverUrl: coverUrls[track.id] ?? null,
          });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  }, [searchFilteredTracks, coverUrls]);

  const genreGroups = useMemo(() => {
    const map = new Map<string, { name: string; tracks: MobileTrack[] }>();
    for (const track of searchFilteredTracks) {
      const raw = (track.genre || "").trim() || "Uncategorized";
      const key = raw.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.tracks.push(track);
      } else {
        map.set(key, { name: raw, tracks: [track] });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.name === "Uncategorized") return 1;
      if (b.name === "Uncategorized") return -1;
      return b.tracks.length - a.tracks.length || a.name.localeCompare(b.name);
    });
  }, [searchFilteredTracks]);

  const selectedArtistGroup = useMemo(() => {
    if (!selectedArtist) return null;
    const key = selectedArtist.toLowerCase();
    return artistGroups.find((g) => g.name.toLowerCase() === key) ?? null;
  }, [artistGroups, selectedArtist]);

  const selectedGenreGroup = useMemo(() => {
    if (!selectedGenre) return null;
    const key = selectedGenre.toLowerCase();
    return genreGroups.find((g) => g.name.toLowerCase() === key) ?? null;
  }, [genreGroups, selectedGenre]);

  const trackById = useMemo(
    () => new Map(library.tracks.map((t) => [t.id, t])),
    [library.tracks]
  );

  const selectedPlaylist: MobilePlaylist | null = useMemo(
    () => library.playlists.find((p) => p.id === selectedPlaylistId) ?? null,
    [library.playlists, selectedPlaylistId]
  );

  const selectedPlaylistTracks = useMemo(() => {
    if (!selectedPlaylist) return [];
    return selectedPlaylist.track_ids
      .map((id) => trackById.get(id))
      .filter((t): t is MobileTrack => Boolean(t));
  }, [selectedPlaylist, trackById]);

  const connectionStatus: "connected" | "offline" | "unpaired" = !pairing
    ? "unpaired"
    : desktopReachable || Boolean(deltaPreview)
      ? "connected"
      : "offline";

  const miniProgressPct =
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  const hasDetailBack =
    (activeTab === "library" && (selectedArtist || selectedGenre)) ||
    (activeTab === "playlists" && selectedPlaylist);

  const headerTitle =
    activeTab === "library"
      ? selectedArtist
        ? selectedArtist
        : selectedGenre
          ? selectedGenre
          : "Library"
      : activeTab === "playlists"
        ? selectedPlaylist
          ? selectedPlaylist.name
          : "Playlists"
        : "Sync";

  const handleHeaderBack = () => {
    if (activeTab === "library") {
      setSelectedArtist(null);
      setSelectedGenre(null);
    } else if (activeTab === "playlists") {
      setSelectedPlaylistId(null);
    }
  };

  // Axis-locked Mini-Player touch gesture handlers (Swipe-Up Expand + Swipe-Left/Right Skip)
  const handleMiniTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    if (!touch) return;
    miniTouchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      t: performance.now(),
      axis: null,
    };
  };

  const handleMiniTouchMove = (e: React.TouchEvent) => {
    const start = miniTouchStartRef.current;
    const touch = e.touches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;

    if (!start.axis && Math.hypot(dx, dy) > 8) {
      start.axis = Math.abs(dy) > Math.abs(dx) ? "y" : "x";
    }

    if (start.axis === "y" && dy < 0) {
      setMiniDragUpY(Math.max(-360, dy));
      setMiniDragX(0);
    } else if (start.axis === "x") {
      setMiniDragX(Math.max(-90, Math.min(90, dx * 0.6)));
      setMiniDragUpY(0);
    }
  };

  const handleMiniTouchEnd = (e: React.TouchEvent) => {
    const start = miniTouchStartRef.current;
    miniTouchStartRef.current = null;
    if (!start) return;

    const touch = e.changedTouches[0];
    const dx = touch ? touch.clientX - start.x : 0;
    const dy = touch ? touch.clientY - start.y : 0;
    const dt = Math.max(1, performance.now() - start.t);

    if (start.axis === "y") {
      const upDist = -dy;
      const upVel = upDist / dt;
      setMiniDragUpY(0);
      if (upDist > 55 || (upDist > 24 && upVel > 0.42)) {
        setSheetOpen(true);
      }
      return;
    }

    if (start.axis === "x") {
      setMiniDragX(0);
      if (Math.abs(dx) > 55) {
        if (dx < 0) handleNext();
        else handlePrev();
      }
      return;
    }

    setMiniDragUpY(0);
    setMiniDragX(0);
  };

  const openTrackActionSheet = useCallback(
    (track: MobileTrack) => {
      setActionSheet({
        title: track.title,
        subtitle: track.artist,
        coverUrl: coverUrls[track.id] ?? null,
        actions: [
          {
            id: "play-next",
            label: "Play Next",
            sublabel: "Insert right after the current song",
            icon: <ListStart className="h-4.5 w-4.5" />,
            accent: true,
            onSelect: () => playNextTracks([track]),
          },
          {
            id: "add-to-queue",
            label: "Add to Queue",
            sublabel: "Append to the end of Up Next",
            icon: <ListPlus className="h-4.5 w-4.5" />,
            onSelect: () => addToQueueTracks([track]),
          },
          {
            id: "toggle-like",
            label: track.is_liked ? "Remove from Liked Songs" : "Like Song",
            icon: (
              <Heart
                className={`h-4.5 w-4.5 ${
                  track.is_liked ? "fill-rose-500 text-rose-500" : ""
                }`}
              />
            ),
            onSelect: () => handleToggleLike(track.id),
          },
        ],
      });
    },
    [coverUrls, playNextTracks, addToQueueTracks, handleToggleLike]
  );

  const openCollectionActionSheet = useCallback(
    (opts: {
      title: string;
      categoryLabel: string;
      tracks: MobileTrack[];
      coverUrl?: string | null;
      fallbackText?: string;
      roundedAvatar?: boolean;
    }) => {
      const countLabel = `${opts.tracks.length} ${
        opts.tracks.length === 1 ? "song" : "songs"
      }`;
      setActionSheet({
        title: opts.title,
        subtitle: `${opts.categoryLabel} · ${countLabel}`,
        coverUrl: opts.coverUrl ?? null,
        fallbackText: opts.fallbackText,
        roundedAvatar: opts.roundedAvatar,
        actions: [
          {
            id: "play-all",
            label: "Play All",
            sublabel: `Start playing ${countLabel}`,
            icon: <Play className="h-4.5 w-4.5 translate-x-[0.5px] fill-current" />,
            accent: true,
            onSelect: () => playFromList(opts.tracks, 0, opts.title),
          },
          {
            id: "shuffle",
            label: "Shuffle",
            sublabel: "Play this collection in shuffled order",
            icon: <Shuffle className="h-4.5 w-4.5" />,
            onSelect: () => {
              if (opts.tracks.length === 0) return;
              setShuffle(true);
              const idx = Math.floor(Math.random() * opts.tracks.length);
              playFromList(opts.tracks, idx, opts.title);
            },
          },
          {
            id: "play-next",
            label: "Play Next",
            sublabel: `Insert ${countLabel} right after current track`,
            icon: <ListStart className="h-4.5 w-4.5" />,
            accent: true,
            onSelect: () => playNextTracks(opts.tracks, opts.title),
          },
          {
            id: "add-to-queue",
            label: "Add to Queue",
            sublabel: `Append ${countLabel} to the end of queue`,
            icon: <ListPlus className="h-4.5 w-4.5" />,
            onSelect: () => addToQueueTracks(opts.tracks, opts.title),
          },
        ],
      });
    },
    [playFromList, playNextTracks, addToQueueTracks]
  );

  const renderTrackRow = (
    track: MobileTrack,
    idx: number,
    list: MobileTrack[],
    contextName: string
  ) => {
    const isCurrent = currentTrack?.id === track.id;
    const thumb = coverUrls[track.id];
    return (
      <div
        key={track.id}
        data-mobile-track-row={track.id}
        data-mobile-track-active={isCurrent ? "true" : undefined}
        className={`flex min-h-[60px] w-full items-center gap-1 rounded-xl pr-1 transition-colors ${
          isCurrent ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--bg-hover)]"
        }`}
      >
        <button
          type="button"
          onClick={() => playFromList(list, idx, contextName)}
          className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-1.5 text-left active:scale-[0.99] active:bg-[var(--bg-hover)]"
        >
          <MobileCoverArt
            src={thumb}
            alt={track.title}
            className="h-12 w-12 rounded-lg"
            iconClassName="h-5 w-5"
          />
          <div className="min-w-0 flex-1">
            <p
              className={`truncate text-[15px] font-bold leading-snug ${
                isCurrent
                  ? "text-[var(--accent-text)]"
                  : "text-[var(--text-primary)]"
              }`}
            >
              {track.title}
            </p>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
              {track.is_downloaded && (
                <CheckCircle2
                  className={`h-3 w-3 shrink-0 ${
                    isCurrent
                      ? "text-[var(--accent-text)]"
                      : "text-[var(--text-subdued)]"
                  }`}
                />
              )}
              <span className="truncate">{track.artist}</span>
            </div>
          </div>
          {track.is_liked && (
            <Heart className="h-4 w-4 shrink-0 fill-[var(--accent-color)] text-[var(--accent-color)]" />
          )}
        </button>

        <button
          type="button"
          data-mobile-track-menu-btn={track.id}
          onClick={(e) => {
            e.stopPropagation();
            openTrackActionSheet(track);
          }}
          aria-label={`More options for ${track.title}`}
          className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors active:scale-90 active:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      </div>
    );
  };

  // Cover-adaptive floating mini-player surface
  const miniPlayerStyle: React.CSSProperties = {
    ...(currentTrack && !activePalette.isDefault
      ? isLight
        ? {
            backgroundColor: "#EFECE6",
            backgroundImage: `linear-gradient(135deg, rgba(${activeAccent.rgb}, 0.16) 0%, rgba(245, 243, 238, 0.96) 100%)`,
          }
        : {
            backgroundColor: "#1F1F1F",
            backgroundImage: `linear-gradient(135deg, rgba(${activeAccent.rgb}, 0.34) 0%, rgba(28, 28, 32, 0.96) 100%)`,
          }
      : {}),
    transform:
      miniDragX !== 0
        ? `translate3d(${miniDragX}px, 0, 0)`
        : miniDragUpY < 0
          ? `translate3d(0, ${Math.max(-24, miniDragUpY * 0.25)}px, 0)`
          : "translate3d(0, 0, 0)",
    transition:
      miniDragX !== 0 || miniDragUpY < 0
        ? "none"
        : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
  };

  // Cover-adaptive CSS vars on root shell — keep root background solid neutral so NO cover tint
  // ever leaks beneath the Bottom Navigation Bar or behind the Android bottom gesture pill.
  const rootStyle: React.CSSProperties = {
    paddingTop: "env(safe-area-inset-top)",
    backgroundColor: isLight ? "#EFECE6" : "#121212",
    ["--accent-rgb" as string]: activeAccent.rgb,
    ["--accent-color" as string]: activeAccent.color,
    ["--accent-hover" as string]: activeAccent.hover,
    ["--accent-deep" as string]: activeAccent.deep,
    ["--accent-soft" as string]: activeAccent.soft,
    ["--accent-border" as string]: activeAccent.border,
    ["--accent-ring" as string]: activeAccent.ring,
    ["--accent-text" as string]: activeAccent.text,
    ["--accent-text-soft" as string]: activeAccent.textSoft,
    ["--accent-foreground" as string]: activeAccent.foreground,
    transition: "background-color 220ms ease",
  };

  const topAmbientOverlayStyle: React.CSSProperties | undefined =
    showTopAmbientGlow
      ? {
          backgroundImage: isLight
            ? `linear-gradient(180deg, rgba(${activeAccent.rgb}, 0.20) 0px, rgba(${activeAccent.rgb}, 0.07) 145px, transparent 275px)`
            : `linear-gradient(180deg, rgba(${activeAccent.rgb}, 0.36) 0px, rgba(${activeAccent.rgb}, 0.14) 145px, transparent 275px)`,
        }
      : undefined;

  const stickyFilterBgStyle: React.CSSProperties = useMemo(() => {
    const baseHex = isLight ? "#EFECE6" : "#121212";
    const { hex } = blendSurfaceWithAccent(
      baseHex,
      showTopAmbientGlow ? activeAccent.rgb : null,
      showTopAmbientGlow ? (isLight ? 0.14 : 0.26) : 0
    );
    return {
      backgroundColor: `${hex}E6`,
    };
  }, [isLight, showTopAmbientGlow, activeAccent.rgb]);

  const hasUpdateDot = updateResult?.status === "available";

  return (
    <div
      data-studioflow-mobile="true"
      data-mobile-ambient-glow={showTopAmbientGlow ? "true" : "false"}
      data-mobile-transpose={transposeSemitones}
      data-mobile-pitch-bypassed={audioBypassed ? "true" : "false"}
      data-mobile-audio-latency-ms={Math.round(
        (audioEngineRef.current?.getOutputLatencySec() ?? 0) * 1000
      )}
      data-mobile-eq-preset={eqState.presetId}
      className="marble-panel flex h-[100dvh] w-full max-w-full flex-col overflow-hidden bg-[var(--bg-panel)] text-[var(--text-primary)] select-none"
      style={rootStyle}
    >
      {/* Hidden native HTML5 Audio element (pure native bypass at 0 st & EQ Off; deep-buffer Signalsmith/EQ when active) */}
      <audio
        key={audioElementKey}
        ref={audioRef}
        crossOrigin="anonymous"
        preload="auto"
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) {
            setDuration(e.currentTarget.duration);
          }
        }}
        onEnded={handleNext}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
      />

      {/* Floating Toast Notification */}
      {toastMsg && (
        <div className="pointer-events-none fixed left-4 right-4 top-4 z-[120] flex justify-center">
          <div className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-tooltip)] px-4 py-2 text-xs font-bold text-[var(--text-primary)] shadow-2xl">
            {toastMsg}
          </div>
        </div>
      )}

      {/* Underlying App Shell (gently recedes while Full-Screen Now Playing is open) */}
      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden will-change-transform"
        style={{
          transform: sheetOpen ? "scale(0.97)" : "scale(1)",
          opacity: sheetOpen ? 0.72 : 1,
          transition:
            "transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease",
        }}
      >
        {/* Top-Only Cover-Adaptive Ambient Glow (Strictly restricted to top hero/header band!) */}
        {showTopAmbientGlow && topAmbientOverlayStyle && (
          <div
            aria-hidden="true"
            data-mobile-ambient-overlay="true"
            className="pointer-events-none absolute inset-x-0 top-0 z-0 h-[275px] transition-opacity duration-300"
            style={topAmbientOverlayStyle}
          />
        )}

        {/* Mobile-Only Settings Screen */}
        {settingsOpen ? (
          <MobileSettingsView
            pairing={pairing}
            connectionStatus={connectionStatus}
            library={library}
            eqState={eqState}
            updateResult={updateResult}
            checkingUpdate={checkingUpdate}
            applyingUpdate={applyingUpdate}
            updateProgress={updateProgress}
            updateStatusMessage={updateStatusMessage}
            onCheckForUpdate={handleCheckForUpdate}
            onApplyUpdate={handleApplyUpdate}
            onOpenEqualizer={() => setEqOpen(true)}
            onBack={() => setSettingsOpen(false)}
            onOpenSync={() => {
              setSettingsOpen(false);
              setActiveTab("sync");
            }}
            onUnpair={handleUnpair}
            onDeleteTrackAudio={handleDeleteTrackAudio}
            onClearAllAudio={handleClearAllAudio}
          />
        ) : (
          <>
            {/* Clean Mobile Top Header (Title + Search Toggle / Settings Gear ONLY) */}
            <header
              data-mobile-header="true"
              className="relative z-10 flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-3"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                {hasDetailBack && (
                  <button
                    type="button"
                    onClick={handleHeaderBack}
                    aria-label="Go back"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)]/85 text-[var(--text-primary)] active:scale-95"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                )}
                <h1 className="truncate text-[22px] font-extrabold tracking-[-0.025em] text-[var(--text-primary)]">
                  {headerTitle}
                </h1>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {activeTab === "library" && !hasDetailBack && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchOpen((prev) => {
                        if (prev) setSearchQuery("");
                        return !prev;
                      });
                    }}
                    aria-label="Toggle search"
                    data-mobile-search-toggle="true"
                    className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors active:scale-95 ${
                      searchOpen
                        ? "bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                        : "bg-[var(--bg-elevated)]/85 text-[var(--text-primary)]"
                    }`}
                  >
                    {searchOpen ? (
                      <X className="h-4.5 w-4.5" />
                    ) : (
                      <Search className="h-4.5 w-4.5" />
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  aria-label="Open Settings"
                  data-mobile-settings-btn="true"
                  className="relative flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-elevated)]/85 text-[var(--text-primary)] active:scale-95"
                >
                  <Settings className="h-4.5 w-4.5" />
                  {hasUpdateDot && (
                    <span
                      data-mobile-update-dot="true"
                      className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[var(--accent-color)] ring-2 ring-[var(--bg-panel)]"
                    />
                  )}
                </button>
              </div>
            </header>

            {/* Main Scrollable Content Area */}
            <main
              data-mobile-main-scroll="true"
              className="no-scrollbar relative z-10 min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
            >
              {/* TAB 1: LIBRARY */}
              {activeTab === "library" && (
                <div
                  key={
                    selectedArtist
                      ? `artist-${selectedArtist}`
                      : selectedGenre
                        ? `genre-${selectedGenre}`
                        : "tab-library"
                  }
                  className={`space-y-3 px-4 pb-6 pt-1 ${
                    selectedArtist || selectedGenre
                      ? "sf-mobile-push-enter"
                      : "sf-mobile-tab-enter"
                  }`}
                >
                  {selectedArtistGroup ? (
                    <div className="space-y-3">
                      <MobileCollectionHeader
                        category="ARTIST"
                        title={selectedArtistGroup.name}
                        tracks={selectedArtistGroup.tracks}
                        coverUrls={coverUrls}
                        accentRgb={activeAccent.rgb}
                        isLight={isLight}
                        onPlayAll={() =>
                          playFromList(
                            selectedArtistGroup.tracks,
                            0,
                            selectedArtistGroup.name
                          )
                        }
                        onShuffle={() => {
                          if (selectedArtistGroup.tracks.length === 0) return;
                          setShuffle(true);
                          const idx = Math.floor(
                            Math.random() * selectedArtistGroup.tracks.length
                          );
                          playFromList(
                            selectedArtistGroup.tracks,
                            idx,
                            selectedArtistGroup.name
                          );
                        }}
                        onPlayNext={() =>
                          playNextTracks(
                            selectedArtistGroup.tracks,
                            selectedArtistGroup.name
                          )
                        }
                        onAddToQueue={() =>
                          addToQueueTracks(
                            selectedArtistGroup.tracks,
                            selectedArtistGroup.name
                          )
                        }
                      />

                      <div className="space-y-1">
                        {selectedArtistGroup.tracks.map((track, idx) =>
                          renderTrackRow(
                            track,
                            idx,
                            selectedArtistGroup.tracks,
                            selectedArtistGroup.name
                          )
                        )}
                      </div>
                    </div>
                  ) : selectedGenreGroup ? (
                    <div className="space-y-3">
                      <MobileCollectionHeader
                        category="GENRE"
                        title={selectedGenreGroup.name}
                        tracks={selectedGenreGroup.tracks}
                        coverUrls={coverUrls}
                        accentRgb={activeAccent.rgb}
                        isLight={isLight}
                        onPlayAll={() =>
                          playFromList(
                            selectedGenreGroup.tracks,
                            0,
                            selectedGenreGroup.name
                          )
                        }
                        onShuffle={() => {
                          if (selectedGenreGroup.tracks.length === 0) return;
                          setShuffle(true);
                          const idx = Math.floor(
                            Math.random() * selectedGenreGroup.tracks.length
                          );
                          playFromList(
                            selectedGenreGroup.tracks,
                            idx,
                            selectedGenreGroup.name
                          );
                        }}
                        onPlayNext={() =>
                          playNextTracks(
                            selectedGenreGroup.tracks,
                            selectedGenreGroup.name
                          )
                        }
                        onAddToQueue={() =>
                          addToQueueTracks(
                            selectedGenreGroup.tracks,
                            selectedGenreGroup.name
                          )
                        }
                      />

                      <div className="space-y-1">
                        {selectedGenreGroup.tracks.map((track, idx) =>
                          renderTrackRow(
                            track,
                            idx,
                            selectedGenreGroup.tracks,
                            selectedGenreGroup.name
                          )
                        )}
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* Sticky Filter Chips (All | Liked | Artists | Genres) + Optional Search Bar */}
                      <div
                        data-mobile-sticky-filters="true"
                        style={stickyFilterBgStyle}
                        className="sticky top-0 z-20 -mx-4 space-y-2.5 border-b border-[var(--border-subtle)]/40 px-4 pb-2.5 pt-1 backdrop-blur-md transition-colors duration-300"
                      >
                        {searchOpen && (
                          <div className="flex min-h-[44px] items-center gap-2.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5">
                            <Search className="h-4 w-4 shrink-0 text-[var(--text-subdued)]" />
                            <input
                              ref={searchInputRef}
                              type="text"
                              value={searchQuery}
                              onChange={(e) => setSearchQuery(e.target.value)}
                              placeholder="Search songs, artists, genres..."
                              aria-label="Search mobile library"
                              className="w-full min-w-0 bg-transparent text-sm text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none"
                            />
                            {searchQuery && (
                              <button
                                type="button"
                                onClick={() => setSearchQuery("")}
                                aria-label="Clear search"
                                className="p-1 text-[var(--text-secondary)]"
                              >
                                <X className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        )}

                        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
                          {(
                            [
                              { id: "all", label: "All" },
                              { id: "liked", label: "Liked" },
                              { id: "artists", label: "Artists" },
                              { id: "genres", label: "Genres" },
                            ] as Array<{ id: LibraryFilterChip; label: string }>
                          ).map((chip) => (
                            <button
                              key={chip.id}
                              type="button"
                              data-mobile-filter={chip.id}
                              aria-pressed={filterChip === chip.id}
                              onClick={() => {
                                setFilterChip(chip.id);
                                setSelectedArtist(null);
                                setSelectedGenre(null);
                              }}
                              className={`min-h-[36px] shrink-0 rounded-full px-4 text-xs font-bold transition-all active:scale-95 ${
                                filterChip === chip.id
                                  ? "bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                                  : "bg-[var(--bg-elevated)]/90 text-[var(--text-secondary)]"
                              }`}
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Empty Library CTA */}
                      {library.tracks.length === 0 ? (
                        <div className="mt-6 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-center">
                          <Disc3 className="mx-auto mb-3 h-10 w-10 text-[var(--text-subdued)]" />
                          <p className="text-base font-extrabold text-[var(--text-primary)]">
                            Your offline library is empty
                          </p>
                          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                            Pair with StudioFlow Desktop to sync your original-quality songs, synced lyrics, and chords for offline playback.
                          </p>
                          <button
                            type="button"
                            onClick={() => setActiveTab("sync")}
                            className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[var(--pill-primary-bg)] px-5 text-xs font-bold text-[var(--pill-primary-fg)] active:scale-95"
                          >
                            <CloudDownload className="h-4 w-4" />
                            <span>Connect to PC</span>
                          </button>
                        </div>
                      ) : filterChip === "artists" ? (
                        artistGroups.length === 0 ? (
                          <p className="py-10 text-center text-xs text-[var(--text-secondary)]">
                            No matching artists.
                          </p>
                        ) : (
                          <div className="space-y-1">
                            {artistGroups.map((group) => (
                              <div
                                key={group.name}
                                data-mobile-artist-card={group.name}
                                className="flex min-h-[60px] w-full items-center gap-1 rounded-xl pr-1 transition-colors hover:bg-[var(--bg-hover)]"
                              >
                                <button
                                  type="button"
                                  onClick={() => setSelectedArtist(group.name)}
                                  className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-1.5 text-left active:bg-[var(--bg-hover)]"
                                >
                                  <MobileCoverArt
                                    src={group.coverUrl}
                                    alt={group.name}
                                    fallbackText={getInitials(group.name)}
                                    className="h-12 w-12 rounded-full"
                                    iconClassName="h-5 w-5"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-[15px] font-bold text-[var(--text-primary)]">
                                      {group.name}
                                    </p>
                                    <p className="text-xs text-[var(--text-secondary)]">
                                      {group.tracks.length}{" "}
                                      {group.tracks.length === 1
                                        ? "song"
                                        : "songs"}
                                    </p>
                                  </div>
                                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-subdued)]" />
                                </button>
                                <button
                                  type="button"
                                  data-mobile-artist-menu-btn={group.name}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openCollectionActionSheet({
                                      title: group.name,
                                      categoryLabel: "Artist",
                                      tracks: group.tracks,
                                      coverUrl: group.coverUrl,
                                      fallbackText: getInitials(group.name),
                                      roundedAvatar: true,
                                    });
                                  }}
                                  aria-label={`More options for artist ${group.name}`}
                                  className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] active:scale-90 active:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                  <MoreVertical className="h-4 w-4" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )
                      ) : filterChip === "genres" ? (
                        genreGroups.length === 0 ? (
                          <p className="py-10 text-center text-xs text-[var(--text-secondary)]">
                            No matching genres.
                          </p>
                        ) : (
                          <div className="grid grid-cols-2 gap-2.5">
                            {genreGroups.map((group) => {
                              const firstCover = group.tracks
                                .map((t) => coverUrls[t.id])
                                .find(Boolean);
                              return (
                                <div
                                  key={group.name}
                                  data-mobile-genre-card={group.name}
                                  className="relative flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-left transition-transform active:scale-[0.98]"
                                >
                                  <button
                                    type="button"
                                    onClick={() => setSelectedGenre(group.name)}
                                    className="flex flex-1 flex-col justify-between text-left"
                                  >
                                    <Tag className="mb-3 h-4.5 w-4.5 text-[var(--text-secondary)]" />
                                    <div className="pr-5">
                                      <p className="truncate text-sm font-extrabold text-[var(--text-primary)]">
                                        {group.name}
                                      </p>
                                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                                        {group.tracks.length}{" "}
                                        {group.tracks.length === 1
                                          ? "song"
                                          : "songs"}
                                      </p>
                                    </div>
                                  </button>
                                  <button
                                    type="button"
                                    data-mobile-genre-menu-btn={group.name}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openCollectionActionSheet({
                                        title: group.name,
                                        categoryLabel: "Genre",
                                        tracks: group.tracks,
                                        coverUrl: firstCover ?? null,
                                      });
                                    }}
                                    aria-label={`More options for genre ${group.name}`}
                                    className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] active:scale-90 active:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                  >
                                    <MoreVertical className="h-4 w-4" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )
                      ) : (
                        (() => {
                          const activeList =
                            filterChip === "liked"
                              ? likedTracks
                              : searchFilteredTracks;
                          const ctxName =
                            filterChip === "liked" ? "Liked Songs" : "Library";
                          if (activeList.length === 0) {
                            return (
                              <div className="mt-6 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-center">
                                <p className="text-sm font-bold text-[var(--text-primary)]">
                                  {filterChip === "liked"
                                    ? "No liked songs yet"
                                    : "No matching tracks"}
                                </p>
                                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                                  {filterChip === "liked"
                                    ? "Tap the heart inside Now Playing or like songs on StudioFlow PC."
                                    : "Try a different search query."}
                                </p>
                              </div>
                            );
                          }
                          return (
                            <div className="space-y-1">
                              {activeList.map((track, idx) =>
                                renderTrackRow(track, idx, activeList, ctxName)
                              )}
                            </div>
                          );
                        })()
                      )}
                    </>
                  )}
                </div>
              )}

              {/* TAB 2: PLAYLISTS */}
              {activeTab === "playlists" && (
                <div
                  key={
                    selectedPlaylist
                      ? `pl-${selectedPlaylist.id}`
                      : "tab-playlists"
                  }
                  className={`px-4 pb-6 pt-1 ${
                    selectedPlaylist
                      ? "sf-mobile-push-enter"
                      : "sf-mobile-tab-enter"
                  }`}
                >
                  {selectedPlaylist ? (
                    <div className="space-y-4">
                      <MobileCollectionHeader
                        category="PLAYLIST"
                        title={selectedPlaylist.name}
                        description={selectedPlaylist.description}
                        tracks={selectedPlaylistTracks}
                        coverUrls={coverUrls}
                        accentRgb={activeAccent.rgb}
                        isLight={isLight}
                        onPlayAll={() =>
                          playFromList(
                            selectedPlaylistTracks,
                            0,
                            selectedPlaylist.name
                          )
                        }
                        onShuffle={() => {
                          if (selectedPlaylistTracks.length === 0) return;
                          setShuffle(true);
                          const startIdx = Math.floor(
                            Math.random() * selectedPlaylistTracks.length
                          );
                          playFromList(
                            selectedPlaylistTracks,
                            startIdx,
                            selectedPlaylist.name
                          );
                        }}
                        onPlayNext={() =>
                          playNextTracks(
                            selectedPlaylistTracks,
                            selectedPlaylist.name
                          )
                        }
                        onAddToQueue={() =>
                          addToQueueTracks(
                            selectedPlaylistTracks,
                            selectedPlaylist.name
                          )
                        }
                      />

                      <div className="space-y-1">
                        {selectedPlaylistTracks.map((track, idx) =>
                          renderTrackRow(
                            track,
                            idx,
                            selectedPlaylistTracks,
                            selectedPlaylist.name
                          )
                        )}
                      </div>
                    </div>
                  ) : library.playlists.length === 0 ? (
                    <div className="mt-6 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-center">
                      <ListMusic className="mx-auto mb-3 h-10 w-10 text-[var(--text-subdued)]" />
                      <p className="text-base font-extrabold text-[var(--text-primary)]">
                        No playlists synced yet
                      </p>
                      <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                        Playlists created on StudioFlow Desktop sync automatically in their exact order.
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3">
                      {library.playlists.map((pl) => {
                        const plTracks = pl.track_ids
                          .map((id) => trackById.get(id))
                          .filter((t): t is MobileTrack => Boolean(t));
                        const plCovers = pl.track_ids
                          .map((id) => coverUrls[id])
                          .filter((u): u is string => Boolean(u));
                        return (
                          <div
                            key={pl.id}
                            data-mobile-playlist-card={pl.id}
                            className="relative flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-left transition-transform active:scale-[0.98]"
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedPlaylistId(pl.id)}
                              className="flex flex-1 flex-col text-left"
                            >
                              <PlaylistMosaicThumb covers={plCovers} />
                              <div className="mt-2.5 flex items-start justify-between gap-1">
                                <div className="min-w-0 flex-1 pr-6">
                                  <p className="truncate text-sm font-extrabold text-[var(--text-primary)]">
                                    {pl.name}
                                  </p>
                                  <p className="text-xs text-[var(--text-secondary)]">
                                    {plTracks.length}{" "}
                                    {plTracks.length === 1 ? "song" : "songs"}
                                  </p>
                                </div>
                              </div>
                            </button>
                            <button
                              type="button"
                              data-mobile-playlist-menu-btn={pl.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                openCollectionActionSheet({
                                  title: pl.name,
                                  categoryLabel: "Playlist",
                                  tracks: plTracks,
                                  coverUrl: plCovers[0] ?? null,
                                });
                              }}
                              aria-label={`More options for playlist ${pl.name}`}
                              className="absolute bottom-2.5 right-2 flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] active:scale-90 active:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <MoreVertical className="h-4 w-4" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: SYNC */}
              {activeTab === "sync" && (
                <MobileSyncTab
                  pairing={pairing}
                  connectionStatus={connectionStatus}
                  library={library}
                  deltaPreview={deltaPreview}
                  checkingDelta={checkingDelta}
                  syncProgress={syncProgress}
                  lastSyncSummary={lastSyncSummary}
                  syncError={syncError}
                  scannerOpen={scannerOpen}
                  onScannerOpenChange={setScannerOpen}
                  onPair={handlePair}
                  onUnpair={handleUnpair}
                  onCheckDelta={async () => {
                    if (pairing) {
                      setLastSyncSummary(null);
                      await handleCheckDeltaFor(pairing, library);
                    }
                  }}
                  onStartSync={handleStartSync}
                  onCancelSync={handleCancelSync}
                  onOpenSettings={() => setSettingsOpen(true)}
                />
              )}
            </main>

            {/* Spotify-Style Cover-Adaptive Floating Mini-Player (Tap / Swipe-Up Expand + Swipe-L/R Skip) */}
            {currentTrack && (
              <div
                data-mobile-mini-player="true"
                onClick={() => setSheetOpen(true)}
                onTouchStart={handleMiniTouchStart}
                onTouchMove={handleMiniTouchMove}
                onTouchEnd={handleMiniTouchEnd}
                style={miniPlayerStyle}
                className="mx-2.5 mb-2 shrink-0 cursor-pointer overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-xl will-change-transform"
              >
                <div className="flex items-center gap-3 px-3 py-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSheetOpen(true);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <MobileCoverArt
                      src={coverUrls[currentTrack.id]}
                      alt={currentTrack.title}
                      className="h-10 w-10 rounded-lg"
                      iconClassName="h-5 w-5"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-extrabold text-[var(--text-primary)]">
                        {currentTrack.title}
                      </p>
                      <p className="truncate text-[11px] text-[var(--text-secondary)]">
                        {currentTrack.artist}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTogglePlay();
                    }}
                    aria-label={isPlaying ? "Pause" : "Play"}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--text-primary)] active:scale-90"
                  >
                    {isPlaying ? (
                      <Pause className="h-5 w-5 fill-current" />
                    ) : (
                      <Play className="ml-0.5 h-5 w-5 fill-current" />
                    )}
                  </button>
                </div>
                <div className="h-[2.5px] w-full bg-[var(--border-subtle)]">
                  <div
                    className="h-full bg-[var(--accent-color)] transition-all duration-150"
                    style={{ width: `${miniProgressPct}%` }}
                  />
                </div>
              </div>
            )}

            {/* Spotify-Style 3-Tab Bottom Navigation Bar — 100% opaque surface through safe-area-inset-bottom */}
            <nav
              aria-label="Mobile Navigation"
              data-mobile-bottom-nav="true"
              className="relative z-20 grid shrink-0 grid-cols-3 border-t border-[var(--border-subtle)]"
              style={{
                backgroundColor: isLight ? "#EFECE6" : "#121212",
                paddingBottom: "max(8px, env(safe-area-inset-bottom))",
              }}
            >
              {(
                [
                  { id: "library", label: "Library", icon: Library },
                  { id: "playlists", label: "Playlists", icon: ListMusic },
                  { id: "sync", label: "Sync", icon: CloudDownload },
                ] as Array<{ id: MobileNavTab; label: string; icon: typeof Library }>
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-mobile-nav={tab.id}
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      setActiveTab(tab.id);
                      if (tab.id !== "playlists") setSelectedPlaylistId(null);
                      if (tab.id !== "library") {
                        setSelectedArtist(null);
                        setSelectedGenre(null);
                      }
                    }}
                    className={`flex min-h-[56px] flex-col items-center justify-center gap-1 transition-all active:scale-95 ${
                      active
                        ? "text-[var(--text-primary)]"
                        : "text-[var(--text-subdued)]"
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    <span className="text-[11px] font-bold">{tab.label}</span>
                  </button>
                );
              })}
            </nav>
          </>
        )}
      </div>

      {/* Full-Screen Now Playing Sheet (Scrollable + Independent Lyrics/Chords + Transpose + EQ + DnD Queue) */}
      {currentTrack && (
        <MobileNowPlayingSheet
          open={sheetOpen}
          miniDragUpY={miniDragUpY}
          track={currentTrack}
          coverUrl={coverUrls[currentTrack.id] ?? null}
          accentRgb={activeAccent.rgb}
          queue={queue}
          queueIndex={queueIndex}
          queueOpen={queueOpen}
          coverUrls={coverUrls}
          contextLabel={playingContextLabel}
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={duration}
          shuffle={shuffle}
          repeatMode={repeatMode}
          transposeSemitones={transposeSemitones}
          eqState={eqState}
          getPreciseTime={getPreciseTime}
          onClose={() => {
            setQueueOpen(false);
            setSheetOpen(false);
          }}
          onSetQueueOpen={setQueueOpen}
          onOpenEqualizer={() => setEqOpen(true)}
          onTogglePlay={handleTogglePlay}
          onNext={handleNext}
          onPrev={handlePrev}
          onSeek={handleSeek}
          onToggleShuffle={() => setShuffle((v) => !v)}
          onCycleRepeat={() =>
            setRepeatMode((m) =>
              m === "off" ? "all" : m === "all" ? "one" : "off"
            )
          }
          onToggleLike={handleToggleLike}
          onSelectQueueIndex={handleSelectQueueIndex}
          onReorderUpcoming={handleReorderUpcoming}
          onRemoveUpcoming={handleRemoveUpcoming}
          onChangeTranspose={(next) => void handleChangeTranspose(next)}
        />
      )}

      {/* Slide-Up Mobile Equalizer Sheet (accessible from Now Playing & Settings) */}
      <MobileEqualizerSheet
        open={eqOpen}
        eqState={eqState}
        onClose={() => setEqOpen(false)}
        onSelectPreset={handleSelectEqPreset}
        onChangeBand={handleChangeEqBand}
        onReset={handleResetEq}
      />

      {/* Mobile Action Sheet (Play Next / Add to Queue for Tracks, Playlists, Artists & Genres) */}
      <MobileActionSheet
        sheet={actionSheet}
        onClose={() => setActionSheet(null)}
      />
    </div>
  );
}
