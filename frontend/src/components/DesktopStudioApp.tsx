"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  ArrowLeft,
  Clock3,
  Disc3,
  HardDrive,
  Heart,
  Library,
  Link2,
  ListPlus,
  ListStart,
  Music2,
  Pause,
  Pencil,
  Play,
  Shuffle,
  Tag,
  Trash2,
  UploadCloud,
  WifiOff,
  X,
  Youtube,
} from "lucide-react";
import { api, getCoverUrl, resolveApiUrl } from "@/lib/api";
import { formatTime, isSupportedAudioFile } from "@/lib/format";
import type {
  ArtistSummary,
  DesktopUpdateStatus,
  GenreSummary,
  Job,
  Playlist,
  SheetInstrument,
  Track,
} from "@/types/studioflow";
import { usePlayerCore } from "@/context/PlayerContext";
import { useToast } from "@/context/ToastContext";
import { TopBar, WorkspaceSection } from "@/components/TopBar";
import { ActiveView, LibraryFilter, Sidebar } from "@/components/Sidebar";
import { TrackList } from "@/components/TrackList";
import { ArtistsView, getArtistInitials } from "@/components/ArtistsView";
import { PlaylistsView } from "@/components/PlaylistsView";
import { GenresView } from "@/components/GenresView";
import { PlaylistMosaicCover } from "@/components/PlaylistMosaicCover";
import { ResizeSplitter } from "@/components/ResizeSplitter";
import { UploadDropzone } from "@/components/UploadDropzone";
import { RightPanel, RightPanelTab } from "@/components/RightPanel";
import { PlayerBar } from "@/components/PlayerBar";
import { LyricsView } from "@/components/LyricsView";
import { ChordsView } from "@/components/ChordsView";
import { CombinedChordsLyricsView } from "@/components/CombinedChordsLyricsView";
import { ToastContainer } from "@/components/ToastContainer";
import { Tooltip } from "@/components/Tooltip";

// Code-split heavy views and on-demand modals so initial bundle stays lean & fast
const SettingsView = dynamic(
  () => import("@/components/SettingsView").then((m) => m.SettingsView),
  { ssr: false }
);
const StemsView = dynamic(
  () => import("@/components/StemsView").then((m) => m.StemsView),
  { ssr: false }
);
const SheetMusicView = dynamic(
  () => import("@/components/SheetMusicView").then((m) => m.SheetMusicView),
  { ssr: false }
);
const FullscreenPlayer = dynamic(
  () => import("@/components/FullscreenPlayer").then((m) => m.FullscreenPlayer),
  { ssr: false }
);
const EditMetadataModal = dynamic(
  () =>
    import("@/components/EditMetadataModal").then((m) => m.EditMetadataModal),
  { ssr: false }
);
const ImportUrlModal = dynamic(
  () => import("@/components/ImportUrlModal").then((m) => m.ImportUrlModal),
  { ssr: false }
);
const PlaylistModal = dynamic(
  () => import("@/components/PlaylistModal").then((m) => m.PlaylistModal),
  { ssr: false }
);
const ConnectPhoneModal = dynamic(
  () =>
    import("@/components/ConnectPhoneModal").then((m) => m.ConnectPhoneModal),
  { ssr: false }
);

const DEFAULT_LEFT_WIDTH = 280;
const MIN_LEFT_WIDTH = 200;
const MAX_LEFT_WIDTH = 420;

const DEFAULT_RIGHT_WIDTH = 320;
const MIN_RIGHT_WIDTH = 260;
const MAX_RIGHT_WIDTH = 460;

const MIN_CENTER_WIDTH = 400;
const COLLAPSED_LEFT_WIDTH = 76;

const LEFT_WIDTH_KEY = "studioflow-left-width";
const RIGHT_WIDTH_KEY = "studioflow-right-width";

function isActiveJob(job: Job): boolean {
  return (
    job.status === "queued" ||
    job.status === "downloading" ||
    job.status === "processing" ||
    job.status === "running"
  );
}

function normalizeArtistKeyClient(name: string): string {
  const cleaned = name.trim().replace(/\s+/g, " ");
  return (cleaned || "Unknown Artist").toLowerCase();
}

function getViewScopeKey(view: ActiveView): string {
  switch (view.type) {
    case "artist":
      return `artist:${view.artistKey}`;
    case "playlist":
      return `playlist:${view.playlistId}`;
    case "genre":
      return `genre:${view.genreName.toLowerCase()}`;
    default:
      return view.type;
  }
}

function resolveHeroCoverUrl(
  activeView: ActiveView,
  activeArtistSummary: ArtistSummary | null,
  displayedTracks: Track[],
  currentTrack: Track | null
): string | null {
  switch (activeView.type) {
    // Genre & Mood views NEVER display track artwork or currentTrack cover
    case "genre":
    case "genres":
    case "liked":
    case "playlist":
    case "playlists":
    case "artists":
    case "settings":
      return null;
    case "artist": {
      if (displayedTracks.length === 0) return null;
      if (activeArtistSummary?.cover_url) {
        return resolveApiUrl(activeArtistSummary.cover_url);
      }
      const firstArtistCover = displayedTracks.find((t) => t.cover_url);
      return firstArtistCover ? getCoverUrl(firstArtistCover) : null;
    }
    case "library": {
      if (displayedTracks.length === 0) return null;
      if (
        currentTrack &&
        displayedTracks.some((t) => t.id === currentTrack.id)
      ) {
        const url = getCoverUrl(currentTrack);
        if (url) return url;
      }
      const withCover = displayedTracks.find((t) => t.cover_url);
      return withCover ? getCoverUrl(withCover) : null;
    }
  }
}

function shouldUseCenterAmbientBackdrop(
  activeView: ActiveView,
  hasToolOverlay: boolean,
  displayedTracks: Track[],
  currentTrack: Track | null
): boolean {
  if (hasToolOverlay) return false;
  switch (activeView.type) {
    // Genre & directory/settings views NEVER inherit currentTrack ambient gradient
    case "genre":
    case "genres":
    case "settings":
    case "artists":
    case "playlists":
      return false;
    case "liked":
    case "playlist":
    case "artist":
    case "library":
      if (!currentTrack || displayedTracks.length === 0) return false;
      return displayedTracks.some((t) => t.id === currentTrack.id);
  }
}

