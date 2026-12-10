"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ABLoopState,
  ChordMode,
  LyricsSearchCandidate,
  RepeatMode,
  StemName,
  Track,
  TrackAnalysis,
  TrackLikeResponse,
  TrackLyrics,
  TrackSheetItem,
  TrackStems,
} from "@/types/studioflow";
import { api, getCoverUrl } from "@/lib/api";
import {
  getPreferredEnharmonicForKey,
  type EnharmonicPreference,
} from "@/lib/chordTranspose";
import {
  applyAdaptiveThemeVars,
  ArtworkPalette,
  DEFAULT_ARTWORK_PALETTE,
  extractArtworkPalette,
} from "@/lib/color";
import {
  createDefaultStemMixerState,
  StemMixerChannelState,
} from "@/lib/stemAudioEngine";
import { matchesShortcut, useShortcuts } from "@/context/ShortcutsContext";
import { useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";

export interface AudioController {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  restart: () => void;
  getCurrentTime: () => number;
}

export interface UpcomingContextItem {
  track: Track;
  absoluteIndex: number;
  wrapped?: boolean;
}

export interface UpcomingPreviewItem {
  track: Track;
  source: "user" | "context";
  index: number;
  wrapped?: boolean;
}

function shuffleTracks<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const CHORD_OFFSET_STORAGE_KEY = "studioflow-chord-offset-ms";
const ROMANIZATION_STORAGE_KEY = "studioflow-show-romanization";

// Cached raster 512x512 JPEG/PNG data URLs per cover URL for reliable Windows 11 SMTC artwork
const smtcArtworkCache = new Map<string, MediaImage[]>();

async function resolveSmtcArtwork(coverUrl: string | null): Promise<MediaImage[]> {
  if (typeof window === "undefined") return [];
  const fallbackIconUrl = `${window.location.origin}/studioflow-icon.png`;
  const fallbackList: MediaImage[] = [
    { src: fallbackIconUrl, sizes: "256x256", type: "image/png" },
    { src: fallbackIconUrl, sizes: "512x512", type: "image/png" },
  ];

  if (!coverUrl) return fallbackList;
  const cached = smtcArtworkCache.get(coverUrl);
  if (cached) return cached;

  // Render square 512x512 JPEG data URI so Chromium's Windows SMTC bridge displays cover art
  // reliably across custom ports/origins, falling back to absolute loopback cover URL if needed.
  try {
    const dataUrl = await new Promise<string | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const size = 512;
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.fillStyle = "#121212";
          ctx.fillRect(0, 0, size, size);
          const scale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
          const dw = img.naturalWidth * scale;
          const dh = img.naturalHeight * scale;
          ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
          resolve(canvas.toDataURL("image/jpeg", 0.88));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = coverUrl;
    });

    const result: MediaImage[] = dataUrl
      ? [
          { src: dataUrl, sizes: "512x512", type: "image/jpeg" },
          { src: coverUrl, sizes: "512x512", type: "image/jpeg" },
        ]
      : [{ src: coverUrl, sizes: "512x512", type: "image/jpeg" }];

    smtcArtworkCache.set(coverUrl, result);
    return result;
  } catch {
    return [{ src: coverUrl, sizes: "512x512", type: "image/jpeg" }];
  }
}

export type StemPresetName =
  | "all"
  | "no_vocals"
  | "no_piano"
  | "no_guitar"
  | "no_drums"
  | "instrumental"
  | "reset";

interface PlaybackTimeContextValue {
  currentTime: number;
  duration: number;
}

