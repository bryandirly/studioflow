"use client";

import React, { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";
import {
  ListOrdered,
  Music,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { getCoverUrl, getStreamUrl } from "@/lib/api";
import { formatPreciseTime, formatTime } from "@/lib/format";

export function PlayerBar() {
  const {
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
    setIsPlayingState,
    setCurrentTimeState,
    setDurationState,
    togglePlay,
    playNext,
    playPrevious,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    setLoopPointA,
    setLoopPointB,
    toggleABLoop,
    clearABLoop,
    setABLoopBounds,
  } = usePlayer();
  const { theme } = useTheme();

  const waveformContainerRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<RegionsPlugin | null>(null);
  const abLoopRef = useRef(abLoop);
  const playNextRef = useRef(playNext);
  const setABLoopBoundsRef = useRef(setABLoopBounds);
  const [waveformReady, setWaveformReady] = useState(false);

  abLoopRef.current = abLoop;
  playNextRef.current = playNext;
  setABLoopBoundsRef.current = setABLoopBounds;

  // Initialize WaveSurfer bound to the real <audio> element (preserves HTTP Range seeking)
  useEffect(() => {
    const container = waveformContainerRef.current;
    const audioEl = audioRef.current;
    if (!container || !audioEl) return;

    const regions = RegionsPlugin.create();
    const ws = WaveSurfer.create({
      container,
      media: audioEl,
      height: 44,
      barWidth: 2,
      barGap: 1.5,
      barRadius: 2,
      cursorWidth: 2,
      normalize: true,
      waveColor: theme === "dark" ? "#3f3f46" : "#d4d4d8",
      progressColor: theme === "dark" ? "#60a5fa" : "#2563eb",
      cursorColor: theme === "dark" ? "#e4e4e7" : "#18181b",
      plugins: [regions],
    });

    wsRef.current = ws;
    regionsRef.current = regions;

    ws.on("ready", (dur) => {
      setWaveformReady(true);
      if (Number.isFinite(dur) && dur > 0) {
        setDurationState(dur);
      }
    });

    ws.on("decode", (dur) => {
      if (Number.isFinite(dur) && dur > 0) {
        setDurationState(dur);
      }
    });

    regions.on("region-updated", (region) => {
      if (region.id === "ab-loop") {
        setABLoopBoundsRef.current(region.start, region.end);
      }
    });

    const onPlay = () => setIsPlayingState(true);
    const onPause = () => setIsPlayingState(false);
    const onLoadedMeta = () => {
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        setDurationState(audioEl.duration);
      }
    };
    const onTimeUpdate = () => {
      const now = audioEl.currentTime;
      const loop = abLoopRef.current;
      if (loop.active && loop.start !== null && loop.end !== null && now >= loop.end) {
        audioEl.currentTime = loop.start;
        setCurrentTimeState(loop.start);
        return;
      }
      setCurrentTimeState(now);
    };
    const onEnded = () => {
      const loop = abLoopRef.current;
      if (loop.active && loop.start !== null && loop.end !== null) {
        audioEl.currentTime = loop.start;
        void audioEl.play().catch(() => {});
        return;
      }
      playNextRef.current(true);
    };

    audioEl.addEventListener("play", onPlay);
    audioEl.addEventListener("pause", onPause);
    audioEl.addEventListener("loadedmetadata", onLoadedMeta);
    audioEl.addEventListener("timeupdate", onTimeUpdate);
    audioEl.addEventListener("ended", onEnded);

    registerController({
      play: () => {
        void audioEl.play().catch(() => {});
      },
      pause: () => {
        audioEl.pause();
      },
      seekTo: (seconds: number) => {
        audioEl.currentTime = seconds;
      },
      getCurrentTime: () => audioEl.currentTime || 0,
    });

    return () => {
      registerController(null);
      audioEl.removeEventListener("play", onPlay);
      audioEl.removeEventListener("pause", onPause);
      audioEl.removeEventListener("loadedmetadata", onLoadedMeta);
      audioEl.removeEventListener("timeupdate", onTimeUpdate);
      audioEl.removeEventListener("ended", onEnded);
      ws.destroy();
      wsRef.current = null;
      regionsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // High-precision A-B loop check while playing (smoother than 250ms timeupdate)
  useEffect(() => {
    if (!isPlaying || !abLoop.active || abLoop.start === null || abLoop.end === null) {
      return;
    }
    let rafId = 0;
    const tick = () => {
      const audioEl = audioRef.current;
      const loop = abLoopRef.current;
      if (audioEl && loop.active && loop.start !== null && loop.end !== null) {
        if (audioEl.currentTime >= loop.end) {
          audioEl.currentTime = loop.start;
          setCurrentTimeState(loop.start);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, abLoop.active, abLoop.start, abLoop.end, setCurrentTimeState]);

  // Update WaveSurfer palette on Light/Dark theme switch
  useEffect(() => {
    wsRef.current?.setOptions({
      waveColor: theme === "dark" ? "#3f3f46" : "#d4d4d8",
      progressColor: theme === "dark" ? "#60a5fa" : "#2563eb",
      cursorColor: theme === "dark" ? "#e4e4e7" : "#18181b",
    });
  }, [theme]);

  // Load new track when currentTrack changes
  useEffect(() => {
    const audioEl = audioRef.current;
    const ws = wsRef.current;
    if (!audioEl || !ws) return;

    regionsRef.current?.clearRegions();
    setWaveformReady(false);

    if (!currentTrack) {
      audioEl.pause();
      audioEl.removeAttribute("src");
      audioEl.load();
      ws.empty();
      return;
    }

    const url = getStreamUrl(currentTrack.id);
    audioEl.src = url;
    audioEl.volume = isMuted ? 0 : volume;
    void ws.load(url).catch(() => {});
    if (isPlaying) {
      void audioEl.play().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id]);

  // Sync volume & mute to audio element
  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl) return;
    audioEl.volume = isMuted ? 0 : volume;
    audioEl.muted = isMuted;
  }, [volume, isMuted]);

  // Render A-B Loop region & marker on WaveSurfer
  useEffect(() => {
    const regions = regionsRef.current;
    if (!regions) return;

    regions.clearRegions();
    if (!currentTrack) return;

    if (abLoop.start !== null && abLoop.end !== null && abLoop.end > abLoop.start) {
      regions.addRegion({
        id: "ab-loop",
        start: abLoop.start,
        end: abLoop.end,
        color: abLoop.active
          ? "rgba(59, 130, 246, 0.28)"
          : "rgba(148, 163, 184, 0.22)",
        drag: true,
        resize: true,
      });
    } else if (abLoop.start !== null) {
      regions.addRegion({
        id: "ab-start-marker",
        start: abLoop.start,
        color: "rgba(59, 130, 246, 0.9)",
        drag: false,
        resize: false,
      });
    }
  }, [abLoop.start, abLoop.end, abLoop.active, currentTrack, waveformReady]);

  const cover = currentTrack ? getCoverUrl(currentTrack) : null;
  const hasLoopBounds = abLoop.start !== null && abLoop.end !== null;

  return (
    <footer className="shrink-0 border-t border-zinc-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/95">
      <audio ref={audioRef} crossOrigin="anonymous" preload="metadata" className="hidden" />

      <div className="mx-auto flex max-w-screen-2xl flex-col gap-2.5">
        {/* Top row: Interactive Waveform + Time */}
        <div className="flex items-center gap-3">
          <span className="w-10 text-right font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            {formatTime(currentTime)}
          </span>

          <div className="relative flex-1 overflow-hidden rounded-md bg-zinc-100/80 px-2 py-1 dark:bg-zinc-900">
            <div ref={waveformContainerRef} className="w-full cursor-pointer" />
            {!currentTrack && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-zinc-400 dark:text-zinc-500">
                Select a track to display waveform
              </div>
            )}
          </div>

          <span className="w-10 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            {formatTime(duration || currentTrack?.duration_sec || 0)}
          </span>
        </div>

        {/* Bottom row: Track Info | Transport + A-B Loop | Volume + Queue */}
        <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-[240px_1fr_220px]">
          {/* Left: Current Track */}
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900">
              {cover ? (
                <img
                  src={cover}
                  alt={currentTrack?.title ?? "Cover"}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music className="h-4 w-4 text-zinc-400" />
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {currentTrack ? currentTrack.title : "No track playing"}
              </p>
              <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                {currentTrack ? currentTrack.artist : "Upload or select audio to play"}
              </p>
            </div>
          </div>

          {/* Center: Transport & A-B Loop */}
          <div className="flex flex-wrap items-center justify-center gap-4">
            {/* Transport */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleShuffle}
                title={shuffle ? "Shuffle On" : "Shuffle Off"}
                aria-label="Toggle shuffle"
                className={`rounded-md p-1.5 transition-colors ${
                  shuffle
                    ? "bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-400"
                    : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                }`}
              >
                <Shuffle className="h-4 w-4" />
              </button>

              <button
                type="button"
                disabled={!currentTrack}
                onClick={playPrevious}
                title="Previous track"
                aria-label="Previous track"
                className="rounded-md p-1.5 text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <SkipBack className="h-4 w-4 fill-current" />
              </button>

              <button
                type="button"
                disabled={!currentTrack}
                onClick={togglePlay}
                title={isPlaying ? "Pause (Space)" : "Play (Space)"}
                aria-label={isPlaying ? "Pause" : "Play"}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-900 text-white transition-transform hover:scale-105 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
              >
                {isPlaying ? (
                  <Pause className="h-4 w-4 fill-current" />
                ) : (
                  <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                )}
              </button>

              <button
                type="button"
                disabled={!currentTrack}
                onClick={() => playNext(false)}
                title="Next track"
                aria-label="Next track"
                className="rounded-md p-1.5 text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <SkipForward className="h-4 w-4 fill-current" />
              </button>

              <button
                type="button"
                onClick={cycleRepeat}
                title={`Repeat: ${repeat}`}
                aria-label={`Repeat mode ${repeat}`}
                className={`rounded-md p-1.5 transition-colors ${
                  repeat !== "off"
                    ? "bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-400"
                    : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                }`}
              >
                {repeat === "one" ? (
                  <Repeat1 className="h-4 w-4" />
                ) : (
                  <Repeat className="h-4 w-4" />
                )}
              </button>
            </div>

            {/* Divider */}
            <div className="hidden h-5 w-px bg-zinc-200 sm:block dark:bg-zinc-800" />

            {/* A-B Loop Practice Controls */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!currentTrack}
                onClick={setLoopPointA}
                title="Set loop start (A) at current time"
                className="rounded border border-zinc-300 px-2 py-1 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Set A
              </button>
              <button
                type="button"
                disabled={!currentTrack}
                onClick={setLoopPointB}
                title="Set loop end (B) at current time"
                className="rounded border border-zinc-300 px-2 py-1 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Set B
              </button>
              <button
                type="button"
                disabled={!currentTrack}
                onClick={toggleABLoop}
                title="Toggle A-B Loop (L)"
                className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-40 ${
                  abLoop.active
                    ? "bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600"
                    : "border border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                }`}
              >
                Loop A-B
              </button>
              {(abLoop.start !== null || abLoop.end !== null) && (
                <>
                  <button
                    type="button"
                    onClick={clearABLoop}
                    title="Clear A-B Loop markers"
                    aria-label="Clear A-B Loop"
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                  <span className="hidden font-mono text-[11px] tabular-nums text-zinc-500 lg:inline dark:text-zinc-400">
                    {formatPreciseTime(abLoop.start)}
                    {hasLoopBounds ? ` – ${formatPreciseTime(abLoop.end)}` : " – ..."}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Right: Queue & Volume */}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsQueueOpen((prev) => !prev)}
              title="Toggle Play Queue"
              aria-label="Toggle play queue"
              className={`rounded-md p-1.5 transition-colors ${
                isQueueOpen
                  ? "bg-zinc-200 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
                  : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              }`}
            >
              <ListOrdered className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={toggleMute}
              title={isMuted ? "Unmute (M)" : "Mute (M)"}
              aria-label={isMuted ? "Unmute" : "Mute"}
              className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>

            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={isMuted ? 0 : volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              aria-label="Volume"
              className="h-1.5 w-24 cursor-pointer accent-zinc-900 dark:accent-zinc-100"
            />
          </div>
        </div>
      </div>
    </footer>
  );
}
