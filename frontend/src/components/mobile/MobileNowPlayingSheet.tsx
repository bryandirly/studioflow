"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Disc3,
  Heart,
  ListMusic,
  Minus,
  Music2,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
} from "lucide-react";
import type { MobileTrack } from "@/lib/mobile/types";
import type { RepeatMode } from "@/types/studioflow";
import { useTheme } from "@/context/ThemeContext";
import { formatTime } from "@/lib/format";
import { extractArtworkPalette } from "@/lib/color";
import {
  buildCombinedSongTimeline,
  findExclusiveActiveTimelineItem,
} from "@/lib/chordLyricAlign";
import { transposeChord, transposeKey } from "@/lib/chordTranspose";
import {
  getSyllableProgressPct,
  SyllableLineText,
} from "@/components/SyllableLineText";
import { MobileQueueSheet } from "@/components/mobile/MobileQueueSheet";

export type MobileSheetMode = "track" | "lyrics" | "chords";

interface MobileNowPlayingSheetProps {
  open: boolean;
  track: MobileTrack;
  coverUrl: string | null;
  queue: MobileTrack[];
  queueIndex: number;
  coverUrls: Record<string, string>;
  contextLabel: string;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  getPreciseTime: () => number;
  onClose: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (sec: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: (trackId: string) => void;
  onSelectQueueIndex: (index: number) => void;
}

export function MobileNowPlayingSheet({
  open,
  track,
  coverUrl,
  queue,
  queueIndex,
  coverUrls,
  contextLabel,
  isPlaying,
  currentTime,
  duration,
  shuffle,
  repeatMode,
  getPreciseTime,
  onClose,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onSelectQueueIndex,
}: MobileNowPlayingSheetProps) {
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === "light";

  const [sheetMode, setSheetMode] = useState<MobileSheetMode>("track");
  const [showRomanization, setShowRomanization] = useState(true);
  const [transposeSemitones, setTransposeSemitones] = useState(0);
  const [queueOpen, setQueueOpen] = useState(false);
  const [bgAccentRgb, setBgAccentRgb] = useState<string>("94, 88, 79");

  const dragStartYRef = useRef<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const itemRefs = useRef<Map<string, HTMLElement | null>>(new Map());

  // Reset chord display transpose when switching tracks
  useEffect(() => {
    setTransposeSemitones(0);
  }, [track.id]);

  // Cover-adaptive gradient color extraction
  useEffect(() => {
    let active = true;
    if (!coverUrl) {
      setBgAccentRgb(isLight ? "148, 138, 124" : "68, 76, 92");
      return;
    }
    void extractArtworkPalette(coverUrl).then((palette) => {
      if (!active || !palette) return;
      const token = isLight ? palette.accentLight : palette.accentDark;
      if (token?.rgb) {
        setBgAccentRgb(token.rgb);
        return;
      }
      const m = palette.dominant?.match(/\d+/g);
      if (m && m.length >= 3) {
        setBgAccentRgb(`${m[0]}, ${m[1]}, ${m[2]}`);
      }
    });
    return () => {
      active = false;
    };
  }, [coverUrl, isLight]);

  const activeAnalysis = useMemo(() => {
    const mode = track.active_chord_mode === "detailed" ? "detailed" : "normal";
    return (
      track.analyses?.[mode] ||
      track.analyses?.normal ||
      track.analyses?.detailed ||
      null
    );
  }, [track.analyses, track.active_chord_mode]);

  const lyrics = track.lyrics;
  const offsetMs = lyrics?.lyrics_offset_ms ?? 0;
  const totalDuration = duration || track.duration_sec || 0;

  const lyricsTimeline = useMemo(() => {
    if (!lyrics?.has_synced || !lyrics.lines.length) return [];
    return buildCombinedSongTimeline(
      lyrics.lines,
      true,
      offsetMs,
      [],
      [],
      totalDuration
    );
  }, [lyrics, offsetMs, totalDuration]);

  const combinedTimeline = useMemo(() => {
    if (!lyrics?.has_synced || !lyrics.lines.length) return [];
    return buildCombinedSongTimeline(
      lyrics.lines,
      true,
      offsetMs,
      activeAnalysis?.chords ?? [],
      activeAnalysis?.key_segments ?? [],
      totalDuration
    );
  }, [lyrics, offsetMs, activeAnalysis, totalDuration]);

  const activeTimeline =
    sheetMode === "chords" ? combinedTimeline : lyricsTimeline;

  // 60fps precise playback clock for zero-rush per-syllable karaoke & chord highlighting
  const [liveTime, setLiveTime] = useState(currentTime);
  const [activeState, setActiveState] = useState(() =>
    findExclusiveActiveTimelineItem(activeTimeline, currentTime)
  );

  useEffect(() => {
    if (!open || sheetMode === "track") return;
    if (!isPlaying) {
      setLiveTime(currentTime);
      setActiveState(findExclusiveActiveTimelineItem(activeTimeline, currentTime));
      return;
    }

    let rafId = 0;
    let lastTs = 0;
    const tick = (ts: number) => {
      const now = getPreciseTime();
      const next = findExclusiveActiveTimelineItem(activeTimeline, now);
      setActiveState((prev) =>
        prev.activeItemKey === next.activeItemKey &&
        prev.activeItemIndex === next.activeItemIndex
          ? prev
          : next
      );
      if (ts - lastTs >= 24) {
        lastTs = ts;
        setLiveTime(now);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, sheetMode, isPlaying, currentTime, activeTimeline, getPreciseTime]);

  useEffect(() => {
    if (!open || sheetMode === "track" || !activeState.activeItemKey) return;
    const node = itemRefs.current.get(activeState.activeItemKey);
    if (node) {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [open, sheetMode, activeState.activeItemKey]);

  if (!open) return null;

  const progressPct =
    totalDuration > 0
      ? Math.min(100, Math.max(0, (currentTime / totalDuration) * 100))
      : 0;

  const displayedKey = activeAnalysis?.estimated_key
    ? transposeKey(activeAnalysis.estimated_key, transposeSemitones, "sharps")
    : null;

  const handleHeaderTouchStart = (e: React.TouchEvent) => {
    dragStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleHeaderTouchMove = (e: React.TouchEvent) => {
    if (dragStartYRef.current === null) return;
    const dy = (e.touches[0]?.clientY ?? 0) - dragStartYRef.current;
    if (dy > 0) {
      setDragOffsetY(Math.min(220, dy));
    }
  };

  const handleHeaderTouchEnd = () => {
    if (dragOffsetY > 95) {
      setDragOffsetY(0);
      dragStartYRef.current = null;
      onClose();
      return;
    }
    setDragOffsetY(0);
    dragStartYRef.current = null;
  };

  // Opaque cover-adaptive backdrop in both Dark obsidian & warm Light paper modes
  const sheetBgColor = isLight ? "#EFECE6" : "#121212";
  const sheetBgImage = isLight
    ? `linear-gradient(180deg, rgba(${bgAccentRgb}, 0.24) 0%, #EFECE6 46%, #E6E2DA 100%)`
    : `linear-gradient(180deg, rgba(${bgAccentRgb}, 0.44) 0%, #151517 48%, #121212 100%)`;

  const textPrimary = isLight ? "text-[#1C1B18]" : "text-white";
  const textSecondary = isLight ? "text-[#5C5851]" : "text-white/68";
  const textMuted = isLight ? "text-[#1C1B18]/40" : "text-white/42";
  const surfacePill = isLight
    ? "border-[#1C1B18]/12 bg-[#1C1B18]/[0.06]"
    : "border-white/12 bg-black/30";
  const iconBtnBg = isLight
    ? "bg-[#1C1B18]/[0.07] text-[#1C1B18]"
    : "bg-white/10 text-white";
  const primaryBtn = isLight
    ? "bg-[#1C1B18] text-[#F5F3EE]"
    : "bg-white text-black";
  const chordColor = isLight ? "text-[#2563EB]" : "text-sky-300";
  const activeChordColor = isLight
    ? "text-[#1C1B18] underline decoration-2"
    : "text-white underline decoration-2";
  const footerSurface = isLight
    ? "border-[#1C1B18]/10 bg-[#EFECE6]/92"
    : "border-white/10 bg-[#121212]/90";

  return (
    <div
      data-mobile-now-playing="true"
      className={`fixed inset-0 z-[90] flex flex-col overflow-hidden transition-transform duration-150 ${textPrimary}`}
      style={{
        transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
        backgroundColor: sheetBgColor,
        backgroundImage: sheetBgImage,
        paddingTop: "max(10px, env(safe-area-inset-top))",
        paddingBottom: "max(14px, env(safe-area-inset-bottom))",
      }}
    >
      {/* Top Swipe Handle + Context Header + Queue Button */}
      <div
        onTouchStart={handleHeaderTouchStart}
        onTouchMove={handleHeaderTouchMove}
        onTouchEnd={handleHeaderTouchEnd}
        className="shrink-0 px-4 pb-2"
      >
        <div
          className={`mx-auto mb-2 h-1 w-10 rounded-full ${
            isLight ? "bg-[#1C1B18]/20" : "bg-white/25"
          }`}
        />

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            aria-label="Minimize Now Playing"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:scale-95 ${iconBtnBg}`}
          >
            <ChevronDown className="h-5 w-5" />
          </button>

          <div className="min-w-0 flex-1 text-center">
            <p
              className={`text-[10px] font-bold uppercase tracking-[0.14em] ${textSecondary}`}
            >
              Playing from
            </p>
            <p className={`truncate text-xs font-extrabold ${textPrimary}`}>
              {contextLabel}
            </p>
          </div>

          <button
            type="button"
            onClick={() => setQueueOpen(true)}
            aria-label="Open Queue"
            data-mobile-queue-trigger="true"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:scale-95 ${iconBtnBg}`}
          >
            <ListMusic className="h-5 w-5" />
          </button>
        </div>

        {/* 3-Mode Pill Switcher: Track | Lyrics | Chords */}
        <div className="mt-2.5 flex justify-center">
          <div
            data-mobile-sheet-pills="true"
            className={`inline-flex items-center rounded-full border p-1 backdrop-blur-md ${surfacePill}`}
          >
            {(
              [
                { id: "track", label: "Track" },
                { id: "lyrics", label: "Lyrics" },
                { id: "chords", label: "Chords" },
              ] as Array<{ id: MobileSheetMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                data-mobile-pill={m.id}
                aria-pressed={sheetMode === m.id}
                onClick={() => setSheetMode(m.id)}
                className={`min-h-[34px] rounded-full px-4 text-xs font-bold transition-all ${
                  sheetMode === m.id
                    ? `${primaryBtn} shadow-sm`
                    : `${textSecondary}`
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Mode 1: TRACK (Default Spotify-style player) */}
      {sheetMode === "track" ? (
        <div className="flex min-h-0 flex-1 flex-col justify-between px-6 pb-3 pt-2">
          {/* Large Crisp Square Album Art */}
          <div className="flex min-h-0 flex-1 items-center justify-center py-2">
            <div
              className={`aspect-square max-h-[340px] w-full max-w-[320px] overflow-hidden rounded-2xl border shadow-2xl ${
                isLight
                  ? "border-[#1C1B18]/10 bg-[#E2DDD4]"
                  : "border-white/10 bg-white/5"
              }`}
            >
              {coverUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={coverUrl}
                  alt={track.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div
                  className={`flex h-full w-full items-center justify-center ${
                    isLight ? "bg-[#E2DDD4]" : "bg-[#1F1F1F]"
                  }`}
                >
                  <Disc3 className={`h-20 w-20 ${textMuted}`} />
                </div>
              )}
            </div>
          </div>

          {/* Track Title, Artist, Like Heart, Seek Bar, & Spotify Transport */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h2
                  className={`truncate text-xl font-extrabold tracking-[-0.02em] ${textPrimary}`}
                >
                  {track.title}
                </h2>
                <p className={`mt-0.5 truncate text-sm font-medium ${textSecondary}`}>
                  {track.artist}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onToggleLike(track.id)}
                aria-label={track.is_liked ? "Remove from Liked" : "Add to Liked"}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:scale-90"
              >
                <Heart
                  className={`h-6 w-6 transition-colors ${
                    track.is_liked
                      ? "fill-emerald-500 text-emerald-500"
                      : textSecondary
                  }`}
                />
              </button>
            </div>

            {/* Seek Slider */}
            <div className="space-y-1.5">
              <input
                type="range"
                min={0}
                max={Math.max(1, totalDuration)}
                step={0.1}
                value={Math.min(currentTime, Math.max(1, totalDuration))}
                onChange={(e) => onSeek(Number(e.target.value))}
                aria-label="Seek audio position"
                className="h-1.5 w-full cursor-pointer appearance-none rounded-full"
                style={{
                  accentColor: isLight ? "#1C1B18" : "#FFFFFF",
                  background: isLight
                    ? `linear-gradient(90deg, #1C1B18 ${progressPct}%, rgba(28,27,24,0.18) ${progressPct}%)`
                    : `linear-gradient(90deg, #FFFFFF ${progressPct}%, rgba(255,255,255,0.22) ${progressPct}%)`,
                }}
              />
              <div
                className={`flex items-center justify-between text-[11px] font-medium tabular-nums ${textSecondary}`}
              >
                <span>{formatTime(currentTime)}</span>
                <span>{formatTime(totalDuration)}</span>
              </div>
            </div>

            {/* Spotify Transport Controls (>= 44px touch targets) */}
            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={onToggleShuffle}
                aria-label="Toggle Shuffle"
                className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                  shuffle ? "text-emerald-500" : textSecondary
                }`}
              >
                <Shuffle className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={onPrev}
                aria-label="Previous track"
                className={`flex h-12 w-12 items-center justify-center rounded-full active:scale-90 ${textPrimary}`}
              >
                <SkipBack className="h-7 w-7 fill-current" />
              </button>

              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? "Pause" : "Play"}
                className={`flex h-16 w-16 items-center justify-center rounded-full shadow-xl active:scale-95 ${primaryBtn}`}
              >
                {isPlaying ? (
                  <Pause className="h-7 w-7 fill-current" />
                ) : (
                  <Play className="ml-0.5 h-7 w-7 fill-current" />
                )}
              </button>

              <button
                type="button"
                onClick={onNext}
                aria-label="Next track"
                className={`flex h-12 w-12 items-center justify-center rounded-full active:scale-90 ${textPrimary}`}
              >
                <SkipForward className="h-7 w-7 fill-current" />
              </button>

              <button
                type="button"
                onClick={onCycleRepeat}
                aria-label="Cycle Repeat Mode"
                className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                  repeatMode !== "off" ? "text-emerald-500" : textSecondary
                }`}
              >
                {repeatMode === "one" ? (
                  <Repeat1 className="h-5 w-5" />
                ) : (
                  <Repeat className="h-5 w-5" />
                )}
              </button>
            </div>
          </div>
        </div>
      ) : sheetMode === "lyrics" ? (
        /* Mode 2: READ-ONLY SYNCED KARAOKE LYRICS */
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center justify-between gap-2 px-5 py-2">
            <div className="min-w-0">
              <p className={`truncate text-sm font-bold ${textPrimary}`}>
                {track.title}
              </p>
              <p className={`truncate text-xs ${textSecondary}`}>
                {track.artist}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowRomanization((v) => !v)}
              aria-label="Toggle romanization"
              className={`min-h-[34px] rounded-full border px-3 text-xs font-bold ${
                showRomanization
                  ? isLight
                    ? "border-[#1C1B18]/25 bg-[#1C1B18]/10 text-[#1C1B18]"
                    : "border-white/30 bg-white/15 text-white"
                  : isLight
                    ? "border-[#1C1B18]/10 bg-transparent text-[#5C5851]"
                    : "border-white/10 bg-white/5 text-white/55"
              }`}
            >
              Aa
            </button>
          </div>

          <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-5 pb-16 pt-4">
            {!lyrics || lyrics.lines.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <Music2 className={`mb-3 h-10 w-10 ${textMuted}`} />
                <p className={`text-base font-bold ${textPrimary}`}>
                  No lyrics synced yet
                </p>
                <p
                  className={`mt-1.5 max-w-xs text-xs leading-relaxed ${textSecondary}`}
                >
                  No lyrics synced yet — analyze this song on StudioFlow PC, then tap Sync.
                </p>
              </div>
            ) : lyrics.has_synced && lyricsTimeline.length > 0 ? (
              <div className="space-y-5">
                {lyricsTimeline.map((item) => {
                  if (item.type === "instrumental") {
                    const isInstActive = activeState.activeItemKey === item.id;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          itemRefs.current.set(item.id, el);
                        }}
                        type="button"
                        onClick={() => onSeek(item.startTime)}
                        className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition-all ${
                          isInstActive
                            ? isLight
                              ? "border-[#1C1B18]/20 bg-[#1C1B18]/[0.08] text-[#1C1B18]"
                              : "border-white/25 bg-white/12 text-white"
                            : isLight
                              ? "border-[#1C1B18]/10 bg-[#1C1B18]/[0.03] text-[#5C5851]"
                              : "border-white/8 bg-white/[0.03] text-white/45"
                        }`}
                      >
                        <span className="text-sm font-bold tracking-wide">
                          ♪ {item.label}
                        </span>
                        <span className="text-xs tabular-nums opacity-70">
                          {formatTime(item.startTime)}
                        </span>
                      </button>
                    );
                  }

                  const key = `lyric-${item.lineIndex}`;
                  const isActive = activeState.activeItemKey === key;
                  return (
                    <button
                      key={key}
                      ref={(el) => {
                        itemRefs.current.set(key, el);
                      }}
                      type="button"
                      onClick={() => onSeek(item.startTime)}
                      className="block w-full text-left"
                    >
                      {item.sectionLabel && (
                        <span
                          className={`mb-1 block text-[10px] font-bold uppercase tracking-[0.14em] ${textMuted}`}
                        >
                          {item.sectionLabel}
                        </span>
                      )}
                      <span
                        className={`block text-[22px] font-extrabold leading-[1.35] tracking-[-0.02em] transition-colors ${
                          isActive ? textPrimary : textMuted
                        }`}
                      >
                        {item.hasSyllables ? (
                          <SyllableLineText
                            rawText={item.rawText}
                            syllables={item.syllables}
                            isActive={isActive}
                            liveTimeSec={isPlaying ? liveTime : currentTime}
                            isLight={isLight}
                          />
                        ) : (
                          item.rawText
                        )}
                      </span>
                      {showRomanization && item.romanized && (
                        <span
                          className={`mt-1 block text-xs leading-snug ${
                            isActive
                              ? `font-semibold ${textPrimary} opacity-85`
                              : textMuted
                          }`}
                        >
                          {item.romanized}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-4">
                {lyrics.lines.map((ln, idx) => (
                  <div key={idx}>
                    <p
                      className={`text-xl font-bold leading-snug ${textPrimary}`}
                    >
                      {ln.text}
                    </p>
                    {showRomanization && ln.romanized && (
                      <p className={`mt-1 text-xs ${textSecondary}`}>
                        {ln.romanized}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div
            className={`flex shrink-0 items-center justify-between border-t px-5 py-2.5 backdrop-blur-md ${footerSurface}`}
          >
            <span className={`text-xs font-medium tabular-nums ${textSecondary}`}>
              {formatTime(currentTime)} / {formatTime(totalDuration)}
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onPrev}
                aria-label="Previous track"
                className={`flex h-11 w-11 items-center justify-center ${textPrimary}`}
              >
                <SkipBack className="h-5 w-5 fill-current" />
              </button>
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? "Pause" : "Play"}
                className={`flex h-11 w-11 items-center justify-center rounded-full ${primaryBtn}`}
              >
                {isPlaying ? (
                  <Pause className="h-5 w-5 fill-current" />
                ) : (
                  <Play className="ml-0.5 h-5 w-5 fill-current" />
                )}
              </button>
              <button
                type="button"
                onClick={onNext}
                aria-label="Next track"
                className={`flex h-11 w-11 items-center justify-center ${textPrimary}`}
              >
                <SkipForward className="h-5 w-5 fill-current" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Mode 3: READ-ONLY MOBILE CHORD SHEET */
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2 ${
              isLight ? "border-[#1C1B18]/10" : "border-white/10"
            }`}
          >
            <div className="flex items-center gap-2 text-xs">
              {displayedKey && (
                <span
                  className={`rounded-full border px-2.5 py-1 font-bold ${
                    isLight
                      ? "border-[#1C1B18]/15 bg-[#1C1B18]/[0.06] text-[#1C1B18]"
                      : "border-white/15 bg-white/10 text-white"
                  }`}
                >
                  Key: {displayedKey}
                </span>
              )}
              {activeAnalysis?.bpm && (
                <span
                  className={`rounded-full px-2.5 py-1 font-semibold tabular-nums ${
                    isLight
                      ? "bg-[#1C1B18]/[0.05] text-[#5C5851]"
                      : "bg-white/8 text-white/75"
                  }`}
                >
                  {Math.round(activeAnalysis.bpm)} BPM
                </span>
              )}
            </div>

            {activeAnalysis && activeAnalysis.chords.length > 0 && (
              <div
                className={`flex items-center gap-1 rounded-full border p-0.5 ${surfacePill}`}
              >
                <button
                  type="button"
                  onClick={() =>
                    setTransposeSemitones((v) => Math.max(-12, v - 1))
                  }
                  aria-label="Transpose chord display down"
                  className={`flex h-8 w-8 items-center justify-center rounded-full ${textPrimary}`}
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setTransposeSemitones(0)}
                  className={`min-w-[44px] px-1 text-center text-xs font-bold tabular-nums ${textPrimary}`}
                >
                  {transposeSemitones > 0
                    ? `+${transposeSemitones}`
                    : transposeSemitones}{" "}
                  st
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setTransposeSemitones((v) => Math.min(12, v + 1))
                  }
                  aria-label="Transpose chord display up"
                  className={`flex h-8 w-8 items-center justify-center rounded-full ${textPrimary}`}
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-16 pt-4">
            {!activeAnalysis || activeAnalysis.chords.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <Music2 className={`mb-3 h-10 w-10 ${textMuted}`} />
                <p className={`text-base font-bold ${textPrimary}`}>
                  No chords synced yet
                </p>
                <p
                  className={`mt-1.5 max-w-xs text-xs leading-relaxed ${textSecondary}`}
                >
                  No chords synced yet — analyze this song on StudioFlow PC, then tap Sync.
                </p>
              </div>
            ) : combinedTimeline.length > 0 ? (
              <div className="space-y-6">
                {combinedTimeline.map((item) => {
                  if (item.type === "instrumental") {
                    const isInstActive = activeState.activeItemKey === item.id;
                    return (
                      <div
                        key={item.id}
                        ref={(el) => {
                          itemRefs.current.set(item.id, el);
                        }}
                        onClick={() => onSeek(item.startTime)}
                        className={`rounded-2xl border px-3.5 py-2.5 ${
                          isInstActive
                            ? isLight
                              ? "border-[#1C1B18]/20 bg-[#1C1B18]/[0.08]"
                              : "border-white/25 bg-white/12"
                            : isLight
                              ? "border-[#1C1B18]/10 bg-[#1C1B18]/[0.03]"
                              : "border-white/8 bg-white/[0.03]"
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`text-sm font-bold ${textPrimary}`}>
                            ♪ {item.label}
                          </span>
                          {item.chords.map((ch, idx) => {
                            const clock = isPlaying ? liveTime : currentTime;
                            const activeCh =
                              clock >= ch.startTime && clock < ch.endTime;
                            return (
                              <span
                                key={`${ch.chordIndex}-${idx}`}
                                className={`rounded-md px-1.5 py-0.5 text-sm font-bold ${
                                  activeCh
                                    ? primaryBtn
                                    : isLight
                                      ? "bg-[#1C1B18]/[0.08] text-[#2563EB]"
                                      : "bg-white/10 text-sky-300"
                                }`}
                              >
                                {transposeChord(
                                  ch.rawChord,
                                  transposeSemitones,
                                  "sharps"
                                )}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  }

                  const key = `lyric-${item.lineIndex}`;
                  const isLineActive = activeState.activeItemKey === key;
                  const clock = isPlaying ? liveTime : currentTime;
                  const lineHasChord = item.words.some(
                    (w) => w.chords.length > 0
                  );

                  return (
                    <div
                      key={key}
                      ref={(el) => {
                        itemRefs.current.set(key, el);
                      }}
                      onClick={() => onSeek(item.startTime)}
                      className="text-left"
                    >
                      {item.sectionLabel && (
                        <p
                          className={`mb-1 text-[10px] font-bold uppercase tracking-[0.14em] ${textMuted}`}
                        >
                          {item.sectionLabel}
                        </p>
                      )}
                      <div
                        className={`flex flex-wrap items-baseline gap-x-2 ${
                          lineHasChord ? "gap-y-6 pt-5" : "gap-y-2"
                        }`}
                      >
                        {item.words.map((word, wIdx) => {
                          if (word.syllables && word.syllables.length > 0) {
                            const sylList = word.syllables;
                            return (
                              <span
                                key={`${key}-w-${wIdx}`}
                                data-mobile-syllable-word="true"
                                className="inline-flex items-baseline"
                              >
                                {sylList.map((syl, sIdx) => {
                                  const pct = isLineActive
                                    ? getSyllableProgressPct(syl, clock)
                                    : 0;
                                  const nextSylHasChord =
                                    sIdx + 1 < sylList.length &&
                                    sylList[sIdx + 1].chords.length > 0;
                                  const firstChordLen =
                                    syl.chords.length > 0
                                      ? transposeChord(
                                          syl.chords[0].rawChord,
                                          transposeSemitones,
                                          "sharps"
                                        ).length
                                      : 0;
                                  const minW =
                                    syl.chords.length > 0 && nextSylHasChord
                                      ? `${Math.max(firstChordLen + 1, 3)}ch`
                                      : undefined;

                                  return (
                                    <span
                                      key={`${key}-w-${wIdx}-s-${sIdx}`}
                                      style={minW ? { minWidth: minW } : undefined}
                                      className="relative inline-block"
                                    >
                                      {syl.chords.length > 0 && (
                                        <span className="pointer-events-none absolute -top-4.5 left-0 flex items-end gap-1.5 whitespace-nowrap">
                                          {syl.chords.map((ch, cIdx) => {
                                            const activeCh =
                                              clock >= ch.startTime &&
                                              clock < ch.endTime;
                                            return (
                                              <span
                                                key={`${ch.chordIndex}-${cIdx}`}
                                                className={`text-xs font-extrabold leading-none ${
                                                  activeCh
                                                    ? activeChordColor
                                                    : chordColor
                                                }`}
                                              >
                                                {transposeChord(
                                                  ch.rawChord,
                                                  transposeSemitones,
                                                  "sharps"
                                                )}
                                              </span>
                                            );
                                          })}
                                        </span>
                                      )}
                                      <span
                                        className={`text-lg font-bold leading-snug ${
                                          isLineActive && pct > 0
                                            ? textPrimary
                                            : textMuted
                                        }`}
                                      >
                                        {syl.text}
                                      </span>
                                    </span>
                                  );
                                })}
                              </span>
                            );
                          }

                          return (
                            <span
                              key={`${key}-w-${wIdx}`}
                              className="relative inline-block"
                            >
                              {word.chords.length > 0 && (
                                <span className="pointer-events-none absolute -top-4.5 left-0 flex items-end gap-1.5 whitespace-nowrap">
                                  {word.chords.map((ch, cIdx) => {
                                    const activeCh =
                                      clock >= ch.startTime &&
                                      clock < ch.endTime;
                                    return (
                                      <span
                                        key={`${ch.chordIndex}-${cIdx}`}
                                        className={`text-xs font-extrabold leading-none ${
                                          activeCh
                                            ? activeChordColor
                                            : chordColor
                                        }`}
                                      >
                                        {transposeChord(
                                          ch.rawChord,
                                          transposeSemitones,
                                          "sharps"
                                        )}
                                      </span>
                                    );
                                  })}
                                </span>
                              )}
                              <span
                                className={`text-lg font-bold leading-snug ${
                                  isLineActive ? textPrimary : textMuted
                                }`}
                              >
                                {word.text}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-4 gap-2">
                {activeAnalysis.chords
                  .filter((c) => c.chord && c.chord !== "N")
                  .map((ch, idx) => {
                    const clock = isPlaying ? liveTime : currentTime;
                    const activeCh =
                      clock >= ch.start_time && clock < ch.end_time;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => onSeek(ch.start_time)}
                        className={`min-h-[48px] rounded-xl border px-2 py-2 text-center text-sm font-bold transition-colors ${
                          activeCh
                            ? primaryBtn
                            : isLight
                              ? "border-[#1C1B18]/12 bg-[#1C1B18]/[0.05] text-[#1C1B18]"
                              : "border-white/10 bg-white/[0.06] text-white"
                        }`}
                      >
                        {transposeChord(ch.chord, transposeSemitones, "sharps")}
                      </button>
                    );
                  })}
              </div>
            )}
          </div>

          <div
            className={`flex shrink-0 items-center justify-between border-t px-5 py-2.5 backdrop-blur-md ${footerSurface}`}
          >
            <span className={`text-xs font-medium tabular-nums ${textSecondary}`}>
              {formatTime(currentTime)} / {formatTime(totalDuration)}
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onPrev}
                aria-label="Previous track"
                className={`flex h-11 w-11 items-center justify-center ${textPrimary}`}
              >
                <SkipBack className="h-5 w-5 fill-current" />
              </button>
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? "Pause" : "Play"}
                className={`flex h-11 w-11 items-center justify-center rounded-full ${primaryBtn}`}
              >
                {isPlaying ? (
                  <Pause className="h-5 w-5 fill-current" />
                ) : (
                  <Play className="ml-0.5 h-5 w-5 fill-current" />
                )}
              </button>
              <button
                type="button"
                onClick={onNext}
                aria-label="Next track"
                className={`flex h-11 w-11 items-center justify-center ${textPrimary}`}
              >
                <SkipForward className="h-5 w-5 fill-current" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slide-Up Mobile Queue Sheet */}
      <MobileQueueSheet
        open={queueOpen}
        queue={queue}
        currentIndex={queueIndex}
        coverUrls={coverUrls}
        contextLabel={contextLabel}
        onClose={() => setQueueOpen(false)}
        onSelectTrack={onSelectQueueIndex}
      />
    </div>
  );
}
