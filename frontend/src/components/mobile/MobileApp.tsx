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
import { extractArtworkPalette } from "@/lib/color";
import {
  clearMobileCoverCache,
  deleteLocalTrackAudio,
  isNativeMobile,
  loadMobileLibrary,
  loadPairingConfig,
  resolveMobileCoverUrl,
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
  stopMobileMediaService,
  syncMobileMediaMetadata,
  syncMobileSystemBars,
} from "@/lib/mobile/mediaBridge";
import { MobileNowPlayingSheet } from "@/components/mobile/MobileNowPlayingSheet";
import { MobileSyncTab } from "@/components/mobile/MobileSyncTab";
import { MobileSettingsView } from "@/components/mobile/MobileSettingsView";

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
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={`${src}-${i}`}
            src={src}
            alt=""
            className="h-full w-full object-cover"
          />
        ))}
      </div>
    );
  }
  if (unique.length > 0) {
    return (
      <div
        className={`${sizeClass} overflow-hidden rounded-xl bg-[var(--bg-elevated)]`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={unique[0]}
          alt=""
          className="h-full w-full object-cover"
        />
      </div>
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
  const [syncError, setSyncError] = useState<string | null>(null);
  const [desktopReachable, setDesktopReachable] = useState<boolean>(false);
  const syncAbortRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Audio playback state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<MobileTrack[]>([]);
  const [queueIndex, setQueueIndex] = useState<number>(-1);
  const [playingContextLabel, setPlayingContextLabel] =
    useState<string>("Library");
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [miniTintRgb, setMiniTintRgb] = useState<string | null>(null);

  // Mini-player swipe left/right skip tracking
  const miniSwipeStartX = useRef<number | null>(null);

  const currentTrack =
    queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null;

  const notify = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 3000);
  }, []);

  // Keep native Android status bar, navigation bar, and browser theme-color in sync with Light/Dark mode
  useEffect(() => {
    syncMobileSystemBars(resolvedTheme);
  }, [resolvedTheme]);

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

  // Cover-adaptive tint for the floating mini-player
  const currentCoverUrl = currentTrack ? coverUrls[currentTrack.id] ?? null : null;
  useEffect(() => {
    let active = true;
    if (!currentCoverUrl) {
      setMiniTintRgb(null);
      return;
    }
    void extractArtworkPalette(currentCoverUrl).then((palette) => {
      if (!active || !palette) return;
      const token = isLight ? palette.accentLight : palette.accentDark;
      setMiniTintRgb(token?.rgb ?? null);
    });
    return () => {
      active = false;
    };
  }, [currentCoverUrl, isLight]);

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

  // Auto-check delta when switching to Sync tab while paired
  useEffect(() => {
    if (
      activeTab === "sync" &&
      !settingsOpen &&
      pairing &&
      !deltaPreview &&
      !checkingDelta &&
      !syncProgress.running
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
    handleCheckDeltaFor,
    library,
  ]);

  const handleUnpair = useCallback(async () => {
    await savePairingConfig(null);
    setPairing(null);
    setDeltaPreview(null);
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
      const updated = await executeDeltaSync(
        pairing,
        library,
        preview,
        (prog) => setSyncProgress(prog),
        controller.signal
      );
      setLibrary(updated);
      setDeltaPreview(null);
      setDesktopReachable(true);
      notify(`Synced ${updated.tracks.length} songs offline.`);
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

  const handleDeleteTrackAudio = useCallback(
    async (track: MobileTrack) => {
      await deleteLocalTrackAudio(track);
      const nextLib: MobileLibraryState = {
        ...library,
        tracks: library.tracks.map((t) =>
          t.id === track.id
            ? {
                ...t,
                is_downloaded: false,
                local_audio_path: null,
                downloaded_size_bytes: 0,
              }
            : t
        ),
      };
      await saveMobileLibrary(nextLib);
      setLibrary(nextLib);
      notify(`Removed "${track.title}" from phone storage.`);
    },
    [library, notify]
  );

  const handleClearAllAudio = useCallback(async () => {
    for (const t of library.tracks) {
      if (t.is_downloaded) {
        await deleteLocalTrackAudio(t);
      }
    }
    const nextLib: MobileLibraryState = {
      ...library,
      tracks: library.tracks.map((t) => ({
        ...t,
        is_downloaded: false,
        local_audio_path: null,
        downloaded_size_bytes: 0,
      })),
    };
    await saveMobileLibrary(nextLib);
    setLibrary(nextLib);
    notify("Removed all offline audio from phone.");
  }, [library, notify]);

  const handleClearCoverCache = useCallback(async () => {
    const nextLib = await clearMobileCoverCache(library);
    setLibrary(nextLib);
    setCoverUrls({});
    notify("Cleared cached album covers on phone.");
  }, [library, notify]);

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
  // Offline Audio Playback Engine
  // ---------------------------------------------------------------------------
  const loadAndPlayTrack = useCallback(
    async (track: MobileTrack) => {
      const audio = audioRef.current;
      if (!audio) return;
      const src = await resolvePlayableAudioUrl(track, pairing);
      if (!src) {
        notify("Track not downloaded yet. Sync from your PC to listen offline.");
        return;
      }
      audio.src = src;
      audio.currentTime = 0;
      setCurrentTime(0);
      setDuration(track.duration_sec || 0);
      try {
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

  const handleSelectQueueIndex = useCallback(
    (index: number) => {
      if (index < 0 || index >= queue.length) return;
      setQueueIndex(index);
      void loadAndPlayTrack(queue[index]);
    },
    [queue, loadAndPlayTrack]
  );

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (audio.paused) {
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

  const handleSeek = useCallback((sec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, sec);
    setCurrentTime(audio.currentTime);
  }, []);

  const getPreciseTime = useCallback(() => {
    return audioRef.current?.currentTime ?? currentTime;
  }, [currentTime]);

  // Wire Android MediaSession + Foreground Playback Service
  useEffect(() => {
    return bindMobileMediaControls({
      onPlay: () => {
        if (audioRef.current && audioRef.current.paused) {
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
    });
  }, [handleNext, handlePrev, handleSeek]);

  useEffect(() => {
    if (!currentTrack) {
      stopMobileMediaService();
      return;
    }
    syncMobileMediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album,
      artworkUrl: coverUrls[currentTrack.id] ?? null,
      isPlaying,
    });
  }, [currentTrack, coverUrls, isPlaying]);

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

  // Determine clean header title & back navigation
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

  const renderTrackRow = (
    track: MobileTrack,
    idx: number,
    list: MobileTrack[],
    contextName: string
  ) => {
    const isCurrent = currentTrack?.id === track.id;
    const thumb = coverUrls[track.id];
    return (
      <button
        key={track.id}
        type="button"
        onClick={() => playFromList(list, idx, contextName)}
        className={`flex min-h-[60px] w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors active:bg-[var(--bg-hover)] ${
          isCurrent ? "bg-[var(--bg-elevated)]" : "hover:bg-[var(--bg-hover)]"
        }`}
      >
        <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-elevated)]">
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={thumb} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <Disc3 className="h-5 w-5 text-[var(--text-subdued)]" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p
            className={`truncate text-[15px] font-bold leading-snug ${
              isCurrent ? "text-emerald-500" : "text-[var(--text-primary)]"
            }`}
          >
            {track.title}
          </p>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            {track.is_downloaded && (
              <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
            )}
            <span className="truncate">{track.artist}</span>
          </div>
        </div>
        {track.is_liked && (
          <Heart className="h-4 w-4 shrink-0 fill-emerald-500 text-emerald-500" />
        )}
      </button>
    );
  };

  // Cover-adaptive floating mini-player styling
  const miniPlayerStyle: React.CSSProperties = miniTintRgb
    ? isLight
      ? {
          backgroundColor: "#EFECE6",
          backgroundImage: `linear-gradient(135deg, rgba(${miniTintRgb}, 0.16) 0%, rgba(245, 243, 238, 0.96) 100%)`,
        }
      : {
          backgroundColor: "#1F1F1F",
          backgroundImage: `linear-gradient(135deg, rgba(${miniTintRgb}, 0.34) 0%, rgba(28, 28, 32, 0.96) 100%)`,
        }
    : {};

  return (
    <div
      data-studioflow-mobile="true"
      className="marble-panel flex h-[100dvh] w-full max-w-full flex-col overflow-hidden bg-[var(--bg-panel)] text-[var(--text-primary)] select-none"
      style={{
        paddingTop: "env(safe-area-inset-top)",
      }}
    >
      {/* Hidden native HTML5 Audio element */}
      <audio
        ref={audioRef}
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

      {/* Mobile-Only Settings Screen */}
      {settingsOpen ? (
        <MobileSettingsView
          pairing={pairing}
          connectionStatus={connectionStatus}
          library={library}
          onBack={() => setSettingsOpen(false)}
          onOpenSync={() => {
            setSettingsOpen(false);
            setActiveTab("sync");
          }}
          onUnpair={handleUnpair}
          onDeleteTrackAudio={handleDeleteTrackAudio}
          onClearAllAudio={handleClearAllAudio}
          onClearCoverCache={handleClearCoverCache}
        />
      ) : (
        <>
          {/* Clean Mobile Top Header (Title + Search Toggle / Settings Gear ONLY) */}
          <header
            data-mobile-header="true"
            className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-3"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {hasDetailBack && (
                <button
                  type="button"
                  onClick={handleHeaderBack}
                  aria-label="Go back"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] active:scale-95"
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
                      : "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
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
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] active:scale-95"
              >
                <Settings className="h-4.5 w-4.5" />
              </button>
            </div>
          </header>

          {/* Main Scrollable Content Area */}
          <main className="no-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
            {/* TAB 1: LIBRARY */}
            {activeTab === "library" && (
              <div className="space-y-3 px-4 pb-6 pt-1">
                {selectedArtistGroup ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3">
                      <p className="text-xs font-semibold text-[var(--text-secondary)]">
                        {selectedArtistGroup.tracks.length}{" "}
                        {selectedArtistGroup.tracks.length === 1
                          ? "song"
                          : "songs"}
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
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
                          aria-label="Shuffle artist"
                          className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                        >
                          <Shuffle className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            playFromList(
                              selectedArtistGroup.tracks,
                              0,
                              selectedArtistGroup.name
                            )
                          }
                          className="flex h-10 items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 text-xs font-bold text-[var(--pill-primary-fg)]"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          <span>Play</span>
                        </button>
                      </div>
                    </div>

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
                    <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3">
                      <p className="text-xs font-semibold text-[var(--text-secondary)]">
                        {selectedGenreGroup.tracks.length}{" "}
                        {selectedGenreGroup.tracks.length === 1
                          ? "song"
                          : "songs"}
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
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
                          aria-label="Shuffle genre"
                          className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                        >
                          <Shuffle className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            playFromList(
                              selectedGenreGroup.tracks,
                              0,
                              selectedGenreGroup.name
                            )
                          }
                          className="flex h-10 items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 text-xs font-bold text-[var(--pill-primary-fg)]"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          <span>Play</span>
                        </button>
                      </div>
                    </div>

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
                    {/* Search Bar (collapsible via header Search button) */}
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

                    {/* Quick Filter Chips: All | Liked | Artists | Genres */}
                    <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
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
                          className={`min-h-[36px] shrink-0 rounded-full px-4 text-xs font-bold transition-colors ${
                            filterChip === chip.id
                              ? "bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                              : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {chip.label}
                        </button>
                      ))}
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
                          className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[var(--pill-primary-bg)] px-5 text-xs font-bold text-[var(--pill-primary-fg)]"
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
                            <button
                              key={group.name}
                              type="button"
                              onClick={() => setSelectedArtist(group.name)}
                              className="flex min-h-[60px] w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left active:bg-[var(--bg-hover)]"
                            >
                              <div className="h-12 w-12 shrink-0 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                                {group.coverUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={group.coverUrl}
                                    alt=""
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center text-xs font-extrabold text-[var(--text-secondary)]">
                                    {getInitials(group.name)}
                                  </div>
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[15px] font-bold text-[var(--text-primary)]">
                                  {group.name}
                                </p>
                                <p className="text-xs text-[var(--text-secondary)]">
                                  {group.tracks.length}{" "}
                                  {group.tracks.length === 1 ? "song" : "songs"}
                                </p>
                              </div>
                              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-subdued)]" />
                            </button>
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
                          {genreGroups.map((group) => (
                            <button
                              key={group.name}
                              type="button"
                              onClick={() => setSelectedGenre(group.name)}
                              className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-left active:scale-[0.98]"
                            >
                              <Tag className="mb-3 h-4.5 w-4.5 text-[var(--text-secondary)]" />
                              <div>
                                <p className="truncate text-sm font-extrabold text-[var(--text-primary)]">
                                  {group.name}
                                </p>
                                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                                  {group.tracks.length}{" "}
                                  {group.tracks.length === 1 ? "song" : "songs"}
                                </p>
                              </div>
                            </button>
                          ))}
                        </div>
                      )
                    ) : (
                      /* All or Liked Track List */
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
              <div className="px-4 pb-6 pt-1">
                {selectedPlaylist ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
                      <div className="flex min-w-0 items-center gap-3">
                        <PlaylistMosaicThumb
                          covers={selectedPlaylist.track_ids
                            .map((id) => coverUrls[id])
                            .filter((u): u is string => Boolean(u))}
                          sizeClass="h-14 w-14 shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-extrabold text-[var(--text-primary)]">
                            {selectedPlaylist.name}
                          </p>
                          <p className="text-xs text-[var(--text-secondary)]">
                            {selectedPlaylistTracks.length}{" "}
                            {selectedPlaylistTracks.length === 1
                              ? "song"
                              : "songs"}
                          </p>
                        </div>
                      </div>

                      {selectedPlaylistTracks.length > 0 && (
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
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
                            aria-label="Shuffle playlist"
                            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                          >
                            <Shuffle className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              playFromList(
                                selectedPlaylistTracks,
                                0,
                                selectedPlaylist.name
                              )
                            }
                            className="flex h-10 items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 text-xs font-bold text-[var(--pill-primary-fg)]"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            <span>Play</span>
                          </button>
                        </div>
                      )}
                    </div>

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
                      const plCovers = pl.track_ids
                        .map((id) => coverUrls[id])
                        .filter((u): u is string => Boolean(u));
                      return (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => setSelectedPlaylistId(pl.id)}
                          className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-left active:scale-[0.98]"
                        >
                          <PlaylistMosaicThumb covers={plCovers} />
                          <p className="mt-2.5 truncate text-sm font-extrabold text-[var(--text-primary)]">
                            {pl.name}
                          </p>
                          <p className="text-xs text-[var(--text-secondary)]">
                            {pl.track_ids.length}{" "}
                            {pl.track_ids.length === 1 ? "song" : "songs"}
                          </p>
                        </button>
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
                syncError={syncError}
                onPair={handlePair}
                onUnpair={handleUnpair}
                onCheckDelta={async () => {
                  if (pairing) await handleCheckDeltaFor(pairing, library);
                }}
                onStartSync={handleStartSync}
                onCancelSync={handleCancelSync}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            )}
          </main>

          {/* Spotify-Style Cover-Adaptive Floating Mini-Player */}
          {currentTrack && (
            <div
              data-mobile-mini-player="true"
              onClick={() => setSheetOpen(true)}
              onTouchStart={(e) => {
                miniSwipeStartX.current = e.touches[0]?.clientX ?? null;
              }}
              onTouchEnd={(e) => {
                if (miniSwipeStartX.current === null) return;
                const dx =
                  (e.changedTouches[0]?.clientX ?? 0) - miniSwipeStartX.current;
                miniSwipeStartX.current = null;
                if (Math.abs(dx) > 55) {
                  if (dx < 0) handleNext();
                  else handlePrev();
                }
              }}
              style={miniPlayerStyle}
              className="mx-2.5 mb-2 shrink-0 cursor-pointer overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-xl"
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
                  <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-elevated)]">
                    {coverUrls[currentTrack.id] ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={coverUrls[currentTrack.id]}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <Disc3 className="h-5 w-5 text-[var(--text-subdued)]" />
                      </div>
                    )}
                  </div>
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
              <div className="h-[2px] w-full bg-[var(--border-subtle)]">
                <div
                  className="h-full bg-[var(--text-primary)] transition-all duration-150"
                  style={{ width: `${miniProgressPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Spotify-Style 3-Tab Bottom Navigation Bar */}
          <nav
            aria-label="Mobile Navigation"
            data-mobile-bottom-nav="true"
            className="grid shrink-0 grid-cols-3 border-t border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] backdrop-blur-lg"
            style={{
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
                  className={`flex min-h-[56px] flex-col items-center justify-center gap-1 transition-colors ${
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

      {/* Full-Screen Now Playing Sheet */}
      {currentTrack && (
        <MobileNowPlayingSheet
          open={sheetOpen}
          track={currentTrack}
          coverUrl={coverUrls[currentTrack.id] ?? null}
          queue={queue}
          queueIndex={queueIndex}
          coverUrls={coverUrls}
          contextLabel={playingContextLabel}
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={duration}
          shuffle={shuffle}
          repeatMode={repeatMode}
          getPreciseTime={getPreciseTime}
          onClose={() => setSheetOpen(false)}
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
        />
      )}
    </div>
  );
}
