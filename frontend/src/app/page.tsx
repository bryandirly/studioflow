"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Clock3,
  Library,
  Link2,
  ListMusic,
  Music2,
  Pause,
  Play,
  Shuffle,
  UploadCloud,
  WifiOff,
  X,
} from "lucide-react";
import { api, getCoverUrl, resolveApiUrl } from "@/lib/api";
import { formatTime, isSupportedAudioFile } from "@/lib/format";
import type {
  ArtistSummary,
  Job,
  Playlist,
  SheetInstrument,
  Track,
} from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { useToast } from "@/context/ToastContext";
import { TopBar, WorkspaceSection } from "@/components/TopBar";
import { ActiveView, LibraryFilter, Sidebar } from "@/components/Sidebar";
import { TrackList } from "@/components/TrackList";
import { ArtistsView, getArtistInitials } from "@/components/ArtistsView";
import { ResizeSplitter } from "@/components/ResizeSplitter";
import { UploadDropzone } from "@/components/UploadDropzone";
import { EditMetadataModal } from "@/components/EditMetadataModal";
import { ImportUrlModal } from "@/components/ImportUrlModal";
import { RightPanel, RightPanelTab } from "@/components/RightPanel";
import { SettingsView } from "@/components/SettingsView";
import { PlayerBar } from "@/components/PlayerBar";
import { FullscreenPlayer } from "@/components/FullscreenPlayer";
import { LyricsView } from "@/components/LyricsView";
import { ChordsView } from "@/components/ChordsView";
import { CombinedChordsLyricsView } from "@/components/CombinedChordsLyricsView";
import { StemsView } from "@/components/StemsView";
import { SheetMusicView } from "@/components/SheetMusicView";
import { ToastContainer } from "@/components/ToastContainer";
import { Tooltip } from "@/components/Tooltip";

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
    togglePlay,
    toggleShuffle,
    syncTrackUpdate,
    removeTrackFromPlayer,
    refreshCurrentLyrics,
    refreshCurrentAnalysis,
    refreshCurrentStems,
    refreshCurrentSheets,
  } = usePlayer();
  const { showToast } = useToast();

  const [preferredSheetInstrument, setPreferredSheetInstrument] =
    useState<SheetInstrument | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>({ type: "library" });
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>("all");
  const [tracks, setTracks] = useState<Track[]>([]);
  const [artists, setArtists] = useState<ArtistSummary[]>([]);
  const [artistsLoading, setArtistsLoading] = useState<boolean>(true);
  const [totalLibraryCount, setTotalLibraryCount] = useState<number>(0);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [uploading, setUploading] = useState<boolean>(false);
  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [dragOverlay, setDragOverlay] = useState<boolean>(false);
  const [importModalOpen, setImportModalOpen] = useState<boolean>(false);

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

  const displayedTracks = useMemo(() => {
    if (
      activeView.type === "library" &&
      (libraryFilter === "upload" ||
        libraryFilter === "youtube" ||
        libraryFilter === "spotify")
    ) {
      return tracks.filter((t) => t.source_type === libraryFilter);
    }
    return tracks;
  }, [activeView.type, libraryFilter, tracks]);

  const totalDisplayedDuration = useMemo(
    () => displayedTracks.reduce((acc, t) => acc + (t.duration_sec || 0), 0),
    [displayedTracks]
  );

  const heroCoverUrl = useMemo(() => {
    if (activeView.type === "artist") {
      if (activeArtistSummary?.cover_url) {
        return resolveApiUrl(activeArtistSummary.cover_url);
      }
      const firstCover = displayedTracks.find((t) => t.cover_url);
      return firstCover ? getCoverUrl(firstCover) : null;
    }
    if (currentTrack) {
      const url = getCoverUrl(currentTrack);
      if (url) return url;
    }
    const withCover = displayedTracks.find((t) => t.cover_url);
    return withCover ? getCoverUrl(withCover) : null;
  }, [activeArtistSummary, activeView.type, currentTrack, displayedTracks]);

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

  const fetchTracks = useCallback(async () => {
    if (activeView.type === "settings" || activeView.type === "artists") return;
    setLoading(true);
    try {
      const playlistId =
        activeView.type === "playlist" ? activeView.playlistId : undefined;
      const artist =
        activeView.type === "artist" ? activeView.artistName : undefined;
      const data = await api.listTracks({
        q: searchQuery,
        playlistId,
        artist,
      });
      setTracks(data);
      if (!playlistId && !artist && !searchQuery.trim()) {
        setTotalLibraryCount(data.length);
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to load tracks.",
        "error"
      );
    } finally {
      setLoading(false);
    }
  }, [activeView, searchQuery, showToast]);

  const refreshTotalCount = useCallback(async () => {
    try {
      const all = await api.listTracks();
      setTotalLibraryCount(all.length);
    } catch {
      // Non-blocking
    }
  }, []);

  const fetchJobs = useCallback(async () => {
    try {
      const data = await api.listJobs();
      setJobs(data);

      if (!jobsBootstrappedRef.current) {
        for (const j of data) {
          if (j.status === "completed" || j.status === "failed") {
            knownFinishedJobsRef.current.add(j.id);
          }
        }
        jobsBootstrappedRef.current = true;
        return;
      }

      let newlyCompleted = false;
      for (const j of data) {
        if (
          (j.status === "completed" || j.status === "failed") &&
          !knownFinishedJobsRef.current.has(j.id)
        ) {
          knownFinishedJobsRef.current.add(j.id);
          if (j.status === "completed") {
            newlyCompleted = true;
            showToast(j.message || "Download completed.", "success");
          } else {
            showToast(j.message || "Download failed.", "error");
          }
        }
      }

      if (newlyCompleted) {
        await Promise.all([
          fetchTracks(),
          fetchPlaylists(),
          fetchArtists(),
          refreshTotalCount(),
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
    fetchPlaylists,
    fetchTracks,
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
    void refreshTotalCount();
    void fetchJobs();
  }, [fetchArtists, fetchPlaylists, refreshTotalCount, fetchJobs]);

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
        setLeftCollapsed(false);
        if (playlists.length > 0) {
          setActiveView({ type: "playlist", playlistId: playlists[0].id });
        } else {
          setActiveView({ type: "library" });
        }
      }
    },
    [playlists, setIsChordsOpen, setIsLyricsOpen, setIsSheetOpen, setIsStemsOpen]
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

  const handleDeleteJob = async (jobId: string) => {
    try {
      await api.deleteJob(jobId);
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
      if (res.errors.length > 0) {
        showToast(res.errors[0].error, "error");
      }
      await Promise.all([
        fetchTracks(),
        fetchPlaylists(),
        fetchArtists(),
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
    payload: { title: string; artist: string; album: string }
  ) => {
    try {
      const updated = await api.updateTrack(trackId, payload);
      setTracks((prev) =>
        prev.map((t) => (t.id === updated.id ? updated : t))
      );
      syncTrackUpdate(updated);
      await fetchArtists();
      showToast("Track metadata updated.", "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to update metadata.",
        "error"
      );
      throw err;
    }
  };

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
      await Promise.all([fetchPlaylists(), fetchArtists(), refreshTotalCount()]);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to delete track.",
        "error"
      );
    }
  };

  const handleCreatePlaylist = async (name: string) => {
    try {
      const created = await api.createPlaylist(name);
      setPlaylists((prev) => [...prev, created]);
      showToast(`Created playlist "${created.name}".`, "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to create playlist.",
        "error"
      );
      throw err;
    }
  };

  const handleRenamePlaylist = async (playlistId: string, name: string) => {
    try {
      const updated = await api.renamePlaylist(playlistId, name);
      setPlaylists((prev) =>
        prev.map((p) => (p.id === playlistId ? updated : p))
      );
      showToast(`Renamed playlist to "${updated.name}".`, "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to rename playlist.",
        "error"
      );
      throw err;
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
      : activeView.type === "library"
        ? "library"
        : activeView.type === "artists" || activeView.type === "artist"
          ? "artists"
          : activeView.type === "playlist"
            ? "playlists"
            : null;

  const currentViewTitle =
    activeView.type === "artist"
      ? activeView.artistName
      : activePlaylist
        ? activePlaylist.name
        : "All Tracks";

  const currentViewCategory =
    activeView.type === "artist"
      ? "Artist"
      : activePlaylist
        ? "Playlist"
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
        onToggleDownloads={() => toggleRightTab("downloads")}
        onOpenMobileLibrary={() => setMobileLibraryOpen(true)}
        onUploadFiles={handleUploadFiles}
      />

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
          totalTracks={totalLibraryCount}
          collapsed={leftCollapsed}
          desktopWidth={leftWidth}
          isResizing={isResizing}
          mobileOpen={mobileLibraryOpen}
          onToggleCollapse={() => setLeftCollapsed((prev) => !prev)}
          onCloseMobile={() => setMobileLibraryOpen(false)}
          onCreatePlaylist={handleCreatePlaylist}
          onRenamePlaylist={handleRenamePlaylist}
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

        {/* Center Main Panel (Marble Surface + Light-Safe/Dark Adaptive Album-Art Gradient) */}
        <main
          className="adaptive-surface marble-panel relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-panel)] shadow-[var(--panel-shadow)]"
          style={{
            background:
              "linear-gradient(180deg, var(--ambient-accent) 0%, var(--ambient-dominant) 28%, var(--bg-panel) 62%)",
          }}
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
              <SettingsView />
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
                className={`sticky top-0 z-20 -mb-14 flex h-14 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 backdrop-blur-md transition-all duration-200 sm:px-7 ${
                  scrolledPastHero
                    ? "pointer-events-auto opacity-100"
                    : "pointer-events-none opacity-0"
                }`}
                style={{
                  background:
                    "linear-gradient(90deg, var(--ambient-accent) 0%, var(--ambient-dominant) 55%, var(--bg-glass-strong) 100%)",
                }}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    disabled={displayedTracks.length === 0}
                    onClick={handleHeroPlayClick}
                    aria-label={isPlayingCurrentList ? "Pause" : "Play all"}
                    className="marble-blue-accent flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#7185A8]/45 text-[#F2F4F8] shadow-md transition-transform hover:scale-105 disabled:opacity-40"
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

                <div className="flex flex-col gap-5 sm:flex-row sm:items-end">
                  {/* Framed Artwork / Circular Artist Avatar */}
                  <div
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
                      <div className="marble-blue-accent flex h-full w-full items-center justify-center text-4xl font-bold text-[#F2F4F8]">
                        {getArtistInitials(activeView.artistName)}
                      </div>
                    ) : activePlaylist ? (
                      <div className="marble-blue-accent flex h-full w-full items-center justify-center text-[#F2F4F8]">
                        <ListMusic className="h-16 w-16" />
                      </div>
                    ) : (
                      <div className="marble-blue-accent flex h-full w-full items-center justify-center text-[#F2F4F8]">
                        <Library className="h-16 w-16" />
                      </div>
                    )}
                  </div>

                  {/* Hero Typography & Translucent Studio Metadata Chips */}
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                      {currentViewCategory}
                    </p>
                    <h1 className="mt-1 truncate text-3xl font-bold tracking-[-0.02em] text-[var(--text-primary)] sm:text-5xl">
                      {currentViewTitle}
                    </h1>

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
                        className="marble-blue-accent inline-flex items-center gap-2 rounded-full border border-[#7185A8]/45 px-5 py-2.5 text-sm font-bold text-[#F2F4F8] shadow-[0_10px_24px_rgba(10,16,36,0.38)] transition-transform hover:scale-[1.03] disabled:opacity-40 disabled:hover:scale-100"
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

                      {filterLabel && activeView.type === "library" && (
                        <button
                          type="button"
                          onClick={() => setLibraryFilter("all")}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-3.5 py-2 text-xs font-bold text-[var(--pill-primary-fg)] hover:opacity-90"
                        >
                          <span>{filterLabel}</span>
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Track List or Empty State */}
              <div className="px-4 pb-8 sm:px-6">
                {loading ? (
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
                    contextLabel={currentViewTitle}
                    activePlaylistId={
                      activeView.type === "playlist"
                        ? activeView.playlistId
                        : undefined
                    }
                    stickyHeaderOffsetClass="top-14"
                    isScrolled={scrolledPastHero}
                    onSelectArtist={openArtistByName}
                    onEditTrack={(track) => setEditingTrack(track)}
                    onDeleteTrack={handleDeleteTrack}
                    onAddToPlaylist={handleAddToPlaylist}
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
          onSelectTab={setRightPanelTab}
          onClose={() => setRightPanelOpen(false)}
          onEditTrack={(track) => setEditingTrack(track)}
          onSelectArtist={openArtistByName}
          onClearFinishedJobs={handleClearFinishedJobs}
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
        onClose={() => setEditingTrack(null)}
        onSave={handleSaveMetadata}
      />

      <ImportUrlModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onSubmitUrl={handleImportUrl}
      />
    </div>
  );
}