export default function StudioFlowApp() {
  const {
    currentTrack,
    isPlaying,
    shuffle,
    isLyricsOpen,
    setIsLyricsOpen,
    isChordsOpen,
    setIsChordsOpen,
    isStemsOpen,
    setIsStemsOpen,
    isSheetOpen,
    setIsSheetOpen,
    playTrack,
    playNextTracks,
    addToQueueTracks,
    togglePlay,
    toggleShuffle,
    toggleTrackLike,
    syncTrackUpdate,
    removeTrackFromPlayer,
    refreshCurrentLyrics,
    refreshCurrentAnalysis,
    refreshCurrentStems,
    refreshCurrentSheets,
  } = usePlayerCore();
  const { showToast } = useToast();

  const [preferredSheetInstrument, setPreferredSheetInstrument] =
    useState<SheetInstrument | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>({ type: "library" });
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>("all");
  const [tracks, setTracks] = useState<Track[]>([]);
  const [tracksScopeKey, setTracksScopeKey] = useState<string>("library");
  const tracksRequestSeqRef = useRef<number>(0);
  const [artists, setArtists] = useState<ArtistSummary[]>([]);
  const [artistsLoading, setArtistsLoading] = useState<boolean>(true);
  const [genres, setGenres] = useState<GenreSummary[]>([]);
  const [genreLearningStats, setGenreLearningStats] = useState<{
    manualCorrectionCount: number;
    learnedGenresCount: number;
    aiClassifiedCount: number;
  }>({
    manualCorrectionCount: 0,
    learnedGenresCount: 0,
    aiClassifiedCount: 0,
  });
  const [genresLoading, setGenresLoading] = useState<boolean>(true);
  const [triggeringGenreClassify, setTriggeringGenreClassify] =
    useState<boolean>(false);
  const [totalLibraryCount, setTotalLibraryCount] = useState<number>(0);
  const [likedCount, setLikedCount] = useState<number>(0);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [uploading, setUploading] = useState<boolean>(false);
  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [dragOverlay, setDragOverlay] = useState<boolean>(false);
  const [importModalOpen, setImportModalOpen] = useState<boolean>(false);
  const [connectPhoneOpen, setConnectPhoneOpen] = useState<boolean>(false);
  const [playlistModalOpen, setPlaylistModalOpen] = useState<boolean>(false);
  const [editingPlaylist, setEditingPlaylist] = useState<Playlist | null>(null);
  const [pendingTrackForNewPlaylist, setPendingTrackForNewPlaylist] = useState<
    string | null
  >(null);
  const [desktopUpdate, setDesktopUpdate] =
    useState<DesktopUpdateStatus | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] =
    useState<boolean>(false);

  // Column & responsive drawer state
  const [leftCollapsed, setLeftCollapsed] = useState<boolean>(false);
  const [leftWidth, setLeftWidth] = useState<number>(DEFAULT_LEFT_WIDTH);
  const [rightWidth, setRightWidth] = useState<number>(DEFAULT_RIGHT_WIDTH);
  const [isResizing, setIsResizing] = useState<boolean>(false);
  const [mobileLibraryOpen, setMobileLibraryOpen] = useState<boolean>(false);
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(true);
  const [rightPanelTab, setRightPanelTab] =
    useState<RightPanelTab>("now_playing");

  // Sticky compact scrolled header state inside Center Main Panel
  const centerScrollRef = useRef<HTMLDivElement | null>(null);
  const [scrolledPastHero, setScrolledPastHero] = useState<boolean>(false);

  const [jobs, setJobs] = useState<Job[]>([]);
  const knownFinishedJobsRef = useRef<Set<string>>(new Set());
  const jobsBootstrappedRef = useRef<boolean>(false);

  // Hydrate persisted resizable widths from localStorage
  useEffect(() => {
    try {
      const savedLeft = Number(window.localStorage.getItem(LEFT_WIDTH_KEY));
      if (Number.isFinite(savedLeft) && savedLeft >= MIN_LEFT_WIDTH && savedLeft <= MAX_LEFT_WIDTH) {
        setLeftWidth(savedLeft);
      }
      const savedRight = Number(window.localStorage.getItem(RIGHT_WIDTH_KEY));
      if (Number.isFinite(savedRight) && savedRight >= MIN_RIGHT_WIDTH && savedRight <= MAX_RIGHT_WIDTH) {
        setRightWidth(savedRight);
      }
    } catch {
      // Ignore storage failures
    }
  }, []);

  // Responsive breakpoint sync (< 1280px collapses panels cleanly to drawers/overlays)
  useEffect(() => {
    const mqWide = window.matchMedia("(min-width: 1280px)");
    const syncBreakpoint = (isWide: boolean) => {
      if (!isWide) {
        setLeftCollapsed(true);
        setRightPanelOpen(false);
      } else {
        setLeftCollapsed(false);
        setRightPanelOpen(true);
      }
    };

    syncBreakpoint(mqWide.matches);
    const handler = (e: MediaQueryListEvent) => syncBreakpoint(e.matches);
    mqWide.addEventListener("change", handler);
    return () => mqWide.removeEventListener("change", handler);
  }, []);

  // Reset center scroll position & sticky bar state when switching views
  useEffect(() => {
    if (centerScrollRef.current) {
      centerScrollRef.current.scrollTop = 0;
    }
    setScrolledPastHero(false);
    setRenamingActiveGenre(false);
  }, [activeView, isLyricsOpen, isChordsOpen, isStemsOpen, isSheetOpen]);

  const clampLeftWidth = useCallback(
    (candidate: number) => {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
      const rightSpace = rightPanelOpen ? rightWidth + 8 : 0;
      const maxAllowed = Math.min(
        MAX_LEFT_WIDTH,
        Math.max(MIN_LEFT_WIDTH, vw - rightSpace - MIN_CENTER_WIDTH - 24)
      );
      return Math.round(Math.max(MIN_LEFT_WIDTH, Math.min(maxAllowed, candidate)));
    },
    [rightPanelOpen, rightWidth]
  );

  const clampRightWidth = useCallback(
    (candidate: number) => {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
      const leftSpace = (leftCollapsed ? COLLAPSED_LEFT_WIDTH : leftWidth) + 8;
      const maxAllowed = Math.min(
        MAX_RIGHT_WIDTH,
        Math.max(MIN_RIGHT_WIDTH, vw - leftSpace - MIN_CENTER_WIDTH - 24)
      );
      return Math.round(Math.max(MIN_RIGHT_WIDTH, Math.min(maxAllowed, candidate)));
    },
    [leftCollapsed, leftWidth]
  );

  const handleResizeLeft = useCallback(
    (deltaX: number) => {
      setLeftWidth((prev) => {
        const next = clampLeftWidth(prev + deltaX);
        try {
          window.localStorage.setItem(LEFT_WIDTH_KEY, String(next));
        } catch {
          // Non-blocking
        }
        return next;
      });
    },
    [clampLeftWidth]
  );

  const handleResizeRight = useCallback(
    (deltaX: number) => {
      setRightWidth((prev) => {
        const next = clampRightWidth(prev + deltaX);
        try {
          window.localStorage.setItem(RIGHT_WIDTH_KEY, String(next));
        } catch {
          // Non-blocking
        }
        return next;
      });
    },
    [clampRightWidth]
  );

  const resetLeftWidth = useCallback(() => {
    const next = clampLeftWidth(DEFAULT_LEFT_WIDTH);
    setLeftWidth(next);
    try {
      window.localStorage.setItem(LEFT_WIDTH_KEY, String(next));
    } catch {
      // Non-blocking
    }
  }, [clampLeftWidth]);

  const resetRightWidth = useCallback(() => {
    const next = clampRightWidth(DEFAULT_RIGHT_WIDTH);
    setRightWidth(next);
    try {
      window.localStorage.setItem(RIGHT_WIDTH_KEY, String(next));
    } catch {
      // Non-blocking
    }
  }, [clampRightWidth]);

  const activePlaylist = useMemo(() => {
    if (activeView.type !== "playlist") return null;
    return playlists.find((p) => p.id === activeView.playlistId) ?? null;
  }, [activeView, playlists]);

  const activeArtistSummary = useMemo(() => {
    if (activeView.type !== "artist") return null;
    return artists.find((a) => a.key === activeView.artistKey) ?? null;
  }, [activeView, artists]);

  const activeGenreSummary = useMemo(() => {
    if (activeView.type !== "genre") return null;
    const key = activeView.genreName.trim().toLowerCase();
    return genres.find((g) => g.name.trim().toLowerCase() === key) ?? null;
  }, [activeView, genres]);

  const [renamingActiveGenre, setRenamingActiveGenre] = useState(false);
  const [activeGenreRenameValue, setActiveGenreRenameValue] = useState("");

  const availableGenreNames = useMemo(
    () => genres.map((g) => g.name),
    [genres]
  );

  const activeJobsCount = useMemo(
    () => jobs.filter(isActiveJob).length,
    [jobs]
  );

  const activeChordJob = useMemo(() => {
    if (!currentTrack) return null;
    return (
      jobs.find(
        (j) =>
          j.track_id === currentTrack.id &&
          j.job_type === "analyze_chords" &&
          isActiveJob(j)
      ) ?? null
    );
  }, [jobs, currentTrack]);

  const activeLyricsJob = useMemo(() => {
    if (!currentTrack) return null;
    return (
      jobs.find(
        (j) =>
          j.track_id === currentTrack.id &&
          j.job_type === "detect_lyrics" &&
          isActiveJob(j)
      ) ?? null
    );
  }, [jobs, currentTrack]);

  const activeStemsJob = useMemo(() => {
    if (!currentTrack) return null;
    return (
      jobs.find(
        (j) =>
          j.track_id === currentTrack.id &&
          j.job_type === "separate_stems" &&
          isActiveJob(j)
      ) ?? null
    );
  }, [jobs, currentTrack]);

  const activeSheetJob = useMemo(() => {
    if (!currentTrack) return null;
    return (
      jobs.find(
        (j) =>
          j.track_id === currentTrack.id &&
          j.job_type === "generate_sheet" &&
          isActiveJob(j)
      ) ?? null
    );
  }, [jobs, currentTrack]);

  const activeGenreJob = useMemo(
    () =>
      jobs.find((j) => j.job_type === "genre_classify" && isActiveJob(j)) ??
      null,
    [jobs]
  );

  const activeViewScopeKey = useMemo(
    () => getViewScopeKey(activeView),
    [activeView]
  );

  const displayedTracks = useMemo(() => {
    if (tracksScopeKey !== activeViewScopeKey) {
      return [];
    }
    if (
      activeView.type === "library" &&
      (libraryFilter === "upload" ||
        libraryFilter === "youtube" ||
        libraryFilter === "spotify")
    ) {
      return tracks.filter((t) => t.source_type === libraryFilter);
    }
    return tracks;
  }, [activeView.type, activeViewScopeKey, libraryFilter, tracks, tracksScopeKey]);

  const totalDisplayedDuration = useMemo(
    () => displayedTracks.reduce((acc, t) => acc + (t.duration_sec || 0), 0),
    [displayedTracks]
  );

  const heroCoverUrl = useMemo(
    () =>
      resolveHeroCoverUrl(
        activeView,
        activeArtistSummary,
        displayedTracks,
        currentTrack
      ),
    [activeArtistSummary, activeView, currentTrack, displayedTracks]
  );

  const hasToolOverlay =
    isStemsOpen || isSheetOpen || isChordsOpen || isLyricsOpen;

  const useAmbientBackdrop = useMemo(
    () =>
      shouldUseCenterAmbientBackdrop(
        activeView,
        hasToolOverlay,
        displayedTracks,
        currentTrack
      ),
    [activeView, currentTrack, displayedTracks, hasToolOverlay]
  );

  const toggleRightTab = useCallback(
    (tab: RightPanelTab) => {
      setRightPanelOpen((wasOpen) => {
        if (wasOpen && rightPanelTab === tab) {
          return false;
        }
        setRightPanelTab(tab);
        return true;
      });
    },
    [rightPanelTab]
  );

  const fetchPlaylists = useCallback(async () => {
    try {
      const data = await api.listPlaylists();
      setPlaylists(data);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to load playlists.",
        "error"
      );
    }
  }, [showToast]);

  const fetchArtists = useCallback(async () => {
    setArtistsLoading(true);
    try {
      const data = await api.listArtists();
      setArtists(data);
    } catch {
      // Non-blocking
    } finally {
      setArtistsLoading(false);
    }
  }, []);

  const fetchGenres = useCallback(async () => {
    setGenresLoading(true);
    try {
      const data = await api.listGenres();
      setGenres(data.genres);
      setGenreLearningStats({
        manualCorrectionCount: data.manual_correction_count,
        learnedGenresCount: data.learned_genres_count,
        aiClassifiedCount: data.ai_classified_count,
      });
    } catch {
      // Non-blocking
    } finally {
      setGenresLoading(false);
    }
  }, []);

  const fetchTracks = useCallback(async () => {
    if (
      activeView.type === "settings" ||
      activeView.type === "artists" ||
      activeView.type === "playlists" ||
      activeView.type === "genres"
    ) {
      return;
    }
    const scopeKey = getViewScopeKey(activeView);
    const reqSeq = ++tracksRequestSeqRef.current;
    setLoading(true);
    try {
      const playlistId =
        activeView.type === "playlist" ? activeView.playlistId : undefined;
      const artist =
        activeView.type === "artist" ? activeView.artistName : undefined;
      const liked = activeView.type === "liked" ? true : undefined;
      const genre =
        activeView.type === "genre" ? activeView.genreName : undefined;
      const data = await api.listTracks({
        q: searchQuery,
        playlistId,
        artist,
        liked,
        genre,
      });
      if (reqSeq !== tracksRequestSeqRef.current) return;
      setTracks(data);
      setTracksScopeKey(scopeKey);
      if (!playlistId && !artist && !liked && !genre && !searchQuery.trim()) {
        setTotalLibraryCount(data.length);
        setLikedCount(data.filter((t) => t.is_liked).length);
      } else if (liked && !searchQuery.trim()) {
        setLikedCount(data.length);
      }
    } catch (err) {
      if (reqSeq !== tracksRequestSeqRef.current) return;
      setTracks([]);
      setTracksScopeKey(scopeKey);
      showToast(
        err instanceof Error ? err.message : "Failed to load tracks.",
        "error"
      );
    } finally {
      if (reqSeq === tracksRequestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [activeView, searchQuery, showToast]);

  const refreshTotalCount = useCallback(async () => {
    try {
      const all = await api.listTracks();
      setTotalLibraryCount(all.length);
      setLikedCount(all.filter((t) => t.is_liked).length);
    } catch {
      // Non-blocking
    }
  }, []);

  const formatJobLabel = useCallback((job: Job): string => {
    if (job.task_label && job.task_label.trim()) return job.task_label.trim();
    switch (job.job_type) {
      case "analyze_chords":
        return "Chord Analysis";
      case "detect_lyrics":
        return "AI Lyrics Sync";
      case "separate_stems":
        return "Stem Separation";
      case "generate_sheet":
        return "Sheet Music";
      case "genre_classify":
        return "Genre Classification";
      case "spotify":
        return "Spotify Import";
      case "youtube":
        return "YouTube Download";
      default:
        return "Background Task";
    }
  }, []);

  const formatJobToast = useCallback(
    (job: Job, outcome: "completed" | "failed" | "canceled"): string => {
      const label = formatJobLabel(job);
      const target = (job.target_title || "").trim();
      const targetSuffix = target ? ` for ${target}` : "";
      const detail = (job.error_message || job.message || "").trim();
      if (outcome === "failed") {
        const cleanDetail = detail && detail.toLowerCase() !== "failed" ? ` — ${detail}` : "";
        return `${label} failed${targetSuffix}${cleanDetail}`;
      }
      if (outcome === "canceled") {
        return `${label} canceled${targetSuffix}.`;
      }
      if (detail && target && detail.toLowerCase().includes(target.toLowerCase())) {
        return detail;
      }
      return `${label} complete${targetSuffix}.`;
    },
    [formatJobLabel]
  );

  const fetchJobs = useCallback(async () => {
    try {
      const data = await api.listJobs();
      setJobs(data);

      if (!jobsBootstrappedRef.current) {
        for (const j of data) {
          if (
            j.status === "completed" ||
            j.status === "failed" ||
            j.status === "canceled"
          ) {
            knownFinishedJobsRef.current.add(j.id);
          }
        }
        jobsBootstrappedRef.current = true;
        return;
      }

      let newlyCompleted = false;
      let newlyStopped = false;
      for (const j of data) {
        if (
          (j.status === "completed" ||
            j.status === "failed" ||
            j.status === "canceled") &&
          !knownFinishedJobsRef.current.has(j.id)
        ) {
          knownFinishedJobsRef.current.add(j.id);
          if (j.status === "completed") {
            newlyCompleted = true;
            showToast(formatJobToast(j, "completed"), "success");
          } else if (j.status === "canceled") {
            newlyStopped = true;
            showToast(formatJobToast(j, "canceled"), "info");
          } else {
            newlyStopped = true;
            showToast(formatJobToast(j, "failed"), "error");
          }
        }
      }

      if (newlyCompleted) {
        await Promise.all([
          fetchTracks(),
          fetchPlaylists(),
          fetchArtists(),
          fetchGenres(),
          refreshTotalCount(),
          refreshCurrentLyrics(),
          refreshCurrentAnalysis(),
          refreshCurrentStems(),
          refreshCurrentSheets(),
        ]);
      } else if (newlyStopped) {
        await Promise.all([
          refreshCurrentLyrics(),
          refreshCurrentAnalysis(),
          refreshCurrentStems(),
          refreshCurrentSheets(),
        ]);
      }
    } catch {
      // Avoid noisy toast spam during background polling
    }
  }, [
    fetchArtists,
    fetchGenres,
    fetchPlaylists,
    fetchTracks,
    formatJobToast,
    refreshCurrentAnalysis,
    refreshCurrentLyrics,
    refreshCurrentSheets,
    refreshCurrentStems,
    refreshTotalCount,
    showToast,
  ]);

  useEffect(() => {
    void fetchPlaylists();
    void fetchArtists();
    void fetchGenres();
    void refreshTotalCount();
    void fetchJobs();
  }, [fetchArtists, fetchGenres, fetchPlaylists, refreshTotalCount, fetchJobs]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.studioflowDesktop) return;
    return window.studioflowDesktop.onUpdateStatus((status) => {
      setDesktopUpdate(status);
      if (status.state === "available" || status.state === "downloaded") {
        setUpdateBannerDismissed(false);
      }
    });
  }, []);

  useEffect(() => {
    const downloadsVisible = rightPanelOpen && rightPanelTab === "downloads";
    if (activeJobsCount === 0 && !downloadsVisible) return;
    const intervalMs = activeJobsCount > 0 ? 1500 : 5000;
    const id = window.setInterval(() => {
      void fetchJobs();
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [activeJobsCount, rightPanelOpen, rightPanelTab, fetchJobs]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchTracks();
    }, searchQuery ? 150 : 0);
    return () => window.clearTimeout(timer);
  }, [fetchTracks, searchQuery]);

  const openArtistByName = useCallback(
    (artistName: string) => {
      const key = normalizeArtistKeyClient(artistName);
      const matched = artists.find((a) => a.key === key);
      setIsLyricsOpen(false);
      setIsChordsOpen(false);
      setIsStemsOpen(false);
      setIsSheetOpen(false);
      setSearchQuery("");
      setActiveView({
        type: "artist",
        artistKey: key,
        artistName: matched?.name ?? (artistName.trim() || "Unknown Artist"),
      });
    },
    [artists, setIsChordsOpen, setIsLyricsOpen, setIsSheetOpen, setIsStemsOpen]
  );

  const openGenreByName = useCallback(
    (genreName: string) => {
      setIsLyricsOpen(false);
      setIsChordsOpen(false);
      setIsStemsOpen(false);
      setIsSheetOpen(false);
      setSearchQuery("");
      setActiveView({ type: "genre", genreName });
    },
    [setIsChordsOpen, setIsLyricsOpen, setIsSheetOpen, setIsStemsOpen]
  );

  const handlePlayArtist = useCallback(
    async (artist: ArtistSummary) => {
      try {
        const artistTracks = await api.listTracks({ artist: artist.name });
        if (artistTracks.length > 0) {
          playTrack(artistTracks[0], artistTracks, artist.name);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to play artist tracks.",
          "error"
        );
      }
    },
    [playTrack, showToast]
  );

  const handleQueueArtist = useCallback(
    async (artist: ArtistSummary, mode: "next" | "end") => {
      try {
        const artistTracks = await api.listTracks({ artist: artist.name });
        if (artistTracks.length === 0) {
          showToast(`No tracks found for ${artist.name}.`, "info");
          return;
        }
        if (mode === "next") {
          playNextTracks(artistTracks, artist.name);
        } else {
          addToQueueTracks(artistTracks, artist.name);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to queue artist tracks.",
          "error"
        );
      }
    },
    [playNextTracks, addToQueueTracks, showToast]
  );

  const handlePlayPlaylist = useCallback(
    async (playlist: Playlist) => {
      try {
        const detail = await api.getPlaylistDetail(playlist.id);
        if (detail.tracks.length > 0) {
          playTrack(detail.tracks[0], detail.tracks, detail.name);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to play playlist.",
          "error"
        );
      }
    },
    [playTrack, showToast]
  );

  const handleQueuePlaylist = useCallback(
    async (playlist: Playlist, mode: "next" | "end") => {
      try {
        const detail = await api.getPlaylistDetail(playlist.id);
        if (detail.tracks.length === 0) {
          showToast(`Playlist "${playlist.name}" is empty.`, "info");
          return;
        }
        if (mode === "next") {
          playNextTracks(detail.tracks, detail.name);
        } else {
          addToQueueTracks(detail.tracks, detail.name);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to queue playlist.",
          "error"
        );
      }
    },
    [playNextTracks, addToQueueTracks, showToast]
  );

  const handlePlayGenre = useCallback(
    async (genreName: string) => {
      try {
        const genreTracks = await api.listTracks({ genre: genreName });
        if (genreTracks.length > 0) {
          playTrack(genreTracks[0], genreTracks, genreName);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to play genre.",
          "error"
        );
      }
    },
    [playTrack, showToast]
  );

  const handleQueueGenre = useCallback(
    async (genreName: string, mode: "next" | "end") => {
      try {
        const genreTracks = await api.listTracks({ genre: genreName });
        if (genreTracks.length === 0) {
          showToast(`No tracks found in ${genreName}.`, "info");
          return;
        }
        if (mode === "next") {
          playNextTracks(genreTracks, genreName);
        } else {
          addToQueueTracks(genreTracks, genreName);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to queue genre.",
          "error"
        );
      }
    },
    [playNextTracks, addToQueueTracks, showToast]
  );

  const handleAutoClassifyGenres = useCallback(
    async (force = false) => {
      if (triggeringGenreClassify || activeGenreJob) return;
      setTriggeringGenreClassify(true);
      try {
        const res = await api.classifyLibraryGenres(force);
        showToast(res.message, "info");
        await fetchJobs();
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : "Failed to start offline genre classification.",
          "error"
        );
      } finally {
        setTriggeringGenreClassify(false);
      }
    },
    [activeGenreJob, fetchJobs, showToast, triggeringGenreClassify]
  );

  const handleToggleLike = useCallback(
    async (trackId: string) => {
      const res = await toggleTrackLike(trackId);
      if (!res) return;
      setTracks((prev) => {
        if (activeView.type === "liked" && !res.is_liked) {
          return prev.filter((t) => t.id !== trackId);
        }
        return prev.map((t) =>
          t.id === trackId
            ? { ...t, is_liked: res.is_liked, liked_at: res.liked_at }
            : t
        );
      });
      setLikedCount((prev) => Math.max(0, prev + (res.is_liked ? 1 : -1)));
    },
    [activeView.type, toggleTrackLike]
  );

  const handleSelectWorkspace = useCallback(
    (section: WorkspaceSection) => {
      setIsLyricsOpen(false);
      setIsChordsOpen(false);
      setIsStemsOpen(false);
      setIsSheetOpen(false);
      if (section === "library") {
        setLibraryFilter("all");
        setActiveView({ type: "library" });
      } else if (section === "artists") {
        setLibraryFilter("artists");
        setActiveView({ type: "artists" });
      } else if (section === "playlists") {
        setLibraryFilter("playlists");
        setActiveView({ type: "playlists" });
      }
    },
    [setIsChordsOpen, setIsLyricsOpen, setIsSheetOpen, setIsStemsOpen]
  );

  const handleImportUrl = async (url: string) => {
    try {
      const res = await api.startDownload(url);
      showToast(res.message, "info");
      setRightPanelTab("downloads");
      setRightPanelOpen(true);
      await fetchJobs();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to queue download.",
        "error"
      );
      throw err;
    }
  };

  const handleClearFinishedJobs = async () => {
    try {
      await api.clearFinishedJobs();
      await fetchJobs();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to clear jobs.",
        "error"
      );
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      const existing = jobs.find((j) => j.id === jobId);
      knownFinishedJobsRef.current.add(jobId);
      const updated = await api.cancelJob(jobId);
      setJobs((prev) => prev.map((j) => (j.id === jobId ? updated : j)));
      const label = formatJobLabel(updated || existing || ({ id: jobId, job_type: "unknown" } as Job));
      const target = (updated?.target_title || existing?.target_title || "").trim();
      showToast(
        `${label} canceled${target ? ` for ${target}` : ""}.`,
        "info"
      );
      await Promise.all([
        fetchJobs(),
        refreshCurrentAnalysis(),
        refreshCurrentLyrics(),
        refreshCurrentStems(),
        refreshCurrentSheets(),
      ]);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to cancel task.",
        "error"
      );
    }
  };

  const handleRetryJob = async (jobId: string) => {
    try {
      knownFinishedJobsRef.current.delete(jobId);
      const res = await api.retryJob(jobId);
      showToast(res.message || "Retrying task...", "info");
      await Promise.all([
        fetchJobs(),
        refreshCurrentAnalysis(),
        refreshCurrentLyrics(),
        refreshCurrentStems(),
        refreshCurrentSheets(),
      ]);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to retry task.",
        "error"
      );
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      await api.deleteJob(jobId);
      knownFinishedJobsRef.current.delete(jobId);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to dismiss job.",
        "error"
      );
    }
  };

  const handlePlayTrackById = async (trackId: string) => {
    const existing = tracks.find((t) => t.id === trackId);
    if (existing) {
      playTrack(existing, tracks, currentViewTitle);
      return;
    }
    try {
      const track = await api.getTrack(trackId);
      playTrack(track, [track], track.title);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Track not found.", "error");
    }
  };

  const handleUploadFiles = async (files: File[]) => {
    setUploading(true);
    try {
      const res = await api.uploadTracks(files);
      if (res.uploaded.length > 0) {
        if (activeView.type === "playlist") {
          for (const t of res.uploaded) {
            await api.addTrackToPlaylist(activeView.playlistId, t.id);
          }
        }
        showToast(
          res.uploaded.length === 1
            ? `Uploaded "${res.uploaded[0].title}".`
            : `Uploaded ${res.uploaded.length} tracks.`,
          "success"
        );
      }
      if (res.skipped_duplicates && res.skipped_duplicates.length > 0) {
        showToast(
          res.skipped_duplicates.length === 1
            ? res.skipped_duplicates[0].message ||
                `Already in your library: ${res.skipped_duplicates[0].title}`
            : `Skipped ${res.skipped_duplicates.length} duplicate tracks already in your library.`,
          "info"
        );
      }
      if (res.errors.length > 0) {
        showToast(res.errors[0].error, "error");
      }
      await Promise.all([
        fetchTracks(),
        fetchPlaylists(),
        fetchArtists(),
        fetchGenres(),
        refreshTotalCount(),
      ]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Upload failed.", "error");
    } finally {
      setUploading(false);
    }
  };

  const handleSaveMetadata = async (
    trackId: string,
    payload: { title: string; artist: string; album: string; genre?: string }
  ) => {
    try {
      const updated = await api.updateTrack(trackId, payload);
      setTracks((prev) => {
        if (
          activeView.type === "genre" &&
          (updated.genre ?? "").trim().toLowerCase() !==
            activeView.genreName.trim().toLowerCase()
        ) {
          return prev.filter((t) => t.id !== updated.id);
        }
        return prev.map((t) => (t.id === updated.id ? updated : t));
      });
      syncTrackUpdate(updated);
      await Promise.all([fetchArtists(), fetchGenres()]);
      showToast("Track metadata updated.", "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to update metadata.",
        "error"
      );
      throw err;
    }
  };

  const handleMoveTrackGenre = useCallback(
    async (track: Track, targetGenre: string) => {
      const cleaned = targetGenre.trim();
      if (!cleaned) return;

      const optimisticTrack: Track = {
        ...track,
        genre: cleaned,
        genre_confidence: 1.0,
        genre_source: "manual",
      };

      setTracks((prev) => {
        if (
          activeView.type === "genre" &&
          cleaned.toLowerCase() !== activeView.genreName.trim().toLowerCase()
        ) {
          return prev.filter((t) => t.id !== track.id);
        }
        return prev.map((t) => (t.id === track.id ? optimisticTrack : t));
      });
      syncTrackUpdate(optimisticTrack);

      try {
        const updated = await api.updateTrack(track.id, { genre: cleaned });
        const finalGenre = updated.genre ?? cleaned;
        setTracks((prev) => {
          if (
            activeView.type === "genre" &&
            finalGenre.toLowerCase() !==
              activeView.genreName.trim().toLowerCase()
          ) {
            return prev.filter((t) => t.id !== updated.id);
          }
          return prev.map((t) => (t.id === updated.id ? updated : t));
        });
        syncTrackUpdate(updated);
        showToast(`Moved to ${finalGenre} — AI will learn from this`, "success");
        await fetchGenres();
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to move track genre.",
          "error"
        );
        await Promise.all([fetchTracks(), fetchGenres()]);
      }
    },
    [activeView, fetchGenres, fetchTracks, showToast, syncTrackUpdate]
  );

  const handleCreateGenre = useCallback(
    async (name: string) => {
      try {
        const created = await api.createGenre(name);
        await fetchGenres();
        showToast(`Added genre "${created.name}".`, "success");
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to create genre.",
          "error"
        );
        throw err;
      }
    },
    [fetchGenres, showToast]
  );

  const handleRenameGenre = useCallback(
    async (genreId: string, newName: string) => {
      try {
        const res = await api.renameGenre(genreId, newName);
        if (
          activeView.type === "genre" &&
          activeView.genreName.trim().toLowerCase() ===
            res.previous_name.trim().toLowerCase()
        ) {
          setActiveView({ type: "genre", genreName: res.genre.name });
        }
        setTracks((prev) =>
          prev.map((t) =>
            (t.genre ?? "").trim().toLowerCase() ===
            res.previous_name.trim().toLowerCase()
              ? { ...t, genre: res.genre.name }
              : t
          )
        );
        if (
          currentTrack &&
          (currentTrack.genre ?? "").trim().toLowerCase() ===
            res.previous_name.trim().toLowerCase()
        ) {
          syncTrackUpdate({ ...currentTrack, genre: res.genre.name });
        }
        await fetchGenres();
        showToast(`Renamed genre to "${res.genre.name}".`, "success");
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to rename genre.",
          "error"
        );
        throw err;
      }
    },
    [activeView, currentTrack, fetchGenres, showToast, syncTrackUpdate]
  );

  const handleDeleteGenre = useCallback(
    async (genreId: string, genreName: string) => {
      const confirmed = window.confirm(
        `Remove genre "${genreName}" from your list? Your audio files will remain in your Library and any songs in this genre will become unclassified.`
      );
      if (!confirmed) return;
      try {
        await api.deleteGenre(genreId);
        if (
          activeView.type === "genre" &&
          activeView.genreName.trim().toLowerCase() ===
            genreName.trim().toLowerCase()
        ) {
          setActiveView({ type: "genres" });
        }
        setTracks((prev) =>
          prev.map((t) =>
            (t.genre ?? "").trim().toLowerCase() ===
            genreName.trim().toLowerCase()
              ? {
                  ...t,
                  genre: null,
                  genre_confidence: null,
                  genre_source: null,
                }
              : t
          )
        );
        if (
          currentTrack &&
          (currentTrack.genre ?? "").trim().toLowerCase() ===
            genreName.trim().toLowerCase()
        ) {
          syncTrackUpdate({
            ...currentTrack,
            genre: null,
            genre_confidence: null,
            genre_source: null,
          });
        }
        await fetchGenres();
        showToast(`Removed genre "${genreName}".`, "info");
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to remove genre.",
          "error"
        );
      }
    },
    [activeView, currentTrack, fetchGenres, showToast, syncTrackUpdate]
  );

  const handleDeleteTrack = async (track: Track) => {
    const confirmed = window.confirm(
      `Delete "${track.title}" from your local library? This removes the local audio file.`
    );
    if (!confirmed) return;
    try {
      await api.deleteTrack(track.id);
      removeTrackFromPlayer(track.id);
      setTracks((prev) => prev.filter((t) => t.id !== track.id));
      showToast(`Deleted "${track.title}".`, "info");
      await Promise.all([
        fetchPlaylists(),
        fetchArtists(),
        fetchGenres(),
        refreshTotalCount(),
      ]);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to delete track.",
        "error"
      );
    }
  };

  const openCreatePlaylistModal = useCallback((initialTrackId?: string) => {
    setEditingPlaylist(null);
    setPendingTrackForNewPlaylist(initialTrackId ?? null);
    setPlaylistModalOpen(true);
  }, []);

  const openEditPlaylistModal = useCallback((pl: Playlist) => {
    setPendingTrackForNewPlaylist(null);
    setEditingPlaylist(pl);
    setPlaylistModalOpen(true);
  }, []);

  const handleSubmitPlaylistModal = async (payload: {
    name: string;
    description: string;
  }) => {
    try {
      if (editingPlaylist) {
        const updated = await api.updatePlaylist(editingPlaylist.id, payload);
        setPlaylists((prev) =>
          prev.map((p) => (p.id === editingPlaylist.id ? updated : p))
        );
        showToast(`Updated playlist "${updated.name}".`, "success");
      } else {
        const created = await api.createPlaylist(
          payload.name,
          payload.description
        );
        if (pendingTrackForNewPlaylist) {
          await api.addTrackToPlaylist(created.id, pendingTrackForNewPlaylist);
          await fetchPlaylists();
          showToast(
            `Created playlist "${created.name}" and added track.`,
            "success"
          );
        } else {
          setPlaylists((prev) => [...prev, created]);
          showToast(`Created playlist "${created.name}".`, "success");
        }
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to save playlist.",
        "error"
      );
      throw err;
    } finally {
      setPendingTrackForNewPlaylist(null);
    }
  };

  const handleDeletePlaylist = async (playlistId: string) => {
    const target = playlists.find((p) => p.id === playlistId);
    const confirmed = window.confirm(
      `Delete playlist "${target?.name ?? "this playlist"}"? Your audio files will remain in the Library.`
    );
    if (!confirmed) return;
    try {
      await api.deletePlaylist(playlistId);
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      if (activeView.type === "playlist" && activeView.playlistId === playlistId) {
        setActiveView({ type: "library" });
      }
      showToast("Playlist deleted.", "info");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to delete playlist.",
        "error"
      );
    }
  };

  const handleAddToPlaylist = async (playlistId: string, trackId: string) => {
    try {
      const res = await api.addTrackToPlaylist(playlistId, trackId);
      const pl = playlists.find((p) => p.id === playlistId);
      if (res.status === "already_in_playlist") {
        showToast(`Track is already in "${pl?.name ?? "playlist"}".`, "info");
      } else {
        showToast(`Added to "${pl?.name ?? "playlist"}".`, "success");
        await fetchPlaylists();
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to add to playlist.",
        "error"
      );
    }
  };

  const handleRemoveFromPlaylist = async (trackId: string) => {
    if (activeView.type !== "playlist") return;
    try {
      await api.removeTrackFromPlaylist(activeView.playlistId, trackId);
      setTracks((prev) => prev.filter((t) => t.id !== trackId));
      await fetchPlaylists();
      showToast("Removed from playlist.", "info");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to remove track.",
        "error"
      );
    }
  };

  const handleMovePlaylistTrack = async (
    index: number,
    direction: "up" | "down"
  ) => {
    if (activeView.type !== "playlist") return;
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= tracks.length) return;

    const nextTracks = [...tracks];
    const [moved] = nextTracks.splice(index, 1);
    nextTracks.splice(swapIndex, 0, moved);
    setTracks(nextTracks);

    try {
      await api.reorderPlaylist(
        activeView.playlistId,
        nextTracks.map((t) => t.id)
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to reorder playlist.",
        "error"
      );
      await fetchTracks();
    }
  };

  const handleMainDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOverlay(false);
    const dropped = Array.from(e.dataTransfer.files).filter(isSupportedAudioFile);
    if (dropped.length > 0) {
      await handleUploadFiles(dropped);
    }
  };

  const isPlayingCurrentList =
    isPlaying &&
    currentTrack !== null &&
    displayedTracks.some((t) => t.id === currentTrack.id);

  const handleHeroPlayClick = () => {
    if (displayedTracks.length === 0) return;
    if (isPlayingCurrentList) {
      togglePlay();
    } else if (
      currentTrack &&
      displayedTracks.some((t) => t.id === currentTrack.id)
    ) {
      togglePlay();
    } else {
      playTrack(displayedTracks[0], displayedTracks, currentViewTitle);
    }
  };

  const filterLabel =
    libraryFilter === "upload"
      ? "Local Uploads"
      : libraryFilter === "youtube"
        ? "YouTube Imports"
        : libraryFilter === "spotify"
          ? "Spotify Imports"
          : null;

  const activeWorkspaceSection: WorkspaceSection | null =
    isLyricsOpen || isChordsOpen || isStemsOpen || isSheetOpen
      ? null
      : activeView.type === "library" ||
          activeView.type === "liked" ||
          activeView.type === "genres" ||
          activeView.type === "genre"
        ? "library"
        : activeView.type === "artists" || activeView.type === "artist"
          ? "artists"
          : activeView.type === "playlists" || activeView.type === "playlist"
            ? "playlists"
            : null;

  const isSourceFilterActive =
    activeView.type === "library" &&
    (libraryFilter === "spotify" ||
      libraryFilter === "youtube" ||
      libraryFilter === "upload");

  const currentViewTitle =
    activeView.type === "artist"
      ? activeView.artistName
      : activeView.type === "liked"
        ? "Liked Songs"
        : activeView.type === "genre"
          ? activeView.genreName
          : activePlaylist
            ? activePlaylist.name
            : libraryFilter === "spotify"
              ? "Spotify"
              : libraryFilter === "youtube"
                ? "YouTube"
                : libraryFilter === "upload"
                  ? "Local Files"
                  : "All Tracks";

  const currentViewCategory =
    activeView.type === "artist"
      ? "Artist"
      : activeView.type === "liked"
        ? "Favorites"
        : activeView.type === "genre"
          ? "Genre & Mood"
          : activePlaylist
            ? "Playlist"
            : libraryFilter === "spotify" || libraryFilter === "youtube"
              ? "Imported Source"
              : libraryFilter === "upload"
                ? "Local Storage"
                : "Offline Library";

  return (
    <div className="flex h-screen w-full max-w-full flex-col overflow-hidden bg-[var(--bg-base)] text-[var(--text-primary)]">
      <ToastContainer />

      {/* Distinct StudioFlow Top Bar */}
      <TopBar
        activeSection={activeWorkspaceSection}
        isSettingsActive={
          activeView.type === "settings" &&
          !isLyricsOpen &&
          !isChordsOpen &&
          !isStemsOpen &&
          !isSheetOpen
        }
        isDownloadsActive={rightPanelOpen && rightPanelTab === "downloads"}
        activeJobsCount={activeJobsCount}
        searchQuery={searchQuery}
        uploading={uploading}
        onSearchChange={(q) => {
          setSearchQuery(q);
          if (q.trim()) {
            setIsLyricsOpen(false);
            setIsChordsOpen(false);
            setIsStemsOpen(false);
            setIsSheetOpen(false);
            if (activeView.type === "settings") {
              setActiveView({ type: "library" });
            }
          }
        }}
        onSelectWorkspace={handleSelectWorkspace}
        onGoSettings={() => {
          setIsLyricsOpen(false);
          setIsChordsOpen(false);
          setIsStemsOpen(false);
          setIsSheetOpen(false);
          setActiveView({ type: "settings" });
        }}
        onOpenImportModal={() => setImportModalOpen(true)}
        onOpenConnectPhone={() => setConnectPhoneOpen(true)}
        onToggleDownloads={() => toggleRightTab("downloads")}
        onOpenMobileLibrary={() => setMobileLibraryOpen(true)}
        onUploadFiles={handleUploadFiles}
      />

      {/* Calm Dismissible Desktop Update Bar (Electron packaged builds only) */}
      {desktopUpdate &&
        !updateBannerDismissed &&
        (desktopUpdate.state === "available" ||
          desktopUpdate.state === "downloading" ||
          desktopUpdate.state === "downloaded") && (
          <div className="mx-2 mb-1.5 flex items-center justify-between gap-3 rounded-xl border border-[var(--border-panel)] bg-[var(--bg-elevated)] px-4 py-2 text-xs text-[var(--text-primary)]">
            <span className="truncate tabular-nums">
              {desktopUpdate.state === "downloaded"
                ? `StudioFlow v${desktopUpdate.availableVersion ?? "update"} is ready to install.`
                : desktopUpdate.state === "downloading"
                  ? `Downloading StudioFlow v${desktopUpdate.availableVersion ?? "update"} (${Math.round(desktopUpdate.percent ?? 0)}%)...`
                  : `StudioFlow v${desktopUpdate.availableVersion ?? "new"} is available (differential patch).`}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {desktopUpdate.state === "available" && (
                <button
                  type="button"
                  onClick={() => void window.studioflowDesktop?.downloadUpdate()}
                  className="rounded-full bg-[var(--pill-primary-bg)] px-3 py-1 text-xs font-semibold text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90"
                >
                  Download Update
                </button>
              )}
              {desktopUpdate.state === "downloaded" && (
                <button
                  type="button"
                  onClick={() => void window.studioflowDesktop?.installUpdate()}
                  className="rounded-full bg-[var(--pill-primary-bg)] px-3 py-1 text-xs font-semibold text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90"
                >
                  Restart to Update
                </button>
              )}
              <button
                type="button"
                aria-label="Dismiss update notification"
                onClick={() => setUpdateBannerDismissed(true)}
                className="rounded-full p-1 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* 3-Pane Resizable Floating Studio Shell */}
      <div className="flex min-h-0 flex-1 gap-2 overflow-hidden px-2 pb-1.5 xl:gap-0">
        {/* Left Floating Panel — Your Library */}
        <Sidebar
          activeView={activeView}
          libraryFilter={libraryFilter}
          onSelectView={(view) => {
            setIsLyricsOpen(false);
            setIsChordsOpen(false);
            setIsStemsOpen(false);
            setIsSheetOpen(false);
            setActiveView(view);
            setSearchQuery("");
          }}
          onSelectFilter={(filter) => {
            setIsLyricsOpen(false);
            setIsChordsOpen(false);
            setIsStemsOpen(false);
            setIsSheetOpen(false);
            setLibraryFilter(filter);
          }}
          playlists={playlists}
          artists={artists}
          genres={genres}
          totalTracks={totalLibraryCount}
          likedCount={likedCount}
          collapsed={leftCollapsed}
          desktopWidth={leftWidth}
          isResizing={isResizing}
          mobileOpen={mobileLibraryOpen}
          onToggleCollapse={() => setLeftCollapsed((prev) => !prev)}
          onCloseMobile={() => setMobileLibraryOpen(false)}
          onOpenCreatePlaylist={() => openCreatePlaylistModal()}
          onEditPlaylist={openEditPlaylistModal}
          onDeletePlaylist={handleDeletePlaylist}
        />

        {/* Draggable Left Splitter (desktop only when sidebar is expanded; static 8px spacer when collapsed) */}
        {leftCollapsed ? (
          <div className="hidden w-2 shrink-0 xl:block" />
        ) : (
          <ResizeSplitter
            side="left"
            label="Resize library sidebar"
            onResizeDelta={handleResizeLeft}
            onReset={resetLeftWidth}
            onDragStateChange={setIsResizing}
          />
        )}

        {/* Center Main Panel (Clean Neutral Studio Surface; Adaptive Gradient ONLY when playing from active collection) */}
        <main
          className={`${
            useAmbientBackdrop ? "adaptive-surface " : ""
          }marble-panel relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-panel)] shadow-[var(--panel-shadow)]`}
          style={
            useAmbientBackdrop
              ? {
                  background:
                    "linear-gradient(180deg, var(--ambient-accent) 0%, var(--ambient-dominant) 28%, var(--bg-panel) 62%)",
                }
              : {
                  backgroundImage: "none",
                  backgroundColor: "var(--bg-panel)",
                }
          }
          onDragOver={(e) => {
            if (activeView.type === "settings") return;
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setDragOverlay(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) {
              setDragOverlay(false);
            }
          }}
          onDrop={handleMainDrop}
        >
          {/* Full-Area Drag & Drop Upload Overlay */}
          {dragOverlay && (
            <div className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[var(--accent-text)] bg-[var(--bg-glass-strong)] backdrop-blur-sm">
              <UploadCloud className="mb-2 h-10 w-10 text-[var(--accent-text)]" />
              <p className="text-sm font-bold text-[var(--text-primary)]">
                Drop audio files to add to{" "}
                {activePlaylist ? `"${activePlaylist.name}"` : "Your Library"}
              </p>
            </div>
          )}

          {isStemsOpen ? (
            <StemsView
              activeJob={activeStemsJob}
              onJobQueued={() => void fetchJobs()}
              onClose={() => setIsStemsOpen(false)}
              onOpenSheetForInstrument={(inst) => {
                setPreferredSheetInstrument(inst);
                setIsStemsOpen(false);
                setIsSheetOpen(true);
              }}
            />
          ) : isSheetOpen ? (
            <SheetMusicView
              activeJob={activeSheetJob}
              preferredInstrument={preferredSheetInstrument}
              onJobQueued={() => void fetchJobs()}
              onClose={() => setIsSheetOpen(false)}
            />
          ) : isChordsOpen && isLyricsOpen ? (
            <CombinedChordsLyricsView
              variant="panel"
              activeChordJob={activeChordJob}
              activeLyricsJob={activeLyricsJob}
              onJobQueued={() => void fetchJobs()}
              onCloseChords={() => setIsChordsOpen(false)}
              onCloseLyrics={() => setIsLyricsOpen(false)}
            />
          ) : isChordsOpen ? (
            <ChordsView
              variant="panel"
              activeJob={activeChordJob}
              onJobQueued={() => void fetchJobs()}
              onClose={() => setIsChordsOpen(false)}
            />
          ) : isLyricsOpen ? (
            <LyricsView
              variant="panel"
              activeJob={activeLyricsJob}
              onJobQueued={() => void fetchJobs()}
              onClose={() => setIsLyricsOpen(false)}
            />
          ) : activeView.type === "settings" ? (
            <div className="mb-scroll min-h-0 flex-1 overflow-y-auto">
              <SettingsView
                onOpenConnectPhone={() => setConnectPhoneOpen(true)}
                onLibraryFolderChanged={() => {
                  setActiveView({ type: "library" });
                  void Promise.all([
                    fetchTracks(),
                    fetchPlaylists(),
                    fetchArtists(),
                    fetchGenres(),
                    refreshTotalCount(),
                    fetchJobs(),
                  ]);
                }}
                onLibraryMutated={() => {
                  void Promise.all([
                    fetchTracks(),
                    fetchPlaylists(),
                    fetchArtists(),
                    fetchGenres(),
                    refreshTotalCount(),
                  ]);
                }}
              />
            </div>
          ) : activeView.type === "artists" ? (
            <div className="mb-scroll min-h-0 flex-1 overflow-y-auto">
              <ArtistsView
                artists={artists}
                loading={artistsLoading}
                searchQuery={searchQuery}
                onSelectArtist={(artist) => {
                  setSearchQuery("");
                  setActiveView({
                    type: "artist",
                    artistKey: artist.key,
                    artistName: artist.name,
                  });
                }}
                onPlayArtist={(artist) => void handlePlayArtist(artist)}
                onPlayNextArtist={(artist) =>
                  void handleQueueArtist(artist, "next")
                }
                onAddArtistToQueue={(artist) =>
                  void handleQueueArtist(artist, "end")
                }
              />
            </div>
          ) : activeView.type === "playlists" ? (
            <div className="mb-scroll min-h-0 flex-1 overflow-y-auto">
              <PlaylistsView
                playlists={playlists}
                searchQuery={searchQuery}
                onSelectPlaylist={(playlistId) => {
                  setSearchQuery("");
                  setActiveView({ type: "playlist", playlistId });
                }}
                onPlayPlaylist={(pl) => void handlePlayPlaylist(pl)}
                onPlayNextPlaylist={(pl) =>
                  void handleQueuePlaylist(pl, "next")
                }
                onAddPlaylistToQueue={(pl) =>
                  void handleQueuePlaylist(pl, "end")
                }
                onCreatePlaylist={() => openCreatePlaylistModal()}
                onEditPlaylist={openEditPlaylistModal}
                onDeletePlaylist={(id) => void handleDeletePlaylist(id)}
              />
            </div>
          ) : activeView.type === "genres" ? (
            <div className="mb-scroll min-h-0 flex-1 overflow-y-auto">
              <GenresView
                genres={genres}
                loading={genresLoading}
                searchQuery={searchQuery}
                manualCorrectionCount={genreLearningStats.manualCorrectionCount}
                aiClassifiedCount={genreLearningStats.aiClassifiedCount}
                activeGenreJob={activeGenreJob}
                triggeringClassify={triggeringGenreClassify}
                onSelectGenre={(genreName) => {
                  setSearchQuery("");
                  setActiveView({ type: "genre", genreName });
                }}
                onPlayGenre={(genreName) => void handlePlayGenre(genreName)}
                onPlayNextGenre={(genreName) =>
                  void handleQueueGenre(genreName, "next")
                }
                onAddGenreToQueue={(genreName) =>
                  void handleQueueGenre(genreName, "end")
                }
                onAutoClassify={(force) => void handleAutoClassifyGenres(force)}
                onCreateGenre={handleCreateGenre}
                onRenameGenre={handleRenameGenre}
                onDeleteGenre={handleDeleteGenre}
              />
            </div>
          ) : (
            <div
              ref={centerScrollRef}
              onScroll={(e) => {
                const top = e.currentTarget.scrollTop;
                setScrolledPastHero(top > 180);
              }}
              className="mb-scroll min-h-0 flex-1 overflow-y-auto"
            >
              {/* Sticky Compact Scrolled Header (reveals smoothly once Hero scrolls out of view) */}
              <div
                aria-hidden={!scrolledPastHero}
                className={`sticky top-0 z-20 -mb-14 flex h-14 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] px-5 backdrop-blur-md transition-all duration-200 sm:px-7 ${
                  scrolledPastHero
                    ? "pointer-events-auto opacity-100"
                    : "pointer-events-none opacity-0"
                }`}
                style={
                  useAmbientBackdrop
                    ? {
                        background:
                          "linear-gradient(90deg, var(--ambient-accent) 0%, var(--ambient-dominant) 55%, var(--bg-glass-strong) 100%)",
                      }
                    : {
                        backgroundImage: "none",
                        backgroundColor: "var(--bg-glass-strong)",
                      }
                }
              >
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    disabled={displayedTracks.length === 0}
                    onClick={handleHeroPlayClick}
                    aria-label={isPlayingCurrentList ? "Pause" : "Play all"}
                    className="adaptive-accent flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--accent-border)] shadow-md transition-transform hover:scale-105 disabled:opacity-40"
                  >
                    {isPlayingCurrentList ? (
                      <Pause className="h-4 w-4 fill-current" />
                    ) : (
                      <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                    )}
                  </button>
                  <h2 className="truncate text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                    {currentViewTitle}
                  </h2>
                </div>
                <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-secondary)]">
                  {displayedTracks.length}{" "}
                  {displayedTracks.length === 1 ? "song" : "songs"}
                </span>
              </div>

              {/* Distinct StudioFlow Hero Header */}
              <div className="px-5 pb-6 pt-6 sm:px-7 sm:pt-8">
                {isSourceFilterActive && (
                  <button
                    type="button"
                    onClick={() => setLibraryFilter("all")}
                    className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    All Tracks
                  </button>
                )}
                {activeView.type === "artist" && (
                  <button
                    type="button"
                    onClick={() => setActiveView({ type: "artists" })}
                    className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    All Artists
                  </button>
                )}
                {activeView.type === "playlist" && (
                  <button
                    type="button"
                    onClick={() => setActiveView({ type: "playlists" })}
                    className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    All Playlists
                  </button>
                )}
                {activeView.type === "genre" && (
                  <button
                    type="button"
                    onClick={() => setActiveView({ type: "genres" })}
                    className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    All Genres
                  </button>
                )}

                <div className="flex flex-col gap-5 sm:flex-row sm:items-end">
                  {/* Framed Artwork / Mosaic / Liked / Restrained Genre Icon / Circular Artist Avatar */}
                  {activeView.type === "genre" ? (
                    <div
                      data-hero-kind="genre"
                      className="flex h-36 w-36 shrink-0 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] shadow-sm sm:h-44 sm:w-44"
                    >
                      <Tag className="h-14 w-14 stroke-[1.75]" />
                    </div>
                  ) : activeView.type === "playlist" ? (
                    <PlaylistMosaicCover
                      coverUrls={
                        displayedTracks.length > 0
                          ? (activePlaylist?.cover_urls ?? [])
                          : []
                      }
                      playlistId={activePlaylist?.id ?? activeView.playlistId}
                      name={activePlaylist?.name ?? "Playlist"}
                      trackCount={displayedTracks.length}
                      className="h-36 w-36 rounded-2xl shadow-[0_16px_38px_rgba(0,0,0,0.28)] sm:h-44 sm:w-44"
                      iconClassName="h-16 w-16"
                    />
                  ) : activeView.type === "liked" ? (
                    <div
                      data-hero-kind="liked"
                      className="flex h-36 w-36 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-gradient-to-br from-rose-500/85 to-rose-900/90 text-white shadow-[0_16px_38px_rgba(0,0,0,0.28)] sm:h-44 sm:w-44"
                    >
                      <Heart className="h-16 w-16 fill-current" />
                    </div>
                  ) : (
                    <div
                      data-hero-kind={isSourceFilterActive ? `source-${libraryFilter}` : activeView.type}
                      className={`flex h-36 w-36 shrink-0 items-center justify-center overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[0_16px_38px_rgba(0,0,0,0.28)] sm:h-44 sm:w-44 ${
                        activeView.type === "artist"
                          ? "rounded-full"
                          : "rounded-2xl"
                      }`}
                    >
                      {heroCoverUrl ? (
                        <img
                          src={heroCoverUrl}
                          alt={currentViewTitle}
                          className="h-full w-full object-cover"
                        />
                      ) : activeView.type === "artist" ? (
                        <div className="adaptive-accent flex h-full w-full items-center justify-center text-4xl font-bold">
                          {getArtistInitials(activeView.artistName)}
                        </div>
                      ) : isSourceFilterActive ? (
                        <div className="flex h-full w-full items-center justify-center bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                          {libraryFilter === "youtube" ? (
                            <Youtube className="h-14 w-14 stroke-[1.75]" />
                          ) : libraryFilter === "spotify" ? (
                            <Disc3 className="h-14 w-14 stroke-[1.75]" />
                          ) : (
                            <HardDrive className="h-14 w-14 stroke-[1.75]" />
                          )}
                        </div>
                      ) : (
                        <div className="adaptive-accent flex h-full w-full items-center justify-center">
                          <Library className="h-16 w-16" />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Hero Typography & Translucent Studio Metadata Chips */}
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                      {currentViewCategory}
                    </p>
                    <h1 className="mt-1 truncate text-3xl font-bold tracking-[-0.02em] text-[var(--text-primary)] sm:text-5xl">
                      {currentViewTitle}
                    </h1>
                    {activePlaylist?.description && (
                      <p className="mt-1.5 max-w-2xl text-sm text-[var(--text-secondary)]">
                        {activePlaylist.description}
                      </p>
                    )}

                    {/* Studio Translucent Metadata Chips */}
                    <div className="mt-3.5 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-xs font-semibold tabular-nums text-[var(--text-primary)] backdrop-blur-md">
                        <Music2 className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                        {displayedTracks.length}{" "}
                        {displayedTracks.length === 1 ? "song" : "songs"}
                      </span>

                      {totalDisplayedDuration > 0 && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-xs font-semibold tabular-nums text-[var(--text-secondary)] backdrop-blur-md">
                          <Clock3 className="h-3.5 w-3.5" />
                          {formatTime(totalDisplayedDuration)}
                        </span>
                      )}

                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-xs font-semibold text-[var(--accent-text)] backdrop-blur-md">
                        <WifiOff className="h-3 w-3" />
                        Offline Ready
                      </span>

                      {searchQuery.trim() && (
                        <span className="inline-flex items-center rounded-full border border-[var(--accent-ring)] bg-[var(--bg-glass)] px-3 py-1 text-xs font-semibold text-[var(--accent-text)]">
                          Filtered: &ldquo;{searchQuery.trim()}&rdquo;
                        </span>
                      )}
                    </div>

                    {/* Studio Action Row: Pill-Shaped Deep Blue Marble "Play All" + Shuffle + Filter Chip */}
                    <div className="mt-5 flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        disabled={displayedTracks.length === 0}
                        onClick={handleHeroPlayClick}
                        className="adaptive-accent inline-flex items-center gap-2 rounded-full border border-[var(--accent-border)] px-5 py-2.5 text-sm font-bold shadow-[0_10px_24px_rgba(0,0,0,0.22)] transition-transform hover:scale-[1.03] disabled:opacity-40 disabled:hover:scale-100"
                      >
                        {isPlayingCurrentList ? (
                          <>
                            <Pause className="h-4 w-4 fill-current" />
                            <span>Pause</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-4 w-4 translate-x-[0.5px] fill-current" />
                            <span>Play All</span>
                          </>
                        )}
                      </button>

                      <Tooltip
                        content={shuffle ? "Disable shuffle" : "Enable shuffle"}
                      >
                        <button
                          type="button"
                          onClick={toggleShuffle}
                          aria-label="Toggle shuffle"
                          className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-semibold backdrop-blur-md transition-colors ${
                            shuffle
                              ? "border-[var(--accent-ring)] bg-[var(--bg-glass-strong)] text-[var(--accent-text)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-glass)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Shuffle className="h-3.5 w-3.5" />
                          <span>Shuffle</span>
                        </button>
                      </Tooltip>

                      <Tooltip
                        content={`Play all ${displayedTracks.length} songs next`}
                      >
                        <button
                          type="button"
                          disabled={displayedTracks.length === 0}
                          data-desktop-hero-play-next="true"
                          onClick={() =>
                            playNextTracks(displayedTracks, currentViewTitle)
                          }
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-2.5 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        >
                          <ListStart className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                          <span>Play Next</span>
                        </button>
                      </Tooltip>

                      <Tooltip
                        content={`Add all ${displayedTracks.length} songs to queue`}
                      >
                        <button
                          type="button"
                          disabled={displayedTracks.length === 0}
                          data-desktop-hero-add-queue="true"
                          onClick={() =>
                            addToQueueTracks(displayedTracks, currentViewTitle)
                          }
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-2.5 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        >
                          <ListPlus className="h-3.5 w-3.5" />
                          <span>Add to Queue</span>
                        </button>
                      </Tooltip>

                      {activePlaylist && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditPlaylistModal(activePlaylist)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-2.5 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>Edit Details</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeletePlaylist(activePlaylist.id)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-2.5 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:border-red-500/35 hover:bg-red-500/15 hover:text-red-500"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Delete</span>
                          </button>
                        </>
                      )}

                      {activeView.type === "genre" && activeGenreSummary?.id && (
                        <>
                          {renamingActiveGenre ? (
                            <form
                              onSubmit={async (e) => {
                                e.preventDefault();
                                const next = activeGenreRenameValue.trim();
                                if (!next) return;
                                await handleRenameGenre(
                                  activeGenreSummary.id!,
                                  next
                                );
                                setRenamingActiveGenre(false);
                              }}
                              className="inline-flex items-center gap-1.5"
                            >
                              <input
                                type="text"
                                autoFocus
                                maxLength={100}
                                value={activeGenreRenameValue}
                                onChange={(e) =>
                                  setActiveGenreRenameValue(e.target.value)
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    setRenamingActiveGenre(false);
                                  }
                                }}
                                className="w-44 select-text rounded-full border border-[var(--accent-text)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] outline-none"
                              />
                              <button
                                type="submit"
                                className="rounded-full bg-[var(--pill-primary-bg)] px-3 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)]"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingActiveGenre(false)}
                                className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              >
                                Cancel
                              </button>
                            </form>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveGenreRenameValue(activeGenreSummary.name);
                                setRenamingActiveGenre(true);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>Rename</span>
                            </button>
                          )}
                          {genres.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDeleteGenre(
                                  activeGenreSummary.id!,
                                  activeGenreSummary.name
                                )
                              }
                              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] backdrop-blur-md transition-colors hover:border-red-500/35 hover:bg-red-500/15 hover:text-red-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Remove</span>
                            </button>
                          )}
                        </>
                      )}

                    </div>
                  </div>
                </div>
              </div>

              {/* Track List or Empty State */}
              <div className="px-4 pb-8 sm:px-6">
                {loading || tracksScopeKey !== activeViewScopeKey ? (
                  <div className="flex h-40 items-center justify-center text-sm text-[var(--text-secondary)]">
                    Loading your local library...
                  </div>
                ) : displayedTracks.length === 0 ? (
                  searchQuery.trim() || filterLabel ? (
                    <div className="flex h-48 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 text-center backdrop-blur-md">
                      <p className="text-base font-bold text-[var(--text-primary)]">
                        No matching tracks found
                      </p>
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">
                        Try adjusting your search or clearing the active filter.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery("");
                          setLibraryFilter("all");
                        }}
                        className="mt-4 rounded-full bg-[var(--pill-primary-bg)] px-4 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)] hover:scale-105"
                      >
                        Reset filters
                      </button>
                    </div>
                  ) : activeView.type === "liked" ? (
                    <div className="flex h-52 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 text-center backdrop-blur-md">
                      <Heart className="mb-3 h-9 w-9 text-[var(--text-subdued)]" />
                      <p className="text-base font-bold text-[var(--text-primary)]">
                        No liked songs yet
                      </p>
                      <p className="mt-1 max-w-sm text-xs text-[var(--text-secondary)]">
                        Click the Heart icon on any song in your library, Player
                        Bar, or Now Playing panel to save your favorites here.
                      </p>
                      <button
                        type="button"
                        onClick={() => setActiveView({ type: "library" })}
                        className="mt-4 rounded-full bg-[var(--pill-primary-bg)] px-4 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)]"
                      >
                        Browse All Tracks
                      </button>
                    </div>
                  ) : activeView.type === "genre" ? (
                    <div className="flex h-48 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 text-center backdrop-blur-md">
                      <p className="text-base font-bold text-[var(--text-primary)]">
                        No tracks in this genre
                      </p>
                      <button
                        type="button"
                        onClick={() => setActiveView({ type: "genres" })}
                        className="mt-4 rounded-full bg-[var(--pill-primary-bg)] px-4 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)]"
                      >
                        Back to Genres
                      </button>
                    </div>
                  ) : activePlaylist ? (
                    <div className="flex h-52 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 text-center backdrop-blur-md">
                      <p className="text-base font-bold text-[var(--text-primary)]">
                        This playlist is empty
                      </p>
                      <p className="mt-1 max-w-sm text-xs text-[var(--text-secondary)]">
                        Add tracks from All Tracks using the + icon on any song,
                        or drag audio files directly here.
                      </p>
                    </div>
                  ) : activeView.type === "artist" ? (
                    <div className="flex h-48 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 text-center backdrop-blur-md">
                      <p className="text-base font-bold text-[var(--text-primary)]">
                        No tracks for this artist
                      </p>
                      <button
                        type="button"
                        onClick={() => setActiveView({ type: "artists" })}
                        className="mt-4 rounded-full bg-[var(--pill-primary-bg)] px-4 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)]"
                      >
                        Back to Artists
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <UploadDropzone
                        uploading={uploading}
                        onUploadFiles={handleUploadFiles}
                      />
                      <div className="flex items-center justify-center">
                        <button
                          type="button"
                          onClick={() => setImportModalOpen(true)}
                          className="inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-5 py-2.5 text-xs font-bold text-[var(--text-primary)] transition-all hover:scale-105 hover:bg-[var(--bg-hover)]"
                        >
                          <Link2 className="h-4 w-4 text-[var(--accent-text)]" />
                          Or import from a YouTube / Spotify URL
                        </button>
                      </div>
                    </div>
                  )
                ) : (
                  <TrackList
                    tracks={displayedTracks}
                    playlists={playlists}
                    genres={genres}
                    contextLabel={currentViewTitle}
                    activePlaylistId={
                      activeView.type === "playlist"
                        ? activeView.playlistId
                        : undefined
                    }
                    isGenreView={activeView.type === "genre"}
                    stickyHeaderOffsetClass="top-14"
                    isScrolled={scrolledPastHero}
                    onSelectArtist={openArtistByName}
                    onSelectGenre={openGenreByName}
                    onMoveTrackGenre={handleMoveTrackGenre}
                    onToggleLike={(trackId) => void handleToggleLike(trackId)}
                    onEditTrack={(track) => setEditingTrack(track)}
                    onDeleteTrack={handleDeleteTrack}
                    onAddToPlaylist={handleAddToPlaylist}
                    onOpenCreatePlaylist={(trackId) =>
                      openCreatePlaylistModal(trackId)
                    }
                    onRemoveFromPlaylist={
                      activeView.type === "playlist"
                        ? handleRemoveFromPlaylist
                        : undefined
                    }
                    onMoveTrack={
                      activeView.type === "playlist"
                        ? handleMovePlaylistTrack
                        : undefined
                    }
                  />
                )}
              </div>
            </div>
          )}
        </main>

        {/* Draggable Right Splitter (desktop only when right panel is open) */}
        {rightPanelOpen && (
          <ResizeSplitter
            side="right"
            label="Resize now playing panel"
            onResizeDelta={handleResizeRight}
            onReset={resetRightWidth}
            onDragStateChange={setIsResizing}
          />
        )}

        {/* Unified Toggleable Right Panel (Now Playing + Lyrics Preview / Queue / Downloads) */}
        <RightPanel
          open={rightPanelOpen}
          activeTab={rightPanelTab}
          desktopWidth={rightWidth}
          isResizing={isResizing}
          jobs={jobs}
          activeJobsCount={activeJobsCount}
          playlists={playlists}
          genres={genres}
          onSelectTab={setRightPanelTab}
          onClose={() => setRightPanelOpen(false)}
          onEditTrack={(track) => setEditingTrack(track)}
          onSelectArtist={openArtistByName}
          onSelectGenre={openGenreByName}
          onMoveTrackGenre={handleMoveTrackGenre}
          onToggleLike={(trackId) => void handleToggleLike(trackId)}
          onAddToPlaylist={handleAddToPlaylist}
          onOpenCreatePlaylist={(trackId) => openCreatePlaylistModal(trackId)}
          onClearFinishedJobs={handleClearFinishedJobs}
          onCancelJob={handleCancelJob}
          onRetryJob={handleRetryJob}
          onDeleteJob={handleDeleteJob}
          onPlayTrackById={handlePlayTrackById}
        />
      </div>

      {/* Floating Docked Playback Bar + Expandable WaveSurfer Drawer */}
      <PlayerBar
        rightPanelOpen={rightPanelOpen}
        rightPanelTab={rightPanelTab}
        activeJobsCount={activeJobsCount}
        onToggleRightTab={toggleRightTab}
        onToggleLike={(trackId) => void handleToggleLike(trackId)}
        onSelectArtist={openArtistByName}
      />

      {/* Full-Screen Expand Now Playing + Split Chords & Lyrics Overlay */}
      <FullscreenPlayer
        activeChordJob={activeChordJob}
        activeLyricsJob={activeLyricsJob}
        onJobQueued={() => void fetchJobs()}
      />

      {/* Modals */}
      <EditMetadataModal
        track={editingTrack}
        availableGenres={availableGenreNames}
        onClose={() => setEditingTrack(null)}
        onSave={handleSaveMetadata}
      />

      <ImportUrlModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onSubmitUrl={handleImportUrl}
      />

      <ConnectPhoneModal
        open={connectPhoneOpen}
        onClose={() => setConnectPhoneOpen(false)}
      />

      <PlaylistModal
        open={playlistModalOpen}
        editingPlaylist={editingPlaylist}
        onClose={() => {
          setPlaylistModalOpen(false);
          setEditingPlaylist(null);
          setPendingTrackForNewPlaylist(null);
        }}
        onSubmit={handleSubmitPlaylistModal}
      />
    </div>
  );
}