interface PlayerCoreContextValue {
  currentTrack: Track | null;
  userQueue: Track[];
  contextQueue: Track[];
  contextIndex: number;
  contextSourceLabel: string;
  upcomingContextTracks: UpcomingContextItem[];
  upcomingPreviewTracks: UpcomingPreviewItem[];
  totalUpcomingCount: number;
  nextTrack: Track | null;
  isPlaying: boolean;
  volume: number;
  isMuted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  abLoop: ABLoopState;
  peaks: number[] | null;
  artworkPalette: ArtworkPalette;
  isWaveformOpen: boolean;
  isFullscreenOpen: boolean;
  isLyricsOpen: boolean;
  isChordsOpen: boolean;
  isStemsOpen: boolean;
  isSheetOpen: boolean;
  currentLyrics: TrackLyrics | null;
  lyricsLoading: boolean;
  currentAnalysis: TrackAnalysis | null;
  analysisLoading: boolean;
  currentStems: TrackStems | null;
  stemsLoading: boolean;
  currentSheets: TrackSheetItem[];
  sheetsLoading: boolean;
  stemMixerEnabled: boolean;
  stemMixerState: StemMixerChannelState;
  activeStemMixerPlayback: boolean;
  transposeSemitones: number;
  isTransposing: boolean;
  playbackSpeed: number;
  enharmonicPref: EnharmonicPreference;
  chordOffsetMs: number;
  showRomanization: boolean;
  getPreciseAudioTime: () => number;
  setChordOffsetMs: (ms: number) => void;
  stepChordOffset: (deltaMs: number) => void;
  resetChordOffset: () => void;
  setShowRomanization: (show: boolean) => void;
  toggleRomanization: () => void;
  setIsWaveformOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleWaveform: () => void;
  setIsFullscreenOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleFullscreen: () => void;
  setIsLyricsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleLyrics: () => void;
  setIsChordsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleChords: () => void;
  setIsStemsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleStems: () => void;
  setIsSheetOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleSheet: () => void;
  setStemMixerEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  prepareStemReseparation: () => void;
  setStemVolume: (stem: StemName, vol: number, commitPrev?: boolean) => void;
  toggleStemMute: (stem: StemName) => void;
  toggleStemSolo: (stem: StemName) => void;
  applyStemPreset: (preset: StemPresetName) => void;
  setTransposeSemitones: (semitones: number) => void;
  setIsTransposingState: (transposing: boolean) => void;
  stepTranspose: (delta: number) => void;
  resetTranspose: () => void;
  setPlaybackSpeed: (speed: number) => void;
  stepPlaybackSpeed: (delta: number) => void;
  resetPlaybackSpeed: () => void;
  setEnharmonicPref: (pref: EnharmonicPreference) => void;
  toggleEnharmonicPref: () => void;
  saveOnlineLyrics: (candidate: LyricsSearchCandidate) => Promise<void>;
  updateLyricsOffset: (nextOffsetMs: number) => Promise<void>;
  clearCurrentLyrics: () => Promise<void>;
  refreshCurrentLyrics: () => Promise<void>;
  refreshCurrentAnalysis: (mode?: ChordMode) => Promise<void>;
  switchChordMode: (mode: ChordMode) => void;
  toggleTrackLike: (trackId: string, explicitState?: boolean) => Promise<TrackLikeResponse | null>;
  refreshCurrentStems: () => Promise<void>;
  refreshCurrentSheets: () => Promise<void>;
  setPeaks: (peaks: number[] | null) => void;
  registerController: (controller: AudioController | null) => void;
  setIsPlayingState: (playing: boolean) => void;
  setCurrentTimeState: (time: number) => void;
  setDurationState: (dur: number) => void;
  playTrack: (
    track: Track,
    newContextQueue?: Track[],
    sourceLabel?: string
  ) => void;
  playNextInQueue: (track: Track) => void;
  addToQueue: (track: Track) => void;
  playNextTracks: (tracks: Track[], sourceLabel?: string) => void;
  addToQueueTracks: (tracks: Track[], sourceLabel?: string) => void;
  playFromUserQueue: (index: number) => void;
  removeFromUserQueue: (index: number) => void;
  reorderUserQueue: (fromIndex: number, toIndex: number) => void;
  reorderManualQueue: (fromIndex: number, toIndex: number) => void;
  reorderUpcomingQueue: (fromIndex: number, toIndex: number) => void;
  moveUpcomingToManualQueue: (
    upcomingIndex: number,
    targetManualIndex?: number
  ) => void;
  moveManualToUpcomingQueue: (
    manualIndex: number,
    targetUpcomingIndex: number
  ) => void;
  clearUserQueue: () => void;
  playFromContextQueue: (absoluteIndex: number) => void;
  removeFromContextQueue: (absoluteIndex: number) => void;
  clearAllQueues: () => void;
  togglePlay: () => void;
  playNext: (autoAdvance?: boolean) => void;
  playPrevious: () => void;
  seekTo: (seconds: number) => void;
  seekBy: (deltaSeconds: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setLoopPointA: () => void;
  setLoopPointB: () => void;
  toggleABLoop: () => void;
  clearABLoop: () => void;
  setABLoopBounds: (start: number, end: number) => void;
  syncTrackUpdate: (updated: Track) => void;
  removeTrackFromPlayer: (trackId: string) => void;
}

interface PlayerContextValue extends PlayerCoreContextValue, PlaybackTimeContextValue {}

const PlayerCoreContext = createContext<PlayerCoreContextValue | null>(null);
const PlaybackTimeContext = createContext<PlaybackTimeContextValue>({
  currentTime: 0,
  duration: 0,
});

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { showToast } = useToast();
  const { resolvedTheme } = useTheme();
  const { shortcuts, isRecordingShortcut } = useShortcuts();

  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [userQueue, setUserQueue] = useState<Track[]>([]);
  const [contextQueue, setContextQueue] = useState<Track[]>([]);
  const [contextIndex, setContextIndex] = useState<number>(-1);
  const [contextSourceLabel, setContextSourceLabel] = useState<string>("All Tracks");
  const naturalContextQueueRef = useRef<Track[]>([]);
  const historyRef = useRef<Track[]>([]);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [volume, setVolumeState] = useState<number>(0.85);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [shuffle, setShuffle] = useState<boolean>(false);
  const [repeat, setRepeat] = useState<RepeatMode>("off");
  const [abLoop, setAbLoop] = useState<ABLoopState>({
    start: null,
    end: null,
    active: false,
  });
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [artworkPalette, setArtworkPalette] = useState<ArtworkPalette>(
    DEFAULT_ARTWORK_PALETTE
  );
  const [isWaveformOpen, setIsWaveformOpen] = useState<boolean>(false);
  const [isFullscreenOpen, setIsFullscreenOpenRaw] = useState<boolean>(false);
  const isFullscreenOpenRef = useRef<boolean>(false);
  isFullscreenOpenRef.current = isFullscreenOpen;
  const [isLyricsOpen, setIsLyricsOpen] = useState<boolean>(false);
  const [isChordsOpen, setIsChordsOpen] = useState<boolean>(false);
  const [isStemsOpen, setIsStemsOpen] = useState<boolean>(false);
  const [isSheetOpen, setIsSheetOpen] = useState<boolean>(false);
  const [currentLyrics, setCurrentLyrics] = useState<TrackLyrics | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState<boolean>(false);
  const [currentAnalysis, setCurrentAnalysis] = useState<TrackAnalysis | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState<boolean>(false);
  const [currentStems, setCurrentStems] = useState<TrackStems | null>(null);
  const [stemsLoading, setStemsLoading] = useState<boolean>(false);
  const [currentSheets, setCurrentSheets] = useState<TrackSheetItem[]>([]);
  const [sheetsLoading, setSheetsLoading] = useState<boolean>(false);
  const [stemMixerEnabled, setStemMixerEnabled] = useState<boolean>(false);
  const [stemMixerState, setStemMixerState] = useState<StemMixerChannelState>(
    () => createDefaultStemMixerState()
  );
  const prevStemVolumesRef = useRef<Record<StemName, number>>({
    vocals: 1,
    drums: 1,
    bass: 1,
    piano: 1,
    guitar: 1,
    other: 1,
  });
  const currentStemsRef = useRef<TrackStems | null>(currentStems);
  const stemMixerEnabledRef = useRef<boolean>(stemMixerEnabled);
  const reEnableMixerAfterResepRef = useRef<{
    trackId: string;
    prevUpdatedAt: string | null;
  } | null>(null);
  currentStemsRef.current = currentStems;
  stemMixerEnabledRef.current = stemMixerEnabled;
  const [transposeSemitones, setTransposeSemitonesState] = useState<number>(0);
  const [isTransposing, setIsTransposing] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeedState] = useState<number>(1.0);
  const [enharmonicPref, setEnharmonicPrefState] =
    useState<EnharmonicPreference>("sharps");
  const manualEnharmonicTrackRef = useRef<string | null>(null);
  const [chordOffsetMs, setChordOffsetMsState] = useState<number>(0);
  const [showRomanization, setShowRomanizationState] = useState<boolean>(true);

  // Live refs so audio event listeners never read stale React closures
  const controllerRef = useRef<AudioController | null>(null);
  const currentTrackRef = useRef<Track | null>(currentTrack);
  const currentTimeRef = useRef<number>(currentTime);
  const userQueueRef = useRef<Track[]>(userQueue);
  const contextQueueRef = useRef<Track[]>(contextQueue);
  const contextIndexRef = useRef<number>(contextIndex);
  const repeatRef = useRef<RepeatMode>(repeat);
  const shuffleRef = useRef<boolean>(shuffle);
  const abLoopRef = useRef<ABLoopState>(abLoop);

  currentTrackRef.current = currentTrack;
  currentTimeRef.current = currentTime;
  userQueueRef.current = userQueue;
  contextQueueRef.current = contextQueue;
  contextIndexRef.current = contextIndex;
  repeatRef.current = repeat;
  shuffleRef.current = shuffle;
  abLoopRef.current = abLoop;

  useEffect(() => {
    const savedVol = window.localStorage.getItem("studioflow-volume");
    if (savedVol !== null) {
      const parsed = Number(savedVol);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
        setVolumeState(parsed);
      }
    }
    const savedEnh = window.localStorage.getItem("studioflow-enharmonic");
    if (savedEnh === "sharps" || savedEnh === "flats") {
      setEnharmonicPrefState(savedEnh);
    }
    const savedChordOffset = window.localStorage.getItem(CHORD_OFFSET_STORAGE_KEY);
    if (savedChordOffset !== null) {
      const parsedOffset = Number(savedChordOffset);
      if (Number.isFinite(parsedOffset) && parsedOffset >= -1000 && parsedOffset <= 1000) {
        setChordOffsetMsState(Math.round(parsedOffset / 50) * 50);
      }
    }
    const savedRom = window.localStorage.getItem(ROMANIZATION_STORAGE_KEY);
    if (savedRom === "0" || savedRom === "false") {
      setShowRomanizationState(false);
    } else if (savedRom === "1" || savedRom === "true") {
      setShowRomanizationState(true);
    }
  }, []);

  // Load persisted SQLite analysis (dual-mode Normal & Detailed BPM/chords/modulations) on track change
  const refreshCurrentAnalysis = useCallback(async (mode?: ChordMode) => {
    const active = currentTrackRef.current;
    if (!active) {
      setCurrentAnalysis(null);
      setAnalysisLoading(false);
      return;
    }
    const targetId = active.id;
    setAnalysisLoading(true);
    try {
      const record = await api.getTrackAnalysis(targetId, mode);
      if (currentTrackRef.current?.id === targetId) {
        setCurrentAnalysis(record);
        if (
          record.estimated_key &&
          record.estimated_key !== "Unknown Key" &&
          manualEnharmonicTrackRef.current !== targetId
        ) {
          setEnharmonicPrefState(
            getPreferredEnharmonicForKey(record.estimated_key)
          );
        }
      }
    } catch {
      if (currentTrackRef.current?.id === targetId) {
        setCurrentAnalysis(null);
      }
    } finally {
      if (currentTrackRef.current?.id === targetId) {
        setAnalysisLoading(false);
      }
    }
  }, []);

  // Instant 0ms local switch between saved Normal and Detailed analyses
  const switchChordMode = useCallback((mode: ChordMode) => {
    const active = currentTrackRef.current;
    setCurrentAnalysis((prev) => {
      if (!prev) return prev;
      const target = prev.analyses?.[mode] ?? null;
      if (target) {
        return {
          ...prev,
          bpm: target.bpm,
          time_signature: target.time_signature,
          estimated_key: target.estimated_key,
          key_segments: target.key_segments,
          beats: target.beats,
          downbeats: target.downbeats,
          chords: target.chords,
          chord_mode: mode,
          active_mode: mode,
          chord_engine: target.chord_engine,
          beat_engine: target.beat_engine,
          analysis_status: target.analysis_status,
          analysis_error: target.analysis_error,
          analyzed_at: target.analyzed_at,
        };
      }
      return {
        ...prev,
        bpm: null,
        time_signature: null,
        estimated_key: null,
        key_segments: [],
        beats: [],
        downbeats: [],
        chords: [],
        chord_mode: mode,
        active_mode: mode,
        chord_engine: null,
        beat_engine: null,
        analysis_status: "idle",
        analysis_error: null,
        analyzed_at: null,
      };
    });
    if (active) {
      void api.switchChordMode(active.id, mode).catch(() => {});
    }
  }, []);

  useEffect(() => {
    void refreshCurrentAnalysis();
  }, [currentTrack?.id, refreshCurrentAnalysis]);

  // Load persisted SQLite lyrics whenever the active track changes
  const refreshCurrentLyrics = useCallback(async () => {
    const active = currentTrackRef.current;
    if (!active) {
      setCurrentLyrics(null);
      setLyricsLoading(false);
      return;
    }
    const targetId = active.id;
    setLyricsLoading(true);
    try {
      const record = await api.getTrackLyrics(targetId);
      if (currentTrackRef.current?.id === targetId) {
        setCurrentLyrics(record);
      }
    } catch {
      if (currentTrackRef.current?.id === targetId) {
        setCurrentLyrics(null);
      }
    } finally {
      if (currentTrackRef.current?.id === targetId) {
        setLyricsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshCurrentLyrics();
  }, [currentTrack?.id, refreshCurrentLyrics]);

  // Load persisted 6-stem separation state & generated instrument sheets on track change
  const refreshCurrentStems = useCallback(async () => {
    const active = currentTrackRef.current;
    if (!active) {
      setCurrentStems(null);
      setStemsLoading(false);
      return;
    }
    const targetId = active.id;
    setStemsLoading(true);
    try {
      const record = await api.getTrackStems(targetId);
      if (currentTrackRef.current?.id === targetId) {
        setCurrentStems(record);
        const pending = reEnableMixerAfterResepRef.current;
        if (
          pending &&
          pending.trackId === targetId &&
          record.status === "completed" &&
          record.stems.length > 0 &&
          record.updated_at !== pending.prevUpdatedAt
        ) {
          reEnableMixerAfterResepRef.current = null;
          setStemMixerEnabled(true);
        }
      }
    } catch {
      if (currentTrackRef.current?.id === targetId) {
        setCurrentStems(null);
      }
    } finally {
      if (currentTrackRef.current?.id === targetId) {
        setStemsLoading(false);
      }
    }
  }, []);

  const refreshCurrentSheets = useCallback(async () => {
    const active = currentTrackRef.current;
    if (!active) {
      setCurrentSheets([]);
      setSheetsLoading(false);
      return;
    }
    const targetId = active.id;
    setSheetsLoading(true);
    try {
      const res = await api.listTrackSheets(targetId);
      if (currentTrackRef.current?.id === targetId) {
        setCurrentSheets(res.sheets ?? []);
      }
    } catch {
      if (currentTrackRef.current?.id === targetId) {
        setCurrentSheets([]);
      }
    } finally {
      if (currentTrackRef.current?.id === targetId) {
        setSheetsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setStemMixerEnabled(false);
    reEnableMixerAfterResepRef.current = null;
    setStemMixerState(createDefaultStemMixerState());
    prevStemVolumesRef.current = {
      vocals: 1,
      drums: 1,
      bass: 1,
      piano: 1,
      guitar: 1,
      other: 1,
    };
    void refreshCurrentStems();
    void refreshCurrentSheets();
  }, [currentTrack?.id, refreshCurrentStems, refreshCurrentSheets]);

  // Extract dynamic album-art adaptive palette & sync CSS custom properties for active theme
  useEffect(() => {
    let cancelled = false;
    const coverUrl = currentTrack ? getCoverUrl(currentTrack) : null;

    if (!coverUrl) {
      setArtworkPalette(DEFAULT_ARTWORK_PALETTE);
      return;
    }

    void extractArtworkPalette(coverUrl).then((palette) => {
      if (!cancelled) {
        setArtworkPalette(palette);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, currentTrack?.cover_url]);

  useEffect(() => {
    applyAdaptiveThemeVars(artworkPalette, resolvedTheme);
  }, [artworkPalette, resolvedTheme]);

  // True OS Fullscreen synchronization (Electron IPC + browser Fullscreen API fallback)
  const syncOsFullscreen = useCallback((nextOpen: boolean) => {
    if (typeof window === "undefined") return;
    const desktop = window.studioflowDesktop;
    if (desktop?.setFullScreen) {
      void desktop.setFullScreen(nextOpen).catch(() => {});
      return;
    }
    try {
      if (nextOpen) {
        if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
          void document.documentElement.requestFullscreen().catch(() => {});
        }
      } else if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Non-blocking fallback
    }
  }, []);

  const setIsFullscreenOpen: React.Dispatch<React.SetStateAction<boolean>> =
    useCallback(
      (action) => {
        setIsFullscreenOpenRaw((prev) => {
          const next = typeof action === "function" ? action(prev) : action;
          if (next !== prev) {
            syncOsFullscreen(next);
          }
          return next;
        });
      },
      [syncOsFullscreen]
    );

  const toggleFullscreen = useCallback(() => {
    if (!currentTrackRef.current && !isFullscreenOpenRef.current) return;
    setIsFullscreenOpen((prev) => !prev);
  }, [setIsFullscreenOpen]);

  // Listen for external OS fullscreen exit (Windows taskbar / F11 / browser Esc)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const desktop = window.studioflowDesktop;
    if (desktop?.onFullScreenChange) {
      return desktop.onFullScreenChange((isFull) => {
        if (!isFull && isFullscreenOpenRef.current) {
          setIsFullscreenOpenRaw(false);
        }
      });
    }
    const handleBrowserFsChange = () => {
      if (!document.fullscreenElement && isFullscreenOpenRef.current) {
        setIsFullscreenOpenRaw(false);
      }
    };
    document.addEventListener("fullscreenchange", handleBrowserFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleBrowserFsChange);
    };
  }, []);

  const setShowRomanization = useCallback((show: boolean) => {
    setShowRomanizationState(show);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(ROMANIZATION_STORAGE_KEY, show ? "1" : "0");
      } catch {
        // Non-blocking
      }
    }
  }, []);

  const toggleRomanization = useCallback(() => {
    setShowRomanizationState((prev) => {
      const next = !prev;
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(ROMANIZATION_STORAGE_KEY, next ? "1" : "0");
        } catch {
          // Non-blocking
        }
      }
      return next;
    });
  }, []);

  const registerController = useCallback((controller: AudioController | null) => {
    controllerRef.current = controller;
  }, []);

  const getPreciseAudioTime = useCallback(() => {
    return controllerRef.current?.getCurrentTime() ?? currentTimeRef.current;
  }, []);

  const setChordOffsetMs = useCallback((ms: number) => {
    const clamped = Math.max(-1000, Math.min(1000, Math.round(ms / 50) * 50));
    setChordOffsetMsState(clamped);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(CHORD_OFFSET_STORAGE_KEY, String(clamped));
      } catch {
        // Non-blocking storage write
      }
    }
  }, []);

  const stepChordOffset = useCallback((deltaMs: number) => {
    setChordOffsetMsState((prev) => {
      const next = Math.max(-1000, Math.min(1000, Math.round((prev + deltaMs) / 50) * 50));
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(CHORD_OFFSET_STORAGE_KEY, String(next));
        } catch {
          // Non-blocking
        }
      }
      return next;
    });
  }, []);

  const resetChordOffset = useCallback(() => {
    setChordOffsetMs(0);
  }, [setChordOffsetMs]);

  const resetABLoop = useCallback(() => {
    const cleared: ABLoopState = { start: null, end: null, active: false };
    abLoopRef.current = cleared;
    setAbLoop(cleared);
  }, []);

  const toggleWaveform = useCallback(() => {
    setIsWaveformOpen((prev) => !prev);
  }, []);

  const toggleLyrics = useCallback(() => {
    setIsLyricsOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsStemsOpen(false);
        setIsSheetOpen(false);
      }
      return next;
    });
  }, []);

  const toggleChords = useCallback(() => {
    setIsChordsOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsStemsOpen(false);
        setIsSheetOpen(false);
      }
      return next;
    });
  }, []);

  const toggleStems = useCallback(() => {
    setIsStemsOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsChordsOpen(false);
        setIsLyricsOpen(false);
        setIsSheetOpen(false);
      }
      return next;
    });
  }, []);

  const toggleSheet = useCallback(() => {
    setIsSheetOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsChordsOpen(false);
        setIsLyricsOpen(false);
        setIsStemsOpen(false);
      }
      return next;
    });
  }, []);

  const prepareStemReseparation = useCallback(() => {
    const active = currentTrackRef.current;
    if (active && stemMixerEnabledRef.current) {
      reEnableMixerAfterResepRef.current = {
        trackId: active.id,
        prevUpdatedAt: currentStemsRef.current?.updated_at ?? null,
      };
    } else {
      reEnableMixerAfterResepRef.current = null;
    }
    // Immediately disengage multi-stem playback and free all 6 stem connections
    setStemMixerEnabled(false);
  }, []);

  const setStemVolume = useCallback(
    (stem: StemName, vol: number, commitPrev = true) => {
      const clamped = Math.max(0, Math.min(1, vol));
      setStemMixerEnabled(true);
      if (commitPrev && clamped >= 0.05) {
        prevStemVolumesRef.current[stem] = clamped;
      }
      setStemMixerState((prev) => ({
        ...prev,
        volumes: { ...prev.volumes, [stem]: clamped <= 0.001 ? 0 : clamped },
        muted: { ...prev.muted, [stem]: clamped <= 0.001 },
      }));
    },
    []
  );

  const toggleStemMute = useCallback((stem: StemName) => {
    setStemMixerEnabled(true);
    setStemMixerState((prev) => {
      const currentVol = prev.volumes[stem] ?? 1;
      const isCurrentlyMuted = prev.muted[stem] || currentVol <= 0.001;
      if (isCurrentlyMuted) {
        const saved = prevStemVolumesRef.current[stem];
        const restoredVol =
          currentVol > 0.001
            ? currentVol
            : saved && saved >= 0.1
              ? saved
              : 1;
        return {
          ...prev,
          volumes: { ...prev.volumes, [stem]: restoredVol },
          muted: { ...prev.muted, [stem]: false },
        };
      }
      if (currentVol > 0.001) {
        prevStemVolumesRef.current[stem] = currentVol;
      }
      return {
        ...prev,
        muted: { ...prev.muted, [stem]: true },
      };
    });
  }, []);

  const toggleStemSolo = useCallback((stem: StemName) => {
    setStemMixerEnabled(true);
    setStemMixerState((prev) => ({
      ...prev,
      soloed: { ...prev.soloed, [stem]: !prev.soloed[stem] },
    }));
  }, []);

  const applyStemPreset = useCallback((preset: StemPresetName) => {
    setStemMixerEnabled(true);
    prevStemVolumesRef.current = {
      vocals: 1,
      drums: 1,
      bass: 1,
      piano: 1,
      guitar: 1,
      other: 1,
    };
    const base = createDefaultStemMixerState();
    if (preset === "no_vocals" || preset === "instrumental") {
      base.muted.vocals = true;
    } else if (preset === "no_piano") {
      base.muted.piano = true;
    } else if (preset === "no_guitar") {
      base.muted.guitar = true;
    } else if (preset === "no_drums") {
      base.muted.drums = true;
    }
    setStemMixerState(base);
  }, []);

  const setTransposeSemitones = useCallback((semitones: number) => {
    const clamped = Math.max(-12, Math.min(12, Math.round(semitones)));
    setTransposeSemitonesState(clamped);
  }, []);

  const stepTranspose = useCallback((delta: number) => {
    setTransposeSemitonesState((prev) =>
      Math.max(-12, Math.min(12, Math.round(prev + delta)))
    );
  }, []);

  const resetTranspose = useCallback(() => {
    setTransposeSemitonesState(0);
  }, []);

  const setPlaybackSpeed = useCallback((speed: number) => {
    const clamped = Math.max(0.5, Math.min(1.5, Math.round(speed * 20) / 20));
    setPlaybackSpeedState(clamped);
  }, []);

  const stepPlaybackSpeed = useCallback((delta: number) => {
    setPlaybackSpeedState((prev) =>
      Math.max(0.5, Math.min(1.5, Math.round((prev + delta) * 20) / 20))
    );
  }, []);

  const resetPlaybackSpeed = useCallback(() => {
    setPlaybackSpeedState(1.0);
  }, []);

  const setEnharmonicPref = useCallback((pref: EnharmonicPreference) => {
    manualEnharmonicTrackRef.current = currentTrackRef.current?.id ?? null;
    setEnharmonicPrefState(pref);
    if (typeof window !== "undefined") {
      window.localStorage.setItem("studioflow-enharmonic", pref);
    }
  }, []);

  const toggleEnharmonicPref = useCallback(() => {
    manualEnharmonicTrackRef.current = currentTrackRef.current?.id ?? null;
    setEnharmonicPrefState((prev) => {
      const next: EnharmonicPreference = prev === "sharps" ? "flats" : "sharps";
      if (typeof window !== "undefined") {
        window.localStorage.setItem("studioflow-enharmonic", next);
      }
      return next;
    });
  }, []);

  const saveOnlineLyrics = useCallback(
    async (candidate: LyricsSearchCandidate) => {
      const active = currentTrackRef.current;
      if (!active) return;
      try {
        const saved = await api.saveTrackLyrics(active.id, {
          synced_lyrics: candidate.synced_lyrics,
          plain_lyrics: candidate.plain_lyrics,
          lyrics_source: "online",
          lyrics_offset_ms: 0,
        });
        if (currentTrackRef.current?.id === active.id) {
          setCurrentLyrics(saved);
        }
        showToast(
          saved.has_synced
            ? `Saved synced lyrics (${saved.lines.length} lines) for offline playback.`
            : `Saved plain lyrics (${saved.lines.length} lines) for offline playback.`,
          "success"
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to save lyrics.",
          "error"
        );
        throw err;
      }
    },
    [showToast]
  );

  const updateLyricsOffset = useCallback(
    async (nextOffsetMs: number) => {
      const active = currentTrackRef.current;
      if (!active) return;
      const clamped = Math.max(-30000, Math.min(30000, Math.round(nextOffsetMs)));
      // Optimistic live shift so highlight reacts immediately
      setCurrentLyrics((prev) =>
        prev && prev.track_id === active.id
          ? { ...prev, lyrics_offset_ms: clamped }
          : prev
      );
      try {
        const updated = await api.updateTrackLyricsOffset(active.id, clamped);
        if (currentTrackRef.current?.id === active.id) {
          setCurrentLyrics(updated);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to save sync offset.",
          "error"
        );
      }
    },
    [showToast]
  );

  const clearCurrentLyrics = useCallback(async () => {
    const active = currentTrackRef.current;
    if (!active) return;
    try {
      await api.deleteTrackLyrics(active.id);
      if (currentTrackRef.current?.id === active.id) {
        setCurrentLyrics(null);
      }
      showToast("Lyrics removed.", "info");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to clear lyrics.",
        "error"
      );
    }
  }, [showToast]);

  const activateTrack = useCallback(
    (track: Track, pushCurrentToHistory = true) => {
      const prevTrack = currentTrackRef.current;
      if (pushCurrentToHistory && prevTrack && prevTrack.id !== track.id) {
        historyRef.current = [...historyRef.current.slice(-49), prevTrack];
      }

      // If activating the same track ID already loaded in <audio>, explicitly restart it!
      if (prevTrack && prevTrack.id === track.id) {
        resetABLoop();
        setCurrentTime(0);
        setIsPlaying(true);
        controllerRef.current?.restart();
        return;
      }

      resetABLoop();
      setPeaks(null);
      setCurrentTime(0);
      setDuration(track.duration_sec || 0);
      currentTrackRef.current = track;
      setCurrentTrack(track);
      setIsPlaying(true);
    },
    [resetABLoop]
  );

  const playTrack = useCallback(
    (track: Track, newContextQueue?: Track[], sourceLabel?: string) => {
      const active = currentTrackRef.current;

      const applyContextList = (list: Track[]) => {
        const natural = [...list];
        naturalContextQueueRef.current = natural;
        if (sourceLabel && sourceLabel.trim()) {
          setContextSourceLabel(sourceLabel.trim());
        } else if (natural.length > 0 && !sourceLabel) {
          // Keep existing label unless explicitly replaced
        }

        if (shuffleRef.current && natural.length > 1) {
          const others = natural.filter((t) => t.id !== track.id);
          const ordered = [track, ...shuffleTracks(others)];
          contextQueueRef.current = ordered;
          contextIndexRef.current = 0;
          setContextQueue(ordered);
          setContextIndex(0);
        } else {
          const idx = natural.findIndex((t) => t.id === track.id);
          const resolvedIdx = idx >= 0 ? idx : 0;
          contextQueueRef.current = natural;
          contextIndexRef.current = resolvedIdx;
          setContextQueue(natural);
          setContextIndex(resolvedIdx);
        }
      };

      if (active?.id === track.id && !newContextQueue) {
        if (isPlaying) {
          controllerRef.current?.pause();
        } else {
          controllerRef.current?.play();
        }
        return;
      }

      if (active?.id === track.id && newContextQueue && newContextQueue.length > 0) {
        applyContextList(newContextQueue);
        if (isPlaying) {
          controllerRef.current?.pause();
        } else {
          controllerRef.current?.play();
        }
        return;
      }

      if (newContextQueue && newContextQueue.length > 0) {
        applyContextList(newContextQueue);
      } else {
        // Preserve existing queue context if target track already lives inside it!
        const existingIdx = contextQueueRef.current.findIndex(
          (t) => t.id === track.id
        );
        if (existingIdx >= 0) {
          contextIndexRef.current = existingIdx;
          setContextIndex(existingIdx);
        } else {
          naturalContextQueueRef.current = [track];
          contextQueueRef.current = [track];
          contextIndexRef.current = 0;
          setContextQueue([track]);
          setContextIndex(0);
          if (sourceLabel && sourceLabel.trim()) {
            setContextSourceLabel(sourceLabel.trim());
          }
        }
      }
      activateTrack(track, true);
    },
    [activateTrack, isPlaying]
  );

  const playNextTracks = useCallback(
    (tracks: Track[], sourceLabel?: string) => {
      const clean = tracks.filter(Boolean);
      if (clean.length === 0) {
        showToast("No songs available to queue.", "info");
        return;
      }
      if (!currentTrackRef.current) {
        naturalContextQueueRef.current = [...clean];
        contextQueueRef.current = [...clean];
        contextIndexRef.current = 0;
        setContextQueue([...clean]);
        setContextIndex(0);
        if (sourceLabel && sourceLabel.trim()) {
          setContextSourceLabel(sourceLabel.trim());
        }
        activateTrack(clean[0], false);
        showToast(
          clean.length === 1
            ? `Playing "${clean[0].title}".`
            : `Playing ${clean.length} songs${sourceLabel ? ` from ${sourceLabel}` : ""}.`,
          "info"
        );
        return;
      }
      setUserQueue((prev) => {
        const next = [...clean, ...prev];
        userQueueRef.current = next;
        return next;
      });
      showToast(
        clean.length === 1
          ? `Playing next: "${clean[0].title}".`
          : `Playing next: ${clean.length} songs${sourceLabel ? ` from ${sourceLabel}` : ""}.`,
        "info"
      );
    },
    [activateTrack, showToast]
  );

  const addToQueueTracks = useCallback(
    (tracks: Track[], sourceLabel?: string) => {
      const clean = tracks.filter(Boolean);
      if (clean.length === 0) {
        showToast("No songs available to queue.", "info");
        return;
      }
      if (!currentTrackRef.current) {
        naturalContextQueueRef.current = [...clean];
        contextQueueRef.current = [...clean];
        contextIndexRef.current = 0;
        setContextQueue([...clean]);
        setContextIndex(0);
        if (sourceLabel && sourceLabel.trim()) {
          setContextSourceLabel(sourceLabel.trim());
        }
        activateTrack(clean[0], false);
        showToast(
          clean.length === 1
            ? `Playing "${clean[0].title}".`
            : `Playing ${clean.length} songs${sourceLabel ? ` from ${sourceLabel}` : ""}.`,
          "info"
        );
        return;
      }
      setUserQueue((prev) => {
        const next = [...prev, ...clean];
        userQueueRef.current = next;
        return next;
      });
      showToast(
        clean.length === 1
          ? `Added "${clean[0].title}" to queue.`
          : `Added ${clean.length} songs${sourceLabel ? ` from ${sourceLabel}` : ""} to queue.`,
        "info"
      );
    },
    [activateTrack, showToast]
  );

  const playNextInQueue = useCallback(
    (track: Track) => {
      playNextTracks([track]);
    },
    [playNextTracks]
  );

  const addToQueue = useCallback(
    (track: Track) => {
      addToQueueTracks([track]);
    },
    [addToQueueTracks]
  );

  const playFromUserQueue = useCallback(
    (index: number) => {
      const uQueue = userQueueRef.current;
      if (index < 0 || index >= uQueue.length) return;
      const target = uQueue[index];
      const remaining = uQueue.slice(index + 1);
      userQueueRef.current = remaining;
      setUserQueue(remaining);
      activateTrack(target, true);
    },
    [activateTrack]
  );

  const removeFromUserQueue = useCallback((index: number) => {
    setUserQueue((prev) => {
      const next = prev.filter((_, i) => i !== index);
      userQueueRef.current = next;
      return next;
    });
  }, []);

  const reorderManualQueue = useCallback((fromIndex: number, toIndex: number) => {
    setUserQueue((prev) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      userQueueRef.current = next;
      return next;
    });
  }, []);

  const reorderUserQueue = reorderManualQueue;

  const reorderUpcomingQueue = useCallback(
    (fromUpcomingIdx: number, toUpcomingIdx: number) => {
      const cQueue = contextQueueRef.current;
      const cIdx = contextIndexRef.current;
      if (
        cQueue.length <= 1 ||
        cIdx < 0 ||
        cIdx >= cQueue.length ||
        fromUpcomingIdx === toUpcomingIdx
      ) {
        return;
      }

      const current = cQueue[cIdx];
      const before = cQueue.slice(0, cIdx);
      const after = cQueue.slice(cIdx + 1);

      if (repeatRef.current === "all") {
        const combined = [...after, ...before];
        if (
          fromUpcomingIdx < 0 ||
          toUpcomingIdx < 0 ||
          fromUpcomingIdx >= combined.length ||
          toUpcomingIdx >= combined.length
        ) {
          return;
        }
        const [moved] = combined.splice(fromUpcomingIdx, 1);
        combined.splice(toUpcomingIdx, 0, moved);
        const nextCtx = [current, ...combined];
        contextQueueRef.current = nextCtx;
        contextIndexRef.current = 0;
        if (!shuffleRef.current) {
          naturalContextQueueRef.current = nextCtx;
        }
        setContextQueue(nextCtx);
        setContextIndex(0);
        return;
      }

      if (
        fromUpcomingIdx < 0 ||
        toUpcomingIdx < 0 ||
        fromUpcomingIdx >= after.length ||
        toUpcomingIdx >= after.length
      ) {
        return;
      }
      const nextAfter = [...after];
      const [moved] = nextAfter.splice(fromUpcomingIdx, 1);
      nextAfter.splice(toUpcomingIdx, 0, moved);
      const nextCtx = [...before, current, ...nextAfter];
      contextQueueRef.current = nextCtx;
      if (!shuffleRef.current) {
        naturalContextQueueRef.current = nextCtx;
      }
      setContextQueue(nextCtx);
    },
    []
  );

  const moveUpcomingToManualQueue = useCallback(
    (upcomingIndex: number, targetManualIndex?: number) => {
      const cQueue = contextQueueRef.current;
      const cIdx = contextIndexRef.current;
      if (cQueue.length === 0 || cIdx < 0 || cIdx >= cQueue.length) return;

      const visual: Array<{ track: Track; absoluteIndex: number }> = [];
      for (let i = cIdx + 1; i < cQueue.length; i++) {
        visual.push({ track: cQueue[i], absoluteIndex: i });
      }
      if (repeatRef.current === "all" && cQueue.length > 1) {
        for (let i = 0; i < cIdx; i++) {
          visual.push({ track: cQueue[i], absoluteIndex: i });
        }
      }

      if (upcomingIndex < 0 || upcomingIndex >= visual.length) return;
      const { track, absoluteIndex } = visual[upcomingIndex];

      // Remove from context queue so the track is never duplicated in both sections
      const nextCtx = cQueue.filter((_, i) => i !== absoluteIndex);
      const nextCtxIdx = absoluteIndex < cIdx ? cIdx - 1 : cIdx;
      contextQueueRef.current = nextCtx;
      contextIndexRef.current = nextCtxIdx;
      naturalContextQueueRef.current = naturalContextQueueRef.current.filter(
        (t) => t.id !== track.id
      );
      setContextQueue(nextCtx);
      setContextIndex(nextCtxIdx);

      // Insert into manual priority queue at the dropped index
      setUserQueue((prev) => {
        const clamped =
          typeof targetManualIndex === "number"
            ? Math.max(0, Math.min(targetManualIndex, prev.length))
            : prev.length;
        const next = [...prev];
        next.splice(clamped, 0, track);
        userQueueRef.current = next;
        return next;
      });
    },
    []
  );

  const moveManualToUpcomingQueue = useCallback(
    (manualIndex: number, targetUpcomingIndex: number) => {
      const uQueue = userQueueRef.current;
      if (manualIndex < 0 || manualIndex >= uQueue.length) return;
      const track = uQueue[manualIndex];

      const nextUser = uQueue.filter((_, i) => i !== manualIndex);
      userQueueRef.current = nextUser;
      setUserQueue(nextUser);

      const cQueue = contextQueueRef.current;
      const cIdx = contextIndexRef.current;
      if (cQueue.length === 0 || cIdx < 0 || cIdx >= cQueue.length) {
        const active = currentTrackRef.current;
        const nextCtx = active ? [active, track] : [track];
        contextQueueRef.current = nextCtx;
        contextIndexRef.current = 0;
        if (!shuffleRef.current) {
          naturalContextQueueRef.current = nextCtx;
        }
        setContextQueue(nextCtx);
        setContextIndex(0);
        return;
      }

      const current = cQueue[cIdx];
      const before = cQueue.slice(0, cIdx);
      const after = cQueue.slice(cIdx + 1);

      if (repeatRef.current === "all") {
        const combined = [...after, ...before];
        const clamped = Math.max(
          0,
          Math.min(targetUpcomingIndex, combined.length)
        );
        combined.splice(clamped, 0, track);
        const nextCtx = [current, ...combined];
        contextQueueRef.current = nextCtx;
        contextIndexRef.current = 0;
        if (!shuffleRef.current) {
          naturalContextQueueRef.current = nextCtx;
        }
        setContextQueue(nextCtx);
        setContextIndex(0);
        return;
      }

      const nextAfter = [...after];
      const clamped = Math.max(
        0,
        Math.min(targetUpcomingIndex, nextAfter.length)
      );
      nextAfter.splice(clamped, 0, track);
      const nextCtx = [...before, current, ...nextAfter];
      contextQueueRef.current = nextCtx;
      if (!shuffleRef.current) {
        naturalContextQueueRef.current = nextCtx;
      }
      setContextQueue(nextCtx);
    },
    []
  );

  const clearUserQueue = useCallback(() => {
    userQueueRef.current = [];
    setUserQueue([]);
    showToast("Cleared Next in Queue.", "info");
  }, [showToast]);

  const playFromContextQueue = useCallback(
    (absoluteIndex: number) => {
      const cQueue = contextQueueRef.current;
      if (absoluteIndex < 0 || absoluteIndex >= cQueue.length) return;
      const target = cQueue[absoluteIndex];
      contextIndexRef.current = absoluteIndex;
      setContextIndex(absoluteIndex);
      activateTrack(target, true);
    },
    [activateTrack]
  );

  const removeFromContextQueue = useCallback((absoluteIndex: number) => {
    const targetTrack = contextQueueRef.current[absoluteIndex];
    setContextQueue((prev) => {
      if (absoluteIndex < 0 || absoluteIndex >= prev.length) return prev;
      const next = prev.filter((_, i) => i !== absoluteIndex);
      contextQueueRef.current = next;
      return next;
    });
    if (targetTrack) {
      naturalContextQueueRef.current = naturalContextQueueRef.current.filter(
        (t) => t.id !== targetTrack.id
      );
    }
    setContextIndex((prevIdx) => {
      const nextIdx = absoluteIndex < prevIdx ? prevIdx - 1 : prevIdx;
      contextIndexRef.current = nextIdx;
      return nextIdx;
    });
  }, []);

  const clearAllQueues = useCallback(() => {
    const active = currentTrackRef.current;
    userQueueRef.current = [];
    setUserQueue([]);
    const nextCtx = active ? [active] : [];
    const nextIdx = active ? 0 : -1;
    naturalContextQueueRef.current = nextCtx;
    contextQueueRef.current = nextCtx;
    contextIndexRef.current = nextIdx;
    setContextQueue(nextCtx);
    setContextIndex(nextIdx);
    showToast("Queue cleared.", "info");
  }, [showToast]);

  const togglePlay = useCallback(() => {
    if (!currentTrackRef.current) return;
    if (isPlaying) {
      controllerRef.current?.pause();
    } else {
      controllerRef.current?.play();
    }
  }, [isPlaying]);

  const seekTo = useCallback(
    (seconds: number) => {
      const active = currentTrackRef.current;
      if (!active) return;
      const maxDur = duration > 0 ? duration : active.duration_sec || 0;
      const clamped = Math.max(0, maxDur > 0 ? Math.min(seconds, maxDur) : seconds);
      controllerRef.current?.seekTo(clamped);
      setCurrentTime(clamped);
    },
    [duration]
  );

  const seekBy = useCallback(
    (deltaSeconds: number) => {
      if (!currentTrackRef.current) return;
      const now = controllerRef.current?.getCurrentTime() ?? currentTime;
      seekTo(now + deltaSeconds);
    },
    [currentTime, seekTo]
  );

  const playNext = useCallback(
    (autoAdvance = false) => {
      const active = currentTrackRef.current;
      const repeatMode = repeatRef.current;
      const uQueue = userQueueRef.current;
      const cQueue = contextQueueRef.current;
      const cIdx = contextIndexRef.current;

      // 1. Repeat One on natural track end: cleanly restart from 0:00 and keep playing
      if (autoAdvance && repeatMode === "one" && active) {
        setCurrentTime(0);
        setIsPlaying(true);
        controllerRef.current?.restart();
        return;
      }

      // 2. Prioritize explicit user queue ("Next in Queue")
      if (uQueue.length > 0) {
        const [nextItem, ...rest] = uQueue;
        userQueueRef.current = rest;
        setUserQueue(rest);
        activateTrack(nextItem, true);
        return;
      }

      // 3. Context queue ("Next Up" — already deterministically ordered for Shuffle when enabled)
      if (cQueue.length === 0) {
        if (repeatMode === "all" && active) {
          setCurrentTime(0);
          setIsPlaying(true);
          controllerRef.current?.restart();
        } else {
          setIsPlaying(false);
        }
        return;
      }

      const nextIdx = cIdx + 1;
      if (nextIdx < cQueue.length) {
        contextIndexRef.current = nextIdx;
        setContextIndex(nextIdx);
        activateTrack(cQueue[nextIdx], true);
      } else if (repeatMode === "all") {
        // Wrap cleanly to first track — matching the wrapped Next Up list shown in Queue
        const wrapTarget = cQueue[0];
        contextIndexRef.current = 0;
        setContextIndex(0);
        if (active && wrapTarget.id === active.id) {
          setCurrentTime(0);
          setIsPlaying(true);
          controllerRef.current?.restart();
        } else {
          activateTrack(wrapTarget, true);
        }
      } else {
        setIsPlaying(false);
      }
    },
    [activateTrack]
  );

  const playPrevious = useCallback(() => {
    const active = currentTrackRef.current;
    if (!active) return;
    const now = controllerRef.current?.getCurrentTime() ?? currentTime;
    if (now > 3) {
      seekTo(0);
      return;
    }

    const cQueue = contextQueueRef.current;
    const cIdx = contextIndexRef.current;
    const repeatMode = repeatRef.current;

    if (historyRef.current.length > 0) {
      const prevTrack = historyRef.current[historyRef.current.length - 1];
      historyRef.current = historyRef.current.slice(0, -1);
      const foundInContext = cQueue.findIndex((t) => t.id === prevTrack.id);
      if (foundInContext >= 0) {
        contextIndexRef.current = foundInContext;
        setContextIndex(foundInContext);
      }
      activateTrack(prevTrack, false);
      return;
    }

    const prevIdx = cIdx - 1;
    if (prevIdx >= 0 && cQueue[prevIdx]) {
      contextIndexRef.current = prevIdx;
      setContextIndex(prevIdx);
      activateTrack(cQueue[prevIdx], false);
    } else if (repeatMode === "all" && cQueue.length > 0) {
      const last = cQueue.length - 1;
      contextIndexRef.current = last;
      setContextIndex(last);
      activateTrack(cQueue[last], false);
    } else {
      seekTo(0);
    }
  }, [activateTrack, currentTime, seekTo]);

  const setVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setVolumeState(clamped);
    window.localStorage.setItem("studioflow-volume", String(clamped));
    if (clamped > 0) setIsMuted(false);
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => !prev);
  }, []);

  const toggleShuffle = useCallback(() => {
    setShuffle((prev) => {
      const next = !prev;
      shuffleRef.current = next;

      const currentList = contextQueueRef.current;
      const active = currentTrackRef.current;

      if (next) {
        // Snapshot natural order before shuffling so turning Shuffle OFF restores it cleanly
        if (naturalContextQueueRef.current.length === 0 && currentList.length > 0) {
          naturalContextQueueRef.current = [...currentList];
        }
        if (currentList.length > 1) {
          const anchor = active ?? currentList[Math.max(0, contextIndexRef.current)];
          const others = currentList.filter((t) => t.id !== anchor?.id);
          const shuffled = anchor
            ? [anchor, ...shuffleTracks(others)]
            : shuffleTracks(currentList);
          contextQueueRef.current = shuffled;
          contextIndexRef.current = 0;
          setContextQueue(shuffled);
          setContextIndex(0);
        }
      } else {
        const currentIds = new Set(currentList.map((t) => t.id));
        const restored = naturalContextQueueRef.current.filter((t) =>
          currentIds.has(t.id)
        );
        if (restored.length > 0) {
          const anchorIdx = active
            ? restored.findIndex((t) => t.id === active.id)
            : 0;
          const resolvedIdx = anchorIdx >= 0 ? anchorIdx : 0;
          contextQueueRef.current = restored;
          contextIndexRef.current = resolvedIdx;
          setContextQueue(restored);
          setContextIndex(resolvedIdx);
        }
      }

      return next;
    });
  }, []);

  const cycleRepeat = useCallback(() => {
    setRepeat((prev) => {
      const next: RepeatMode =
        prev === "off" ? "all" : prev === "all" ? "one" : "off";
      repeatRef.current = next;
      return next;
    });
  }, []);

  const setLoopPointA = useCallback(() => {
    if (!currentTrackRef.current) return;
    const now = Number((controllerRef.current?.getCurrentTime() ?? currentTime).toFixed(2));
    setAbLoop((prev) => {
      const next: ABLoopState =
        prev.end !== null && prev.end > now + 0.1
          ? { start: now, end: prev.end, active: prev.active }
          : { start: now, end: null, active: false };
      abLoopRef.current = next;
      return next;
    });
  }, [currentTime]);

  const setLoopPointB = useCallback(() => {
    if (!currentTrackRef.current) return;
    const now = Number((controllerRef.current?.getCurrentTime() ?? currentTime).toFixed(2));
    setAbLoop((prev) => {
      const startPoint = prev.start ?? 0;
      if (Math.abs(now - startPoint) < 0.15) {
        showToast("Loop points A and B must be at least 0.2s apart.", "info");
        return prev;
      }
      const start = Math.min(startPoint, now);
      const end = Math.max(startPoint, now);
      const next: ABLoopState = { start, end, active: true };
      abLoopRef.current = next;
      return next;
    });
  }, [currentTime, showToast]);

  const toggleABLoop = useCallback(() => {
    if (!currentTrackRef.current) return;
    const now = Number((controllerRef.current?.getCurrentTime() ?? currentTime).toFixed(2));
    const loop = abLoopRef.current;

    if (loop.start !== null && loop.end !== null && loop.end > loop.start) {
      const nextActive = !loop.active;
      const next: ABLoopState = { ...loop, active: nextActive };
      abLoopRef.current = next;
      setAbLoop(next);
      if (nextActive && (now < loop.start || now >= loop.end)) {
        seekTo(loop.start);
      }
      return;
    }

    if (loop.start === null) {
      const next: ABLoopState = { start: now, end: null, active: false };
      abLoopRef.current = next;
      setAbLoop(next);
      showToast("Loop point A set. Press L again or click Set B to start looping.", "info");
      return;
    }

    if (now > loop.start + 0.15) {
      const next: ABLoopState = { start: loop.start, end: now, active: true };
      abLoopRef.current = next;
      setAbLoop(next);
      showToast("A-B Loop enabled.", "success");
    } else {
      showToast("Seek past point A before setting point B.", "info");
    }
  }, [currentTime, seekTo, showToast]);

  const clearABLoop = useCallback(() => {
    resetABLoop();
  }, [resetABLoop]);

  const setABLoopBounds = useCallback((start: number, end: number) => {
    const cleanStart = Math.max(0, Number(start.toFixed(2)));
    const cleanEnd = Math.max(cleanStart + 0.15, Number(end.toFixed(2)));
    setAbLoop((prev) => {
      const next: ABLoopState = {
        start: cleanStart,
        end: cleanEnd,
        active: prev.active,
      };
      abLoopRef.current = next;
      return next;
    });
  }, []);

  const syncTrackUpdate = useCallback((updated: Track) => {
    setCurrentTrack((prev) => {
      const next = prev?.id === updated.id ? updated : prev;
      currentTrackRef.current = next;
      return next;
    });
    setUserQueue((prev) => {
      const next = prev.map((t) => (t.id === updated.id ? updated : t));
      userQueueRef.current = next;
      return next;
    });
    setContextQueue((prev) => {
      const next = prev.map((t) => (t.id === updated.id ? updated : t));
      contextQueueRef.current = next;
      return next;
    });
    naturalContextQueueRef.current = naturalContextQueueRef.current.map((t) =>
      t.id === updated.id ? updated : t
    );
    historyRef.current = historyRef.current.map((t) => (t.id === updated.id ? updated : t));
  }, []);

  const toggleTrackLike = useCallback(
    async (trackId: string, explicitState?: boolean): Promise<TrackLikeResponse | null> => {
      try {
        const res = await api.toggleTrackLike(trackId, explicitState);
        const applyPatch = (t: Track): Track =>
          t.id === trackId
            ? { ...t, is_liked: res.is_liked, liked_at: res.liked_at }
            : t;
        setCurrentTrack((prev) => {
          const next = prev ? applyPatch(prev) : prev;
          currentTrackRef.current = next;
          return next;
        });
        setUserQueue((prev) => {
          const next = prev.map(applyPatch);
          userQueueRef.current = next;
          return next;
        });
        setContextQueue((prev) => {
          const next = prev.map(applyPatch);
          contextQueueRef.current = next;
          return next;
        });
        naturalContextQueueRef.current = naturalContextQueueRef.current.map(applyPatch);
        historyRef.current = historyRef.current.map(applyPatch);
        return res;
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Failed to update Liked Songs.",
          "error"
        );
        return null;
      }
    },
    [showToast]
  );

  const removeTrackFromPlayer = useCallback(
    (trackId: string) => {
      setUserQueue((prev) => {
        const next = prev.filter((t) => t.id !== trackId);
        userQueueRef.current = next;
        return next;
      });
      setContextQueue((prev) => {
        const idx = prev.findIndex((t) => t.id === trackId);
        if (idx >= 0 && idx < contextIndexRef.current) {
          const nextIdx = Math.max(0, contextIndexRef.current - 1);
          contextIndexRef.current = nextIdx;
          setContextIndex(nextIdx);
        }
        const next = prev.filter((t) => t.id !== trackId);
        contextQueueRef.current = next;
        return next;
      });
      naturalContextQueueRef.current = naturalContextQueueRef.current.filter(
        (t) => t.id !== trackId
      );
      historyRef.current = historyRef.current.filter((t) => t.id !== trackId);

      if (currentTrackRef.current?.id === trackId) {
        controllerRef.current?.pause();
        currentTrackRef.current = null;
        setCurrentTrack(null);
        setIsPlaying(false);
        setCurrentTime(0);
        setDuration(0);
        setPeaks(null);
        setIsFullscreenOpen(false);
        setIsLyricsOpen(false);
        resetABLoop();
      }
    },
    [resetABLoop]
  );

  const upcomingContextTracks = useMemo<UpcomingContextItem[]>(() => {
    if (contextQueue.length === 0 || contextIndex < 0) return [];
    const list: UpcomingContextItem[] = [];
    for (let i = contextIndex + 1; i < contextQueue.length; i++) {
      list.push({ track: contextQueue[i], absoluteIndex: i, wrapped: false });
    }
    if (repeat === "all" && contextQueue.length > 1) {
      for (let i = 0; i < contextIndex; i++) {
        list.push({ track: contextQueue[i], absoluteIndex: i, wrapped: true });
      }
    }
    return list;
  }, [contextIndex, contextQueue, repeat]);

  const upcomingPreviewTracks = useMemo<UpcomingPreviewItem[]>(() => {
    const combined: UpcomingPreviewItem[] = [
      ...userQueue.map((track, idx) => ({
        track,
        source: "user" as const,
        index: idx,
      })),
      ...upcomingContextTracks.map(({ track, absoluteIndex, wrapped }) => ({
        track,
        source: "context" as const,
        index: absoluteIndex,
        wrapped,
      })),
    ];
    return combined.slice(0, 3);
  }, [userQueue, upcomingContextTracks]);

  const totalUpcomingCount = userQueue.length + upcomingContextTracks.length;

  const nextTrack = useMemo(() => {
    if (userQueue.length > 0) return userQueue[0];
    if (upcomingContextTracks.length > 0) return upcomingContextTracks[0].track;
    if (repeat === "all" && contextQueue.length > 0) return contextQueue[0];
    return null;
  }, [contextQueue, repeat, upcomingContextTracks, userQueue]);

  const activeStemMixerPlayback = Boolean(
    currentTrack &&
      currentStems?.status === "completed" &&
      currentStems.stems.length > 0 &&
      stemMixerEnabled &&
      transposeSemitones === 0
  );

  // Native Windows 11 Quick Settings & Lock Screen Media Controls (SMTC via navigator.mediaSession)
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    if (!currentTrack) {
      try {
        ms.metadata = null;
        ms.playbackState = "none";
      } catch {
        // Non-blocking
      }
      return;
    }

    let cancelled = false;
    const coverUrl = getCoverUrl(currentTrack);
    const title = currentTrack.title || "Untitled Track";
    const artist = currentTrack.artist || "Unknown Artist";
    const album =
      currentTrack.album && currentTrack.album !== "Unknown Album"
        ? currentTrack.album
        : "StudioFlow";

    // Immediately set metadata with absolute cover URL (or icon) so SMTC appears instantly
    try {
      const immediateArt: MediaImage[] = coverUrl
        ? [{ src: coverUrl, sizes: "512x512", type: "image/jpeg" }]
        : [
            {
              src: `${window.location.origin}/studioflow-icon.png`,
              sizes: "256x256",
              type: "image/png",
            },
          ];
      ms.metadata = new MediaMetadata({
        title,
        artist,
        album,
        artwork: immediateArt,
      });
    } catch {
      // Non-blocking
    }

    // Upgrade to cached 512x512 raster data URI so Chromium SMTC reliably renders artwork on Windows 11
    void resolveSmtcArtwork(coverUrl).then((artwork) => {
      if (cancelled || currentTrackRef.current?.id !== currentTrack.id) return;
      try {
        ms.metadata = new MediaMetadata({
          title,
          artist,
          album,
          artwork,
        });
      } catch {
        // Non-blocking
      }
    });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.album, currentTrack?.cover_url]);

  // Sync SMTC playbackState ("playing" | "paused" | "none")
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.playbackState = !currentTrack
        ? "none"
        : isPlaying
          ? "playing"
          : "paused";
    } catch {
      // Non-blocking
    }
  }, [currentTrack?.id, isPlaying]);

  // Sync SMTC position state safely (guarded against NaN/Infinity/0 duration)
  const lastSmtcPosUpdateRef = useRef<number>(0);
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    if (typeof ms.setPositionState !== "function") return;
    if (!currentTrack || !Number.isFinite(duration) || duration <= 0) return;

    const now = performance.now();
    // Throttle routine 60fps currentTime ticks to every 1.2s while always letting seek/rate/play jumps pass
    if (isPlaying && now - lastSmtcPosUpdateRef.current < 1200) return;
    lastSmtcPosUpdateRef.current = now;

    const safePos = Math.max(0, Math.min(duration, Number.isFinite(currentTime) ? currentTime : 0));
    const safeRate =
      Number.isFinite(playbackSpeed) && playbackSpeed > 0 ? playbackSpeed : 1.0;

    try {
      ms.setPositionState({
        duration,
        playbackRate: safeRate,
        position: safePos,
      });
    } catch {
      // Ignore browser/platform setPositionState validation quirks
    }
  }, [currentTrack?.id, duration, playbackSpeed, isPlaying, currentTime]);

  // Register all Windows SMTC / hardware media key action handlers safely
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const setHandler = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Unsupported action on this runtime
      }
    };

    setHandler("play", () => {
      if (!currentTrackRef.current) return;
      controllerRef.current?.play();
      setIsPlaying(true);
    });
    setHandler("pause", () => {
      controllerRef.current?.pause();
      setIsPlaying(false);
    });
    setHandler("previoustrack", () => {
      playPrevious();
    });
    setHandler("nexttrack", () => {
      playNext(false);
    });
    setHandler("seekbackward", (details) => {
      if (!currentTrackRef.current) return;
      const offset =
        typeof details?.seekOffset === "number" && details.seekOffset > 0
          ? details.seekOffset
          : 5;
      seekBy(-offset);
    });
    setHandler("seekforward", (details) => {
      if (!currentTrackRef.current) return;
      const offset =
        typeof details?.seekOffset === "number" && details.seekOffset > 0
          ? details.seekOffset
          : 5;
      seekBy(offset);
    });
    setHandler("seekto", (details) => {
      if (!currentTrackRef.current) return;
      if (typeof details?.seekTime === "number" && Number.isFinite(details.seekTime)) {
        lastSmtcPosUpdateRef.current = 0;
        seekTo(details.seekTime);
      }
    });
    setHandler("stop", () => {
      controllerRef.current?.pause();
      setIsPlaying(false);
      if (currentTrackRef.current) {
        seekTo(0);
      }
    });

    return () => {
      const actions: MediaSessionAction[] = [
        "play",
        "pause",
        "previoustrack",
        "nexttrack",
        "seekbackward",
        "seekforward",
        "seekto",
        "stop",
      ];
      actions.forEach((act) => setHandler(act, null));
    };
  }, [playPrevious, playNext, seekBy, seekTo]);

  // Global customizable keyboard shortcuts (blocked while typing or recording shortcuts)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isRecordingShortcut) return;

      if (event.code === "Escape" && isFullscreenOpenRef.current) {
        event.preventDefault();
        setIsFullscreenOpen(false);
        return;
      }

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (matchesShortcut(event, shortcuts.playPause)) {
        if (!currentTrackRef.current) return;
        event.preventDefault();
        togglePlay();
      } else if (matchesShortcut(event, shortcuts.nextTrack)) {
        if (!currentTrackRef.current) return;
        event.preventDefault();
        playNext(false);
      } else if (matchesShortcut(event, shortcuts.prevTrack)) {
        if (!currentTrackRef.current) return;
        event.preventDefault();
        playPrevious();
      } else if (matchesShortcut(event, shortcuts.seekForward)) {
        if (!currentTrackRef.current) return;
        event.preventDefault();
        seekBy(5);
      } else if (matchesShortcut(event, shortcuts.seekBackward)) {
        if (!currentTrackRef.current) return;
        event.preventDefault();
        seekBy(-5);
      } else if (matchesShortcut(event, shortcuts.toggleFullscreen)) {
        if (!currentTrackRef.current && !isFullscreenOpenRef.current) return;
        event.preventDefault();
        toggleFullscreen();
      } else if (matchesShortcut(event, shortcuts.toggleABLoop)) {
        if (!currentTrackRef.current) return;
        event.preventDefault();
        toggleABLoop();
      } else if (matchesShortcut(event, shortcuts.toggleMute)) {
        event.preventDefault();
        toggleMute();
      } else if (matchesShortcut(event, shortcuts.volumeUp)) {
        event.preventDefault();
        setVolume(Math.min(1, Math.round((volume + 0.05) * 100) / 100));
      } else if (matchesShortcut(event, shortcuts.volumeDown)) {
        event.preventDefault();
        setVolume(Math.max(0, Math.round((volume - 0.05) * 100) / 100));
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    isRecordingShortcut,
    shortcuts,
    volume,
    setIsFullscreenOpen,
    toggleFullscreen,
    togglePlay,
    playNext,
    playPrevious,
    seekBy,
    toggleABLoop,
    toggleMute,
    setVolume,
  ]);

  const coreValue = useMemo<PlayerCoreContextValue>(
    () => ({
      currentTrack,
      userQueue,
      contextQueue,
      contextIndex,
      contextSourceLabel,
      upcomingContextTracks,
      upcomingPreviewTracks,
      totalUpcomingCount,
      nextTrack,
      isPlaying,
      volume,
      isMuted,
      shuffle,
      repeat,
      abLoop,
      peaks,
      artworkPalette,
      isWaveformOpen,
      isFullscreenOpen,
      isLyricsOpen,
      isChordsOpen,
      isStemsOpen,
      isSheetOpen,
      currentLyrics,
      lyricsLoading,
      currentAnalysis,
      analysisLoading,
      currentStems,
      stemsLoading,
      currentSheets,
      sheetsLoading,
      stemMixerEnabled,
      stemMixerState,
      activeStemMixerPlayback,
      transposeSemitones,
      isTransposing,
      playbackSpeed,
      enharmonicPref,
      chordOffsetMs,
      showRomanization,
      getPreciseAudioTime,
      setChordOffsetMs,
      stepChordOffset,
      resetChordOffset,
      setShowRomanization,
      toggleRomanization,
      setIsWaveformOpen,
      toggleWaveform,
      setIsFullscreenOpen,
      toggleFullscreen,
      setIsLyricsOpen,
      toggleLyrics,
      setIsChordsOpen,
      toggleChords,
      setIsStemsOpen,
      toggleStems,
      setIsSheetOpen,
      toggleSheet,
      setStemMixerEnabled,
      prepareStemReseparation,
      setStemVolume,
      toggleStemMute,
      toggleStemSolo,
      applyStemPreset,
      setTransposeSemitones,
      setIsTransposingState: setIsTransposing,
      stepTranspose,
      resetTranspose,
      setPlaybackSpeed,
      stepPlaybackSpeed,
      resetPlaybackSpeed,
      setEnharmonicPref,
      toggleEnharmonicPref,
      saveOnlineLyrics,
      updateLyricsOffset,
      clearCurrentLyrics,
      refreshCurrentLyrics,
      refreshCurrentAnalysis,
      switchChordMode,
      toggleTrackLike,
      refreshCurrentStems,
      refreshCurrentSheets,
      setPeaks,
      registerController,
      setIsPlayingState: setIsPlaying,
      setCurrentTimeState: setCurrentTime,
      setDurationState: setDuration,
      playTrack,
      playNextInQueue,
      addToQueue,
      playNextTracks,
      addToQueueTracks,
      playFromUserQueue,
      removeFromUserQueue,
      reorderUserQueue,
      reorderManualQueue,
      reorderUpcomingQueue,
      moveUpcomingToManualQueue,
      moveManualToUpcomingQueue,
      clearUserQueue,
      playFromContextQueue,
      removeFromContextQueue,
      clearAllQueues,
      togglePlay,
      playNext,
      playPrevious,
      seekTo,
      seekBy,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      setLoopPointA,
      setLoopPointB,
      toggleABLoop,
      clearABLoop,
      setABLoopBounds,
      syncTrackUpdate,
      removeTrackFromPlayer,
    }),
    [
      currentTrack,
      userQueue,
      contextQueue,
      contextIndex,
      contextSourceLabel,
      upcomingContextTracks,
      upcomingPreviewTracks,
      totalUpcomingCount,
      nextTrack,
      isPlaying,
      volume,
      isMuted,
      shuffle,
      repeat,
      abLoop,
      peaks,
      artworkPalette,
      isWaveformOpen,
      isFullscreenOpen,
      isLyricsOpen,
      isChordsOpen,
      isStemsOpen,
      isSheetOpen,
      currentLyrics,
      lyricsLoading,
      currentAnalysis,
      analysisLoading,
      currentStems,
      stemsLoading,
      currentSheets,
      sheetsLoading,
      stemMixerEnabled,
      stemMixerState,
      activeStemMixerPlayback,
      transposeSemitones,
      isTransposing,
      playbackSpeed,
      enharmonicPref,
      chordOffsetMs,
      showRomanization,
      getPreciseAudioTime,
      setChordOffsetMs,
      stepChordOffset,
      resetChordOffset,
      setShowRomanization,
      toggleRomanization,
      toggleWaveform,
      setIsFullscreenOpen,
      toggleFullscreen,
      toggleLyrics,
      toggleChords,
      toggleStems,
      toggleSheet,
      prepareStemReseparation,
      setStemVolume,
      toggleStemMute,
      toggleStemSolo,
      applyStemPreset,
      setTransposeSemitones,
      stepTranspose,
      resetTranspose,
      setPlaybackSpeed,
      stepPlaybackSpeed,
      resetPlaybackSpeed,
      setEnharmonicPref,
      toggleEnharmonicPref,
      saveOnlineLyrics,
      updateLyricsOffset,
      clearCurrentLyrics,
      refreshCurrentLyrics,
      refreshCurrentAnalysis,
      switchChordMode,
      toggleTrackLike,
      refreshCurrentStems,
      refreshCurrentSheets,
      registerController,
      playTrack,
      playNextInQueue,
      addToQueue,
      playNextTracks,
      addToQueueTracks,
      playFromUserQueue,
      removeFromUserQueue,
      reorderUserQueue,
      reorderManualQueue,
      reorderUpcomingQueue,
      moveUpcomingToManualQueue,
      moveManualToUpcomingQueue,
      clearUserQueue,
      playFromContextQueue,
      removeFromContextQueue,
      clearAllQueues,
      togglePlay,
      playNext,
      playPrevious,
      seekTo,
      seekBy,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      setLoopPointA,
      setLoopPointB,
      toggleABLoop,
      clearABLoop,
      setABLoopBounds,
      syncTrackUpdate,
      removeTrackFromPlayer,
    ]
  );

  const timeValue = useMemo<PlaybackTimeContextValue>(
    () => ({ currentTime, duration }),
    [currentTime, duration]
  );

  return (
    <PlayerCoreContext.Provider value={coreValue}>
      <PlaybackTimeContext.Provider value={timeValue}>
        {children}
      </PlaybackTimeContext.Provider>
    </PlayerCoreContext.Provider>
  );
}

/**
 * Subscribe only to core player state & actions (immune to 60fps currentTime/duration ticks).
 * Use in Sidebar, TrackList, Library views, and static chrome for zero wasted re-renders.
 */
export function usePlayerCore(): PlayerCoreContextValue {
  const ctx = useContext(PlayerCoreContext);
  if (!ctx) throw new Error("usePlayerCore must be used inside PlayerProvider");
  return ctx;
}

/** Subscribe only to high-frequency playback time (`currentTime`, `duration`). */
export function usePlaybackTime(): PlaybackTimeContextValue {
  return useContext(PlaybackTimeContext);
}

/** Full player hook (core state + live `currentTime`/`duration`) for time-synced views. */
export function usePlayer(): PlayerContextValue {
  const core = usePlayerCore();
  const time = usePlaybackTime();
  return useMemo(() => ({ ...core, ...time }), [core, time]);
}
