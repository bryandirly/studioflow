"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ABLoopState, RepeatMode, Track } from "@/types/studioflow";
import { useToast } from "@/context/ToastContext";

export interface AudioController {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  getCurrentTime: () => number;
}

interface PlayerContextValue {
  queue: Track[];
  queueIndex: number;
  currentTrack: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  abLoop: ABLoopState;
  isQueueOpen: boolean;
  setIsQueueOpen: React.Dispatch<React.SetStateAction<boolean>>;
  registerController: (controller: AudioController | null) => void;
  setIsPlayingState: (playing: boolean) => void;
  setCurrentTimeState: (time: number) => void;
  setDurationState: (dur: number) => void;
  playTrack: (track: Track, contextQueue?: Track[]) => void;
  playFromQueue: (index: number) => void;
  addToQueue: (track: Track) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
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

const PlayerContext = createContext<PlayerContextValue | null>(null);

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { showToast } = useToast();
  const [queue, setQueue] = useState<Track[]>([]);
  const [queueIndex, setQueueIndex] = useState<number>(-1);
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
  const [isQueueOpen, setIsQueueOpen] = useState<boolean>(false);

  const controllerRef = useRef<AudioController | null>(null);
  const currentTrack = queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null;

  useEffect(() => {
    const savedVol = window.localStorage.getItem("studioflow-volume");
    if (savedVol !== null) {
      const parsed = Number(savedVol);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
        setVolumeState(parsed);
      }
    }
  }, []);

  const registerController = useCallback((controller: AudioController | null) => {
    controllerRef.current = controller;
  }, []);

  const resetABLoop = useCallback(() => {
    setAbLoop({ start: null, end: null, active: false });
  }, []);

  const playTrack = useCallback(
    (track: Track, contextQueue?: Track[]) => {
      if (currentTrack?.id === track.id && (!contextQueue || contextQueue.length === 0)) {
        if (isPlaying) {
          controllerRef.current?.pause();
        } else {
          controllerRef.current?.play();
        }
        return;
      }

      resetABLoop();
      setCurrentTime(0);
      setDuration(track.duration_sec || 0);

      if (contextQueue && contextQueue.length > 0) {
        const idx = contextQueue.findIndex((t) => t.id === track.id);
        if (idx >= 0) {
          setQueue(contextQueue);
          setQueueIndex(idx);
          setIsPlaying(true);
          return;
        }
      }

      setQueue([track]);
      setQueueIndex(0);
      setIsPlaying(true);
    },
    [currentTrack?.id, isPlaying, resetABLoop]
  );

  const playFromQueue = useCallback(
    (index: number) => {
      if (index < 0 || index >= queue.length) return;
      resetABLoop();
      setCurrentTime(0);
      setDuration(queue[index].duration_sec || 0);
      setQueueIndex(index);
      setIsPlaying(true);
    },
    [queue, resetABLoop]
  );

  const addToQueue = useCallback(
    (track: Track) => {
      setQueue((prev) => {
        if (prev.length === 0) {
          setQueueIndex(0);
          setDuration(track.duration_sec || 0);
          return [track];
        }
        return [...prev, track];
      });
      showToast(`Added "${track.title}" to queue.`, "info");
    },
    [showToast]
  );

  const removeFromQueue = useCallback(
    (index: number) => {
      setQueue((prev) => {
        if (index < 0 || index >= prev.length) return prev;
        const next = prev.filter((_, i) => i !== index);
        if (next.length === 0) {
          setQueueIndex(-1);
          setIsPlaying(false);
          setCurrentTime(0);
          setDuration(0);
          resetABLoop();
        } else if (index < queueIndex) {
          setQueueIndex((q) => Math.max(0, q - 1));
        } else if (index === queueIndex) {
          const clamped = Math.min(index, next.length - 1);
          setQueueIndex(clamped);
          setCurrentTime(0);
          resetABLoop();
        }
        return next;
      });
    },
    [queueIndex, resetABLoop]
  );

  const clearQueue = useCallback(() => {
    controllerRef.current?.pause();
    setQueue([]);
    setQueueIndex(-1);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    resetABLoop();
  }, [resetABLoop]);

  const togglePlay = useCallback(() => {
    if (!currentTrack) return;
    if (isPlaying) {
      controllerRef.current?.pause();
    } else {
      controllerRef.current?.play();
    }
  }, [currentTrack, isPlaying]);

  const seekTo = useCallback(
    (seconds: number) => {
      if (!currentTrack) return;
      const maxDur = duration > 0 ? duration : currentTrack.duration_sec || 0;
      const clamped = Math.max(0, maxDur > 0 ? Math.min(seconds, maxDur) : seconds);
      controllerRef.current?.seekTo(clamped);
      setCurrentTime(clamped);
    },
    [currentTrack, duration]
  );

  const seekBy = useCallback(
    (deltaSeconds: number) => {
      if (!currentTrack) return;
      const now = controllerRef.current?.getCurrentTime() ?? currentTime;
      seekTo(now + deltaSeconds);
    },
    [currentTrack, currentTime, seekTo]
  );

  const playNext = useCallback(
    (autoAdvance = false) => {
      if (queue.length === 0) return;

      if (autoAdvance && repeat === "one") {
        seekTo(0);
        controllerRef.current?.play();
        return;
      }

      if (shuffle && queue.length > 1) {
        let nextIdx = queueIndex;
        while (nextIdx === queueIndex) {
          nextIdx = Math.floor(Math.random() * queue.length);
        }
        resetABLoop();
        setCurrentTime(0);
        setDuration(queue[nextIdx].duration_sec || 0);
        setQueueIndex(nextIdx);
        setIsPlaying(true);
        return;
      }

      const nextIdx = queueIndex + 1;
      if (nextIdx < queue.length) {
        resetABLoop();
        setCurrentTime(0);
        setDuration(queue[nextIdx].duration_sec || 0);
        setQueueIndex(nextIdx);
        setIsPlaying(true);
      } else if (repeat === "all") {
        resetABLoop();
        setCurrentTime(0);
        setDuration(queue[0].duration_sec || 0);
        setQueueIndex(0);
        setIsPlaying(true);
      } else {
        setIsPlaying(false);
      }
    },
    [queue, queueIndex, repeat, shuffle, resetABLoop, seekTo]
  );

  const playPrevious = useCallback(() => {
    if (queue.length === 0) return;
    const now = controllerRef.current?.getCurrentTime() ?? currentTime;
    if (now > 3) {
      seekTo(0);
      return;
    }

    const prevIdx = queueIndex - 1;
    if (prevIdx >= 0) {
      resetABLoop();
      setCurrentTime(0);
      setDuration(queue[prevIdx].duration_sec || 0);
      setQueueIndex(prevIdx);
      setIsPlaying(true);
    } else if (repeat === "all") {
      const last = queue.length - 1;
      resetABLoop();
      setCurrentTime(0);
      setDuration(queue[last].duration_sec || 0);
      setQueueIndex(last);
      setIsPlaying(true);
    } else {
      seekTo(0);
    }
  }, [queue, queueIndex, currentTime, repeat, resetABLoop, seekTo]);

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
    setShuffle((prev) => !prev);
  }, []);

  const cycleRepeat = useCallback(() => {
    setRepeat((prev) => (prev === "off" ? "all" : prev === "all" ? "one" : "off"));
  }, []);

  const setLoopPointA = useCallback(() => {
    if (!currentTrack) return;
    const now = Number((controllerRef.current?.getCurrentTime() ?? currentTime).toFixed(2));
    setAbLoop((prev) => {
      if (prev.end !== null && prev.end > now + 0.1) {
        return { start: now, end: prev.end, active: prev.active };
      }
      return { start: now, end: null, active: false };
    });
  }, [currentTrack, currentTime]);

  const setLoopPointB = useCallback(() => {
    if (!currentTrack) return;
    const now = Number((controllerRef.current?.getCurrentTime() ?? currentTime).toFixed(2));
    setAbLoop((prev) => {
      const startPoint = prev.start ?? 0;
      if (Math.abs(now - startPoint) < 0.15) {
        showToast("Loop points A and B must be at least 0.2s apart.", "info");
        return prev;
      }
      const start = Math.min(startPoint, now);
      const end = Math.max(startPoint, now);
      return { start, end, active: true };
    });
  }, [currentTrack, currentTime, showToast]);

  const toggleABLoop = useCallback(() => {
    if (!currentTrack) return;
    const now = Number((controllerRef.current?.getCurrentTime() ?? currentTime).toFixed(2));

    if (abLoop.start !== null && abLoop.end !== null && abLoop.end > abLoop.start) {
      const nextActive = !abLoop.active;
      setAbLoop((prev) => ({ ...prev, active: nextActive }));
      if (nextActive && (now < abLoop.start || now >= abLoop.end)) {
        seekTo(abLoop.start);
      }
      return;
    }

    if (abLoop.start === null) {
      setAbLoop({ start: now, end: null, active: false });
      showToast("Loop point A set. Press L again or click Set B to start looping.", "info");
      return;
    }

    if (now > abLoop.start + 0.15) {
      setAbLoop({ start: abLoop.start, end: now, active: true });
      showToast("A-B Loop enabled.", "success");
    } else {
      showToast("Seek past point A before setting point B.", "info");
    }
  }, [abLoop, currentTrack, currentTime, seekTo, showToast]);

  const clearABLoop = useCallback(() => {
    setAbLoop({ start: null, end: null, active: false });
  }, []);

  const setABLoopBounds = useCallback((start: number, end: number) => {
    const cleanStart = Math.max(0, Number(start.toFixed(2)));
    const cleanEnd = Math.max(cleanStart + 0.15, Number(end.toFixed(2)));
    setAbLoop((prev) => ({
      start: cleanStart,
      end: cleanEnd,
      active: prev.active,
    }));
  }, []);

  const syncTrackUpdate = useCallback((updated: Track) => {
    setQueue((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
  }, []);

  const removeTrackFromPlayer = useCallback(
    (trackId: string) => {
      setQueue((prev) => {
        const idxToRemove = prev.findIndex((t) => t.id === trackId);
        if (idxToRemove === -1) return prev;
        const next = prev.filter((t) => t.id !== trackId);
        if (next.length === 0) {
          controllerRef.current?.pause();
          setQueueIndex(-1);
          setIsPlaying(false);
          setCurrentTime(0);
          setDuration(0);
          resetABLoop();
        } else if (currentTrack?.id === trackId) {
          controllerRef.current?.pause();
          setQueueIndex(Math.min(queueIndex, next.length - 1));
          setIsPlaying(false);
          setCurrentTime(0);
          resetABLoop();
        } else if (idxToRemove < queueIndex) {
          setQueueIndex((q) => Math.max(0, q - 1));
        }
        return next;
      });
    },
    [currentTrack?.id, queueIndex, resetABLoop]
  );

  // Global keyboard shortcuts (Space, Left/Right Arrow, L, M)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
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
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.code === "Space") {
        if (!currentTrack) return;
        event.preventDefault();
        togglePlay();
      } else if (event.code === "ArrowRight") {
        if (!currentTrack) return;
        event.preventDefault();
        seekBy(5);
      } else if (event.code === "ArrowLeft") {
        if (!currentTrack) return;
        event.preventDefault();
        seekBy(-5);
      } else if (event.key.toLowerCase() === "l") {
        if (!currentTrack) return;
        event.preventDefault();
        toggleABLoop();
      } else if (event.key.toLowerCase() === "m") {
        event.preventDefault();
        toggleMute();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [currentTrack, togglePlay, seekBy, toggleABLoop, toggleMute]);

  return (
    <PlayerContext.Provider
      value={{
        queue,
        queueIndex,
        currentTrack,
        isPlaying,
        currentTime,
        duration,
        volume,
        isMuted,
        shuffle,
        repeat,
        abLoop,
        isQueueOpen,
        setIsQueueOpen,
        registerController,
        setIsPlayingState: setIsPlaying,
        setCurrentTimeState: setCurrentTime,
        setDurationState: setDuration,
        playTrack,
        playFromQueue,
        addToQueue,
        removeFromQueue,
        clearQueue,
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
      }}
    >
      {children}
    </PlayerContext.Provider>
  );
}

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error("usePlayer must be used inside PlayerProvider");
  return ctx;
}
