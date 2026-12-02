"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Gauge,
  LayoutGrid,
  Loader2,
  Mic2,
  Minimize2,
  Minus,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { Job } from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { useShortcuts } from "@/context/ShortcutsContext";
import { getCoverUrl } from "@/lib/api";
import { formatPreciseTime, formatTime } from "@/lib/format";
import { Tooltip } from "@/components/Tooltip";
import { LyricsView } from "@/components/LyricsView";
import { ChordsView } from "@/components/ChordsView";
import { CombinedChordsLyricsView } from "@/components/CombinedChordsLyricsView";

interface FullscreenPlayerProps {
  activeChordJob?: Job | null;
  activeLyricsJob?: Job | null;
  onJobQueued?: () => void;
}

export function FullscreenPlayer({
  activeChordJob,
  activeLyricsJob,
  onJobQueued,
}: FullscreenPlayerProps = {}) {
  const {
    currentTrack,
    isFullscreenOpen,
    setIsFullscreenOpen,
    isPlaying,
    currentTime,
    duration,
    volume,
    isMuted,
    shuffle,
    repeat,
    abLoop,
    peaks,
    artworkPalette,
    isChordsOpen,
    isLyricsOpen,
    transposeSemitones,
    isTransposing,
    playbackSpeed,
    togglePlay,
    playNext,
    playPrevious,
    seekTo,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    setLoopPointA,
    setLoopPointB,
    toggleABLoop,
    clearABLoop,
    stepTranspose,
    resetTranspose,
    stepPlaybackSpeed,
    resetPlaybackSpeed,
  } = usePlayer();

  const [fsChordsOpen, setFsChordsOpen] = useState<boolean>(false);
  const [fsLyricsOpen, setFsLyricsOpen] = useState<boolean>(false);
  const { getShortcutLabel } = useShortcuts();
  const fsAccent = artworkPalette.accentDark;

  // Sync initial Full-Screen panel toggles with main workspace when opening Full-Screen
  useEffect(() => {
    if (isFullscreenOpen) {
      setFsChordsOpen(isChordsOpen);
      setFsLyricsOpen(isLyricsOpen);
    }
  }, [isFullscreenOpen, isChordsOpen, isLyricsOpen]);

  const bars = useMemo(() => {
    const count = 96;
    if (!peaks || peaks.length === 0) {
      return Array.from({ length: count }, (_, i) =>
        0.25 + 0.35 * Math.abs(Math.sin(i * 0.32))
      );
    }
    const result: number[] = [];
    const step = peaks.length / count;
    let maxVal = 0.001;
    for (let i = 0; i < count; i++) {
      const start = Math.floor(i * step);
      const end = Math.max(start + 1, Math.floor((i + 1) * step));
      let peak = 0;
      for (let j = start; j < end && j < peaks.length; j++) {
        const v = Math.abs(peaks[j]);
        if (v > peak) peak = v;
      }
      result.push(peak);
      if (peak > maxVal) maxVal = peak;
    }
    return result.map((v) => Math.max(0.12, v / maxVal));
  }, [peaks]);

  if (!isFullscreenOpen || !currentTrack) return null;

  const cover = getCoverUrl(currentTrack);
  const totalDuration = duration || currentTrack.duration_sec || 0;
  const progressRatio =
    totalDuration > 0 ? Math.min(1, Math.max(0, currentTime / totalDuration)) : 0;
  const hasLoopBounds = abLoop.start !== null && abLoop.end !== null;
  const loopStartPct =
    totalDuration > 0 && abLoop.start !== null ? (abLoop.start / totalDuration) * 100 : 0;
  const loopWidthPct =
    totalDuration > 0 && abLoop.start !== null && abLoop.end !== null
      ? Math.max(0.5, ((abLoop.end - abLoop.start) / totalDuration) * 100)
      : 0;
  const effectiveVolume = isMuted ? 0 : volume;

  const repeatTooltip =
    repeat === "off"
      ? "Enable repeat"
      : repeat === "all"
        ? "Enable repeat one"
        : "Disable repeat";

  const handleWaveformSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (totalDuration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(ratio * totalDuration);
  };

  return (
    <div
      className="adaptive-surface marble-dark-panel fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#000000] text-[#FFFFFF]"
      style={{
        background: `radial-gradient(circle at 22% 18%, ${artworkPalette.dark.accent} 0%, ${artworkPalette.dark.dominant} 40%, #000000 90%)`,
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Full-Screen Now Playing"
    >
      {/* Soft Heavily Blurred Cover Art Backdrop + Neutral Dark Vignette */}
      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        {cover && (
          <img
            src={cover}
            alt=""
            aria-hidden="true"
            className="h-full w-full scale-110 object-cover opacity-28 blur-3xl transition-opacity duration-700"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-[#000000]/35 via-[#000000]/60 to-[#000000]/94" />
      </div>

      {/* Top Header */}
      <div className="relative z-10 flex shrink-0 items-center justify-between px-5 py-4 sm:px-8">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#B3B3B3]">
            Now Playing
          </p>
          <p className="text-xs text-[#6A6A6A]">StudioFlow Offline Player</p>
        </div>

        <div className="flex items-center gap-2">
          <Tooltip
            content={fsChordsOpen ? "Hide Chords" : "Show Chords"}
            side="bottom"
          >
            <button
              type="button"
              onClick={() => setFsChordsOpen((prev) => !prev)}
              style={
                fsChordsOpen
                  ? {
                      backgroundColor: fsAccent.color,
                      borderColor: fsAccent.border,
                      color: fsAccent.foreground,
                    }
                  : undefined
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold backdrop-blur-md transition-colors ${
                fsChordsOpen
                  ? ""
                  : "border-white/12 bg-[#1F1F1F]/80 text-[#FFFFFF] hover:bg-[#2A2A2A]"
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>Chords</span>
            </button>
          </Tooltip>

          <Tooltip
            content={fsLyricsOpen ? "Hide lyrics" : "Show lyrics"}
            side="bottom"
          >
            <button
              type="button"
              onClick={() => setFsLyricsOpen((prev) => !prev)}
              style={
                fsLyricsOpen
                  ? {
                      backgroundColor: fsAccent.color,
                      borderColor: fsAccent.border,
                      color: fsAccent.foreground,
                    }
                  : undefined
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold backdrop-blur-md transition-colors ${
                fsLyricsOpen
                  ? ""
                  : "border-white/12 bg-[#1F1F1F]/80 text-[#FFFFFF] hover:bg-[#2A2A2A]"
              }`}
            >
              <Mic2 className="h-3.5 w-3.5" />
              <span>Lyrics</span>
            </button>
          </Tooltip>

          <Tooltip
            content="Exit Fullscreen"
            shortcut={`Esc / ${getShortcutLabel("toggleFullscreen")}`}
            side="bottom"
          >
            <button
              type="button"
              onClick={() => setIsFullscreenOpen(false)}
              aria-label="Minimize full-screen player"
              className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-[#1F1F1F]/80 px-4 py-2 text-xs font-semibold text-[#FFFFFF] backdrop-blur-md transition-colors hover:bg-[#2A2A2A]"
            >
              <Minimize2 className="h-4 w-4" />
              <span className="hidden sm:inline">Minimize</span>
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Center Content: Artwork Focus OR Split Artwork + Chords / Lyrics / Combined Chords+Lyrics */}
      <div className="relative z-10 mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-5 overflow-hidden px-5 pb-6 sm:px-8">
        {fsChordsOpen || fsLyricsOpen ? (
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 lg:grid-cols-[minmax(250px,320px)_1fr]">
            {/* Compact Artwork Column (Desktop/Tablet) */}
            <div className="hidden flex-col items-center justify-center gap-4 lg:flex">
              <div className="aspect-square w-full max-w-[280px] overflow-hidden rounded-2xl border border-white/10 bg-[#242424] shadow-[0_24px_60px_rgba(0,0,0,0.75)]">
                {cover ? (
                  <img
                    src={cover}
                    alt={currentTrack.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#242424] to-[#121212]">
                    <Music className="h-16 w-16 text-[#6A6A6A]" />
                  </div>
                )}
              </div>
              <div className="w-full text-center">
                <h2 className="truncate text-2xl font-bold tracking-[-0.02em] text-[#FFFFFF]">
                  {currentTrack.title}
                </h2>
                <p className="mt-1 truncate text-sm font-medium text-[#B3B3B3]">
                  {currentTrack.artist}
                </p>
              </div>
            </div>

            {/* Chords, Lyrics, OR Combined Chords+Lyrics Column */}
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
              {fsChordsOpen && fsLyricsOpen ? (
                <CombinedChordsLyricsView
                  variant="fullscreen"
                  activeChordJob={activeChordJob}
                  activeLyricsJob={activeLyricsJob}
                  onJobQueued={onJobQueued}
                />
              ) : fsChordsOpen ? (
                <ChordsView
                  variant="fullscreen"
                  activeJob={activeChordJob}
                  onJobQueued={onJobQueued}
                />
              ) : (
                <LyricsView
                  variant="fullscreen"
                  activeJob={activeLyricsJob}
                  onJobQueued={onJobQueued}
                />
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-y-auto py-2">
            {/* Large Square Cover Artwork */}
            <div className="aspect-square w-48 overflow-hidden rounded-2xl border border-white/10 bg-[#242424] shadow-[0_24px_64px_rgba(0,0,0,0.75)] sm:w-64 md:w-72">
              {cover ? (
                <img
                  src={cover}
                  alt={currentTrack.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#242424] to-[#121212]">
                  <Music className="h-20 w-20 text-[#6A6A6A]" />
                </div>
              )}
            </div>

            {/* Title & Artist */}
            <div className="w-full max-w-2xl text-center">
              <h2 className="truncate text-2xl font-bold tracking-[-0.02em] text-[#FFFFFF] sm:text-4xl">
                {currentTrack.title}
              </h2>
              <p className="mt-1.5 truncate text-base font-medium text-[#B3B3B3]">
                {currentTrack.artist}
                {currentTrack.album && currentTrack.album !== "Unknown Album"
                  ? ` • ${currentTrack.album}`
                  : ""}
              </p>
            </div>
          </div>
        )}

        {/* Bottom Dock: Neutral Dark Frosted Glass + Synced Waveform + Transport */}
        <div className="mx-auto w-full max-w-3xl shrink-0 space-y-3 rounded-2xl border border-white/10 bg-[#121212]/70 p-4 backdrop-blur-md">
          {/* Interactive Synced Waveform */}
          <div className="space-y-1.5">
            <div
              onClick={handleWaveformSeek}
              role="slider"
              aria-label="Waveform seekbar"
              aria-valuemin={0}
              aria-valuemax={Math.round(totalDuration)}
              aria-valuenow={Math.round(currentTime)}
              tabIndex={0}
              className="relative flex h-12 w-full cursor-pointer items-center gap-[2px] overflow-hidden rounded-xl border border-white/[0.08] bg-[#1F1F1F]/80 px-3 py-2"
            >
              {hasLoopBounds && (
                <div
                  className="pointer-events-none absolute inset-y-0 border-x"
                  style={{
                    left: `${loopStartPct}%`,
                    width: `${loopWidthPct}%`,
                    borderColor: abLoop.active ? fsAccent.color : "rgba(255,255,255,0.4)",
                    backgroundColor: abLoop.active
                      ? `rgba(${fsAccent.rgb}, 0.28)`
                      : "rgba(255,255,255,0.10)",
                  }}
                />
              )}

              {bars.map((amp, i) => {
                const barRatio = (i + 0.5) / bars.length;
                const isPlayed = barRatio <= progressRatio;
                return (
                  <div
                    key={i}
                    className="flex-1 rounded-full transition-colors"
                    style={{
                      height: `${Math.round(amp * 100)}%`,
                      backgroundColor: isPlayed ? fsAccent.color : "#4D4D4D",
                    }}
                  />
                );
              })}
            </div>

            <div className="flex items-center justify-between text-xs tabular-nums text-[#B3B3B3]">
              <span>{formatTime(currentTime)}</span>
              {(abLoop.start !== null || abLoop.end !== null) && (
                <span className="font-semibold" style={{ color: fsAccent.text }}>
                  Loop: {formatPreciseTime(abLoop.start)}
                  {hasLoopBounds ? ` – ${formatPreciseTime(abLoop.end)}` : " – ..."}
                </span>
              )}
              <span>{formatTime(totalDuration)}</span>
            </div>
          </div>

          {/* Musician Practice Bar: Pitch Transpose + Playback Speed + A-B Loop */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {/* Pitch Transpose */}
              <div className="inline-flex items-center gap-0.5 rounded-full border border-white/12 bg-[#1F1F1F]/90 p-0.5">
                <span className="inline-flex items-center gap-1 pl-2 pr-1 text-[10px] font-bold uppercase tracking-wider text-[#B3B3B3]">
                  <SlidersHorizontal className="h-3 w-3" style={{ color: fsAccent.text }} />
                  Pitch
                </span>
                <Tooltip content="Transpose down (-1 semitone)">
                  <button
                    type="button"
                    disabled={transposeSemitones <= -12}
                    onClick={() => stepTranspose(-1)}
                    aria-label="Transpose down"
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[#FFFFFF] hover:bg-[#2A2A2A] disabled:opacity-35"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                </Tooltip>
                <Tooltip content="Reset pitch (0 semitones)">
                  <button
                    type="button"
                    onClick={resetTranspose}
                    style={
                      transposeSemitones !== 0
                        ? { backgroundColor: fsAccent.color, color: fsAccent.foreground }
                        : undefined
                    }
                    className={`min-w-[44px] rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                      transposeSemitones !== 0
                        ? ""
                        : "text-[#FFFFFF] hover:bg-[#2A2A2A]"
                    }`}
                  >
                    {transposeSemitones > 0
                      ? `+${transposeSemitones}`
                      : transposeSemitones}{" "}
                    st
                  </button>
                </Tooltip>
                <Tooltip content="Transpose up (+1 semitone)">
                  <button
                    type="button"
                    disabled={transposeSemitones >= 12}
                    onClick={() => stepTranspose(1)}
                    aria-label="Transpose up"
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[#FFFFFF] hover:bg-[#2A2A2A] disabled:opacity-35"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </Tooltip>
              </div>

              {isTransposing && (
                <span
                  className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold"
                  style={{
                    borderColor: fsAccent.border,
                    backgroundColor: fsAccent.soft,
                    color: fsAccent.text,
                  }}
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Tuning pitch...
                </span>
              )}

              {/* Playback Speed */}
              <div className="inline-flex items-center gap-0.5 rounded-full border border-white/12 bg-[#1F1F1F]/90 p-0.5">
                <span className="inline-flex items-center gap-1 pl-2 pr-1 text-[10px] font-bold uppercase tracking-wider text-[#B3B3B3]">
                  <Gauge className="h-3 w-3" style={{ color: fsAccent.text }} />
                  Speed
                </span>
                <Tooltip content="Playback speed slower (-0.05x)">
                  <button
                    type="button"
                    disabled={playbackSpeed <= 0.5}
                    onClick={() => stepPlaybackSpeed(-0.05)}
                    aria-label="Decrease playback speed"
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[#FFFFFF] hover:bg-[#2A2A2A] disabled:opacity-35"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                </Tooltip>
                <Tooltip content="Playback speed (click to reset to 1.00x)">
                  <button
                    type="button"
                    onClick={resetPlaybackSpeed}
                    style={
                      Math.abs(playbackSpeed - 1) > 0.001
                        ? { backgroundColor: fsAccent.color, color: fsAccent.foreground }
                        : undefined
                    }
                    className={`min-w-[46px] rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                      Math.abs(playbackSpeed - 1) > 0.001
                        ? ""
                        : "text-[#FFFFFF] hover:bg-[#2A2A2A]"
                    }`}
                  >
                    {playbackSpeed.toFixed(2)}x
                  </button>
                </Tooltip>
                <Tooltip content="Playback speed faster (+0.05x)">
                  <button
                    type="button"
                    disabled={playbackSpeed >= 1.5}
                    onClick={() => stepPlaybackSpeed(0.05)}
                    aria-label="Increase playback speed"
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[#FFFFFF] hover:bg-[#2A2A2A] disabled:opacity-35"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </Tooltip>
              </div>
            </div>

            {/* A-B Loop Controls */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <Tooltip content="Set loop start point (A)">
                <button
                  type="button"
                  onClick={setLoopPointA}
                  className="rounded-full bg-[#1F1F1F] px-3 py-1 text-xs font-semibold text-[#FFFFFF] transition-colors hover:bg-[#2A2A2A]"
                >
                  Set A
                </button>
              </Tooltip>
              <Tooltip content="Set loop end point (B)">
                <button
                  type="button"
                  onClick={setLoopPointB}
                  className="rounded-full bg-[#1F1F1F] px-3 py-1 text-xs font-semibold text-[#FFFFFF] transition-colors hover:bg-[#2A2A2A]"
                >
                  Set B
                </button>
              </Tooltip>
              <Tooltip
                content={abLoop.active ? "Disable A-B loop" : "Enable A-B loop"}
                shortcut={getShortcutLabel("toggleABLoop")}
              >
                <button
                  type="button"
                  onClick={toggleABLoop}
                  style={
                    abLoop.active
                      ? {
                          backgroundColor: fsAccent.color,
                          borderColor: fsAccent.border,
                          color: fsAccent.foreground,
                        }
                      : undefined
                  }
                  className={`rounded-full px-3 py-1 text-xs font-bold transition-colors ${
                    abLoop.active
                      ? "border"
                      : "bg-[#1F1F1F] text-[#FFFFFF] hover:bg-[#2A2A2A]"
                  }`}
                >
                  Loop A-B
                </button>
              </Tooltip>
              {(abLoop.start !== null || abLoop.end !== null) && (
                <Tooltip content="Clear A-B loop">
                  <button
                    type="button"
                    onClick={clearABLoop}
                    aria-label="Clear A-B loop"
                    className="rounded-full bg-[#1F1F1F] p-1.5 text-[#B3B3B3] hover:bg-[#2A2A2A] hover:text-[#FFFFFF]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>

          {/* Controls Row: Transport | Volume */}
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:justify-between">
            <div className="hidden w-28 sm:block" />

            {/* Transport */}
            <div className="flex items-center gap-4">
              <Tooltip content={shuffle ? "Disable shuffle" : "Enable shuffle"}>
                <button
                  type="button"
                  onClick={toggleShuffle}
                  aria-label="Toggle shuffle"
                  style={shuffle ? { color: fsAccent.text } : undefined}
                  className={`relative rounded-full p-1.5 transition-colors ${
                    shuffle ? "" : "text-[#B3B3B3] hover:text-[#FFFFFF]"
                  }`}
                >
                  <Shuffle className="h-4 w-4" />
                  {shuffle && (
                    <span
                      className="absolute bottom-0 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full"
                      style={{ backgroundColor: fsAccent.text }}
                    />
                  )}
                </button>
              </Tooltip>

              <Tooltip content="Previous" shortcut={getShortcutLabel("prevTrack")}>
                <button
                  type="button"
                  onClick={playPrevious}
                  aria-label="Previous track"
                  className="rounded-full p-1.5 text-[#B3B3B3] transition-colors hover:text-[#FFFFFF]"
                >
                  <SkipBack className="h-5 w-5 fill-current" />
                </button>
              </Tooltip>

              <Tooltip
                content={isPlaying ? "Pause" : "Play"}
                shortcut={getShortcutLabel("playPause")}
              >
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? "Pause" : "Play"}
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-[#FFFFFF] text-[#000000] shadow-lg transition-transform hover:scale-105"
                >
                  {isPlaying ? (
                    <Pause className="h-5 w-5 fill-current" />
                  ) : (
                    <Play className="h-5 w-5 translate-x-[1.5px] fill-current" />
                  )}
                </button>
              </Tooltip>

              <Tooltip content="Next" shortcut={getShortcutLabel("nextTrack")}>
                <button
                  type="button"
                  onClick={() => playNext(false)}
                  aria-label="Next track"
                  className="rounded-full p-1.5 text-[#B3B3B3] transition-colors hover:text-[#FFFFFF]"
                >
                  <SkipForward className="h-5 w-5 fill-current" />
                </button>
              </Tooltip>

              <Tooltip content={repeatTooltip}>
                <button
                  type="button"
                  onClick={cycleRepeat}
                  aria-label={repeatTooltip}
                  style={repeat !== "off" ? { color: fsAccent.text } : undefined}
                  className={`relative rounded-full p-1.5 transition-colors ${
                    repeat !== "off"
                      ? ""
                      : "text-[#B3B3B3] hover:text-[#FFFFFF]"
                  }`}
                >
                  {repeat === "one" ? (
                    <Repeat1 className="h-4 w-4" />
                  ) : (
                    <Repeat className="h-4 w-4" />
                  )}
                  {repeat !== "off" && (
                    <span
                      className="absolute bottom-0 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full"
                      style={{ backgroundColor: fsAccent.text }}
                    />
                  )}
                </button>
              </Tooltip>
            </div>

            {/* Volume */}
            <div className="flex w-28 items-center gap-2">
              <Tooltip
                content={isMuted || effectiveVolume === 0 ? "Unmute" : "Mute"}
                shortcut={getShortcutLabel("toggleMute")}
              >
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? "Unmute" : "Mute"}
                  className="text-[#B3B3B3] transition-colors hover:text-[#FFFFFF]"
                >
                  {effectiveVolume === 0 ? (
                    <VolumeX className="h-4 w-4" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
              </Tooltip>
              <div className="group relative flex h-4 flex-1 items-center">
                <div className="h-1 w-full overflow-hidden rounded-full bg-[#4D4D4D]">
                  <div
                    className="h-full rounded-full transition-colors"
                    style={{
                      width: `${effectiveVolume * 100}%`,
                      backgroundColor: fsAccent.color,
                    }}
                  />
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={effectiveVolume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  aria-label="Volume"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
