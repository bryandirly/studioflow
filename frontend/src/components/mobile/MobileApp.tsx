"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App as CapacitorApp } from "@capacitor/app";
import { StatusBar, Style } from "@capacitor/status-bar";
import {
  ArrowLeft,
  CheckCircle2,
  CloudDownload,
  Disc3,
  Heart,
  Library,
  ListMusic,
  Pause,
  Play,
  Search,
  Shuffle,
  X,
} from "lucide-react";
import type {
  DeltaSyncPreview,
  MobileLibraryState,
  MobilePlaylist,
  MobileTrack,
  PairingConfig,
  SyncProgressState,
} from "@/lib/mobile/types";
import type { RepeatMode } from "@/types/studioflow";
import {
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
} from "@/lib/mobile/mediaBridge";
import { MobileNowPlayingSheet } from "@/components/mobile/MobileNowPlayingSheet";
import { MobileSyncTab } from "@/components/mobile/MobileSyncTab";

type MobileNavTab = "library" | "playlists" | "sync";
type LibraryFilterChip = "all" | "downloaded" | "liked";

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

export function MobileApp() {
  const [activeTab, setActiveTab] = useState<MobileNavTab>("library");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterChip, setFilterChip] = useState<LibraryFilterChip>("all");
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);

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
  const [deltaPreview, setDeltaPreview] = useState<DeltaSyncPreview | null>(null);
  const [checkingDelta, setCheckingDelta] = useState(false);
  const [syncProgress, setSyncProgress] = useState<SyncProgressState>(
    INITIAL_SYNC_PROGRESS
  );
  const [syncError, setSyncError] = useState<string | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);

  // Audio playback state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<MobileTrack[]>([]);
  const [queueIndex, setQueueIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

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

  // Configure dark status bar on native Android
  useEffect(() => {
    if (!isNativeMobile()) return;
    void StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
  }, []);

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
        return preview;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Could not reach StudioFlow Desktop.";
        setSyncError(msg);
        setDeltaPreview(null);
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
      setActiveTab("sync");
      notify(`Paired with ${info.server_name}`);
      await handleCheckDeltaFor(saved, library);
    },
    [handleCheckDeltaFor, library, notify]
  );

  // Listen for `studioflow://pair?host=...&token=...` deep-links (Android native + web query param)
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
    if (activeTab === "sync" && pairing && !deltaPreview && !checkingDelta && !syncProgress.running) {
      void handleCheckDeltaFor(pairing, library);
    }
  }, [activeTab, pairing, deltaPreview, checkingDelta, syncProgress.running, handleCheckDeltaFor, library]);

  const handleUnpair = useCallback(async () => {
    await savePairingConfig(null);
    setPairing(null);
    setDeltaPreview(null);
    setSyncError(null);
    notify("Unpaired from desktop.");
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
  }, [pairing, syncProgress.running, deltaPreview, handleCheckDeltaFor, library, notify]);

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
      notify(`Removed offline file for "${track.title}" (phone only).`);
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
    notify("Cleared offline audio cache on phone.");
  }, [library, notify]);

  // ---------------------------------------------------------------------------
  // Offline Audio Playback Engine
  // ---------------------------------------------------------------------------
  const loadAndPlayTrack = useCallback(
    async (track: MobileTrack) => {
      const audio = audioRef.current;
      if (!audio) return;
      const src = await resolvePlayableAudioUrl(track, pairing);
      if (!src) {
        notify("Track not downloaded yet. Sync from your laptop to listen offline.");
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
    (list: MobileTrack[], index: number) => {
      if (index < 0 || index >= list.length) return;
      setQueue(list);
      setQueueIndex(index);
      void loadAndPlayTrack(list[index]);
    },
    [loadAndPlayTrack]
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
          void audioRef.current.play().then(() => setIsPlaying(true)).catch(() => {});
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

  // Filtered Library Tracks
  const filteredTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return library.tracks.filter((t) => {
      if (filterChip === "downloaded" && !t.is_downloaded) return false;
      if (filterChip === "liked" && !t.is_liked) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
      );
    });
  }, [library.tracks, searchQuery, filterChip]);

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

  const miniProgressPct =
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div
      data-studioflow-mobile="true"
      className="flex h-[100dvh] w-full max-w-full flex-col overflow-hidden bg-[#0B0B0D] text-white select-none"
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

      {/* Toast Notification Pill */}
      {toastMsg && (
        <div className="pointer-events-none fixed left-4 right-4 top-4 z-[110] flex justify-center">
          <div className="rounded-full border border-white/15 bg-[#181920]/95 px-4 py-2 text-xs font-semibold text-white shadow-2xl backdrop-blur-md">
            {toastMsg}
          </div>
        </div>
      )}

      {/* Top App Header */}
      <header className="flex shrink-0 items-center justify-between gap-3 px-4 pb-2 pt-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-sky-400 shadow-sm">
            <Disc3 className="h-4.5 w-4.5 text-white" />
          </div>
          <h1 className="text-lg font-extrabold tracking-[-0.02em] text-white">
            {activeTab === "library"
              ? "Your Library"
              : activeTab === "playlists"
                ? selectedPlaylist
                  ? selectedPlaylist.name
                  : "Playlists"
                : "Sync"}
          </h1>
        </div>

        <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-zinc-400">
          {library.tracks.length} {library.tracks.length === 1 ? "track" : "tracks"}
        </span>
      </header>

      {/* Main Scrollable Viewport */}
      <main className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        {activeTab === "library" && (
          <div className="space-y-3 px-4 pb-6 pt-1">
            {/* Sticky Search + Filter Chips */}
            <div className="sticky top-0 z-10 space-y-2.5 bg-[#0B0B0D]/95 pb-2 pt-1 backdrop-blur-md">
              <div className="flex min-h-[44px] items-center gap-2.5 rounded-full border border-white/10 bg-[#16171D] px-3.5">
                <Search className="h-4 w-4 shrink-0 text-zinc-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search songs, artists, albums..."
                  aria-label="Search mobile library"
                  className="w-full min-w-0 bg-transparent text-sm text-white placeholder-zinc-500 outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear search"
                    className="p-1 text-zinc-400"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 overflow-x-auto">
                {(
                  [
                    { id: "all", label: "All Songs" },
                    { id: "downloaded", label: "Downloaded" },
                    { id: "liked", label: "Liked" },
                  ] as Array<{ id: LibraryFilterChip; label: string }>
                ).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setFilterChip(chip.id)}
                    className={`min-h-[36px] shrink-0 rounded-full px-3.5 text-xs font-bold transition-colors ${
                      filterChip === chip.id
                        ? "bg-white text-black"
                        : "bg-white/8 text-zinc-300"
                    }`}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredTracks.length === 0 ? (
              <div className="mt-8 rounded-2xl border border-white/10 bg-[#14151A] p-6 text-center">
                <Disc3 className="mx-auto mb-3 h-10 w-10 text-zinc-500" />
                <p className="text-base font-bold text-white">
                  {library.tracks.length === 0
                    ? "Your offline library is empty"
                    : "No matching tracks"}
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                  {library.tracks.length === 0
                    ? "Pair with StudioFlow Desktop to sync your original-quality tracks, syllable lyrics, and chords for offline playback."
                    : "Try clearing your search or switching filters."}
                </p>
                {library.tracks.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("sync")}
                    className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white px-5 text-xs font-bold text-black"
                  >
                    <CloudDownload className="h-4 w-4" />
                    <span>Connect to Laptop</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                {filteredTracks.map((track, idx) => {
                  const isCurrent = currentTrack?.id === track.id;
                  const thumb = coverUrls[track.id];
                  return (
                    <button
                      key={track.id}
                      type="button"
                      onClick={() => playFromList(filteredTracks, idx)}
                      className={`flex min-h-[60px] w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors active:bg-white/10 ${
                        isCurrent ? "bg-white/10" : "hover:bg-white/[0.04]"
                      }`}
                    >
                      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-white/8">
                        {thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={thumb}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center">
                            <Disc3 className="h-5 w-5 text-zinc-500" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p
                          className={`truncate text-sm font-bold ${
                            isCurrent ? "text-sky-400" : "text-white"
                          }`}
                        >
                          {track.title}
                        </p>
                        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-400">
                          {track.is_downloaded && (
                            <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                          )}
                          <span className="truncate">{track.artist}</span>
                        </div>
                      </div>
                      {track.is_liked && (
                        <Heart className="h-4 w-4 shrink-0 fill-emerald-400 text-emerald-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === "playlists" && (
          <div className="px-4 pb-6 pt-2">
            {selectedPlaylist ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedPlaylistId(null)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-white/8 px-3.5 text-xs font-bold text-white"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    <span>All Playlists</span>
                  </button>

                  {selectedPlaylistTracks.length > 0 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShuffle(true);
                          const startIdx = Math.floor(
                            Math.random() * selectedPlaylistTracks.length
                          );
                          playFromList(selectedPlaylistTracks, startIdx);
                        }}
                        className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white"
                        aria-label="Shuffle playlist"
                      >
                        <Shuffle className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => playFromList(selectedPlaylistTracks, 0)}
                        className="flex h-10 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-black"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        <span>Play</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  {selectedPlaylistTracks.map((track, idx) => {
                    const isCurrent = currentTrack?.id === track.id;
                    const thumb = coverUrls[track.id];
                    return (
                      <button
                        key={track.id}
                        type="button"
                        onClick={() => playFromList(selectedPlaylistTracks, idx)}
                        className={`flex min-h-[58px] w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left ${
                          isCurrent ? "bg-white/10" : "active:bg-white/10"
                        }`}
                      >
                        <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-white/8">
                          {thumb ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={thumb}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center">
                              <Disc3 className="h-5 w-5 text-zinc-500" />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`truncate text-sm font-bold ${
                              isCurrent ? "text-sky-400" : "text-white"
                            }`}
                          >
                            {track.title}
                          </p>
                          <p className="truncate text-xs text-zinc-400">
                            {track.artist}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : library.playlists.length === 0 ? (
              <div className="mt-8 rounded-2xl border border-white/10 bg-[#14151A] p-6 text-center">
                <ListMusic className="mx-auto mb-3 h-10 w-10 text-zinc-500" />
                <p className="text-base font-bold text-white">No playlists synced yet</p>
                <p className="mt-1 text-xs text-zinc-400">
                  Playlists created on StudioFlow Desktop sync automatically with their exact track order.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {library.playlists.map((pl) => {
                  const firstCover = pl.track_ids
                    .map((id) => coverUrls[id])
                    .find(Boolean);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => setSelectedPlaylistId(pl.id)}
                      className="flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#14151A] p-3 text-left active:scale-[0.98]"
                    >
                      <div className="aspect-square w-full overflow-hidden rounded-xl bg-white/8">
                        {firstCover ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={firstCover}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center">
                            <ListMusic className="h-9 w-9 text-zinc-500" />
                          </div>
                        )}
                      </div>
                      <p className="mt-2.5 truncate text-sm font-bold text-white">
                        {pl.name}
                      </p>
                      <p className="text-xs text-zinc-400">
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

        {activeTab === "sync" && (
          <MobileSyncTab
            pairing={pairing}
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
            onDeleteTrackAudio={handleDeleteTrackAudio}
            onClearAllAudio={handleClearAllAudio}
          />
        )}
      </main>

      {/* Floating Mini-Player Bar (swipe left/right to skip, tap to open Full Sheet) */}
      {currentTrack && (
        <div
          data-mobile-mini-player="true"
          onClick={() => setSheetOpen(true)}
          onTouchStart={(e) => {
            miniSwipeStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (miniSwipeStartX.current === null) return;
            const dx = (e.changedTouches[0]?.clientX ?? 0) - miniSwipeStartX.current;
            miniSwipeStartX.current = null;
            if (Math.abs(dx) > 55) {
              if (dx < 0) handleNext();
              else handlePrev();
            }
          }}
          className="mx-3 mb-2 shrink-0 cursor-pointer overflow-hidden rounded-2xl border border-white/12 bg-[#1A1C24]/95 shadow-2xl backdrop-blur-md"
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
              <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-white/10">
                {coverUrls[currentTrack.id] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={coverUrls[currentTrack.id]}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center">
                    <Disc3 className="h-5 w-5 text-zinc-400" />
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-bold text-white">
                  {currentTrack.title}
                </p>
                <p className="truncate text-[11px] text-zinc-400">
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
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white active:bg-white/10"
            >
              {isPlaying ? (
                <Pause className="h-5 w-5 fill-current" />
              ) : (
                <Play className="ml-0.5 h-5 w-5 fill-current" />
              )}
            </button>
          </div>
          <div className="h-0.5 w-full bg-white/10">
            <div
              className="h-full bg-sky-400 transition-all duration-150"
              style={{ width: `${miniProgressPct}%` }}
            />
          </div>
        </div>
      )}

      {/* 3-Tab Bottom Navigation Bar */}
      <nav
        aria-label="Mobile Navigation"
        data-mobile-bottom-nav="true"
        className="grid shrink-0 grid-cols-3 border-t border-white/10 bg-[#0E0F13]/95 backdrop-blur-lg"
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
              }}
              className={`flex min-h-[56px] flex-col items-center justify-center gap-1 transition-colors ${
                active ? "text-white" : "text-zinc-500"
              }`}
            >
              <Icon className="h-5 w-5" />
              <span className="text-[11px] font-semibold">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Full-Screen Now Playing Sheet */}
      {currentTrack && (
        <MobileNowPlayingSheet
          open={sheetOpen}
          track={currentTrack}
          coverUrl={coverUrls[currentTrack.id] ?? null}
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
        />
      )}
    </div>
  );
}
