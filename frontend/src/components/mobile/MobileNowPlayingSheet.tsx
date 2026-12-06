"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Disc3,
  Heart,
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

export type MobileSheetMode = "player" | "lyrics" | "chords";

interface MobileNowPlayingSheetProps {
  open: boolean;
  track: MobileTrack;
  coverUrl: string | null;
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
}

function formatAudioQualityBadge(ext: string): string {
  const clean = (ext || "").replace(/^\./, "").toUpperCase();
  if (!clean) return "Original Audio";
  return clean === "FLAC" || clean === "WAV"
    ? `Lossless ${clean}`
    : `Original ${clean}`;
}

export function MobileNowPlayingSheet({
  open,
  track,
  coverUrl,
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
}: MobileNowPlayingSheetProps) {
  const [sheetMode, setSheetMode] = useState<MobileSheetMode>("player");
  const [showRomanization, setShowRomanization] = useState(true);
  const [transposeSemitones, setTransposeSemitones] = useState(0);
  const [bgAccentRgb, setBgAccentRgb] = useState<string>("37, 99, 235");

  const dragStartYRef = useRef<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const itemRefs = useRef<Map<string, HTMLElement | null>>(new Map());

  // Reset transpose when track changes
  useEffect(() => {
    setTransposeSemitones(0);
  }, [track.id]);

  // Cover-adaptive gradient color extraction
  useEffect(() => {
    let active = true;
    if (!coverUrl) {
      setBgAccentRgb("37, 99, 235");
      return;
    }
    void extractArtworkPalette(coverUrl).then((palette) => {
      if (!active || !palette) return;
      if (palette.accentDark?.rgb) {
        setBgAccentRgb(palette.accentDark.rgb);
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
  }, [coverUrl]);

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

  const activeTimeline = sheetMode === "chords" ? combinedTimeline : lyricsTimeline;

  // 60fps precise time for zero-rush syllable karaoke & chord highlight
  const [liveTime, setLiveTime] = useState(currentTime);
  const [activeState, setActiveState] = useState(() =>
    findExclusiveActiveTimelineItem(activeTimeline, currentTime)
  );

  useEffect(() => {
    if (!open || sheetMode === "player") return;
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
    if (!open || sheetMode === "player" || !activeState.activeItemKey) return;
    const node = itemRefs.current.get(activeState.activeItemKey);
    if (node) {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [open, sheetMode, activeState.activeItemKey]);

  if (!open) return null;

  const progressPct =
    totalDuration > 0 ? Math.min(100, Math.max(0, (currentTime / totalDuration) * 100)) : 0;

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

  return (
    <div
      data-mobile-now-playing="true"
      className="fixed inset-0 z-[90] flex flex-col overflow-hidden text-white transition-transform duration-150"
      style={{
        transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
        backgroundColor: "#0B0B0D",
        backgroundImage: `linear-gradient(180deg, rgba(${bgAccentRgb}, 0.48) 0%, #111216 48%, #0B0B0D 100%)`,
        paddingTop: "max(12px, env(safe-area-inset-top))",
        paddingBottom: "max(16px, env(safe-area-inset-bottom))",
      }}
    >
      {/* Top Swipe Handle + Pill Switcher */}
      <div
        onTouchStart={handleHeaderTouchStart}
        onTouchMove={handleHeaderTouchMove}
        onTouchEnd={handleHeaderTouchEnd}
        className="shrink-0 px-4 pb-2"
      >
        <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-white/25" />

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            aria-label="Minimize Now Playing"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
          >
            <ChevronDown className="h-5 w-5" />
          </button>

          {/* Player / Lyrics / Chords Segmented Switcher */}
          <div
            data-mobile-sheet-pills="true"
            className="flex items-center rounded-full border border-white/12 bg-black/35 p-1 backdrop-blur-md"
          >
            {(["player", "lyrics", "chords"] as MobileSheetMode[]).map((m) => (
              <button
                key={m}
                type="button"
                data-mobile-pill={m}
                aria-pressed={sheetMode === m}
                onClick={() => setSheetMode(m)}
                className={`min-h-[34px] rounded-full px-3.5 text-xs font-bold capitalize transition-all ${
                  sheetMode === m
                    ? "bg-white text-black shadow-sm"
                    : "text-white/70 hover:text-white"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="flex h-11 w-11 shrink-0 items-center justify-center">
            {track.is_liked && (
              <Heart className="h-5 w-5 fill-emerald-400 text-emerald-400" />
            )}
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      {sheetMode === "player" ? (
        <div className="flex min-h-0 flex-1 flex-col justify-between px-6 pb-4 pt-3">
          {/* Album Art */}
          <div className="flex min-h-0 flex-1 items-center justify-center py-2">
            <div className="aspect-square max-h-[360px] w-full max-w-[320px] overflow-hidden rounded-2xl border border-white/10 bg-white/5 shadow-2xl">
              {coverUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={coverUrl}
                  alt={track.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950">
                  <Disc3 className="h-20 w-20 text-white/30" />
                </div>
              )}
            </div>
          </div>

          {/* Track Metadata + Quality Badge */}
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-xl font-extrabold tracking-[-0.02em] text-white">
                  {track.title}
                </h2>
                <p className="mt-0.5 truncate text-sm font-medium text-white/70">
                  {track.artist}
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-bold tracking-wide text-white/90">
                {formatAudioQualityBadge(track.audio_ext)}
              </span>
            </div>

            {/* Seek Bar */}
            <div className="space-y-1.5">
              <input
                type="range"
                min={0}
                max={Math.max(1, totalDuration)}
                step={0.1}
                value={Math.min(currentTime, Math.max(1, totalDuration))}
                onChange={(e) => onSeek(Number(e.target.value))}
                aria-label="Seek audio position"
                className="h-2 w-full cursor-pointer appearance-none rounded-full bg-white/20 accent-white"
                style={{
                  background: `linear-gradient(90deg, #ffffff ${progressPct}%, rgba(255,255,255,0.22) ${progressPct}%)`,
                }}
              />
              <div className="flex items-center justify-between text-[11px] font-medium tabular-nums text-white/65">
                <span>{formatTime(currentTime)}</span>
                <span>{formatTime(totalDuration)}</span>
              </div>
            </div>

            {/* Playback Controls (>= 44px touch targets) */}
            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={onToggleShuffle}
                aria-label="Toggle Shuffle"
                className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                  shuffle ? "text-emerald-400" : "text-white/60"
                }`}
              >
                <Shuffle className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={onPrev}
                aria-label="Previous track"
                className="flex h-12 w-12 items-center justify-center rounded-full text-white active:scale-90"
              >
                <SkipBack className="h-7 w-7 fill-current" />
              </button>

              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? "Pause" : "Play"}
                className="flex h-16 w-16 items-center justify-center rounded-full bg-white text-black shadow-xl active:scale-95"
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
                className="flex h-12 w-12 items-center justify-center rounded-full text-white active:scale-90"
              >
                <SkipForward className="h-7 w-7 fill-current" />
              </button>

              <button
                type="button"
                onClick={onCycleRepeat}
                aria-label="Cycle Repeat Mode"
                className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                  repeatMode !== "off" ? "text-emerald-400" : "text-white/60"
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
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Compact Sub-header */}
          <div className="flex shrink-0 items-center justify-between gap-2 px-5 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-white">{track.title}</p>
              <p className="truncate text-xs text-white/60">{track.artist}</p>
            </div>
            <button
              type="button"
              onClick={() => setShowRomanization((v) => !v)}
              className={`min-h-[34px] rounded-full border px-3 text-xs font-bold ${
                showRomanization
                  ? "border-white/30 bg-white/15 text-white"
                  : "border-white/10 bg-white/5 text-white/55"
              }`}
            >
              Aa
            </button>
          </div>

          {/* Scrollable Syllable Karaoke Lyrics */}
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-20 pt-6">
            {!lyrics || lyrics.lines.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-white/60">
                <Music2 className="mb-3 h-10 w-10 text-white/30" />
                <p className="text-base font-bold text-white">No synced lyrics yet</p>
                <p className="mt-1 max-w-xs text-xs leading-relaxed text-white/60">
                  Run Studio Syllable AI Lyrics on your laptop, then tap Sync on your phone to save them offline.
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
                            ? "border-white/25 bg-white/12 text-white"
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
                        <span className="mb-1 block text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
                          {item.sectionLabel}
                        </span>
                      )}
                      <span
                        className={`block text-[22px] font-extrabold leading-[1.35] tracking-[-0.02em] transition-colors ${
                          isActive ? "text-white" : "text-white/42"
                        }`}
                      >
                        {item.hasSyllables ? (
                          <SyllableLineText
                            rawText={item.rawText}
                            syllables={item.syllables}
                            isActive={isActive}
                            liveTimeSec={isPlaying ? liveTime : currentTime}
                            isLight={false}
                          />
                        ) : (
                          item.rawText
                        )}
                      </span>
                      {showRomanization && item.romanized && (
                        <span
                          className={`mt-1 block text-xs leading-snug ${
                            isActive ? "font-medium text-white/90" : "text-white/35"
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
                    <p className="text-xl font-bold leading-snug text-white/90">
                      {ln.text}
                    </p>
                    {showRomanization && ln.romanized && (
                      <p className="mt-1 text-xs text-white/55">{ln.romanized}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Persistent Compact Transport Footer */}
          <div className="flex shrink-0 items-center justify-between border-t border-white/10 bg-black/35 px-5 py-2.5 backdrop-blur-md">
            <span className="text-xs font-medium tabular-nums text-white/65">
              {formatTime(currentTime)} / {formatTime(totalDuration)}
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onPrev}
                aria-label="Previous track"
                className="flex h-11 w-11 items-center justify-center text-white"
              >
                <SkipBack className="h-5 w-5 fill-current" />
              </button>
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? "Pause" : "Play"}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-black"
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
                className="flex h-11 w-11 items-center justify-center text-white"
              >
                <SkipForward className="h-5 w-5 fill-current" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* CHORDS + LYRICS VIEW */
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Key & Transpose Control Strip */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2">
            <div className="flex items-center gap-2 text-xs">
              {displayedKey && (
                <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-1 font-bold text-white">
                  Key: {displayedKey}
                </span>
              )}
              {activeAnalysis?.bpm && (
                <span className="rounded-full bg-white/5 px-2 py-1 font-medium tabular-nums text-white/70">
                  {Math.round(activeAnalysis.bpm)} BPM
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 rounded-full border border-white/15 bg-black/30 p-0.5">
              <button
                type="button"
                onClick={() => setTransposeSemitones((v) => Math.max(-12, v - 1))}
                aria-label="Transpose down"
                className="flex h-8 w-8 items-center justify-center rounded-full text-white active:bg-white/15"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setTransposeSemitones(0)}
                className="min-w-[44px] px-1 text-center text-xs font-bold tabular-nums text-white"
              >
                {transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} st
              </button>
              <button
                type="button"
                onClick={() => setTransposeSemitones((v) => Math.min(12, v + 1))}
                aria-label="Transpose up"
                className="flex h-8 w-8 items-center justify-center rounded-full text-white active:bg-white/15"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-20 pt-5">
            {!activeAnalysis || activeAnalysis.chords.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-white/60">
                <Music2 className="mb-3 h-10 w-10 text-white/30" />
                <p className="text-base font-bold text-white">No chord analysis synced</p>
                <p className="mt-1 max-w-xs text-xs leading-relaxed text-white/60">
                  Analyze chords for this track on your laptop, then sync to read transposed chords offline.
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
                            ? "border-white/25 bg-white/12"
                            : "border-white/8 bg-white/[0.03]"
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-white/85">
                            ♪ {item.label}
                          </span>
                          {item.chords.map((ch, idx) => {
                            const clock = isPlaying ? liveTime : currentTime;
                            const activeCh = clock >= ch.startTime && clock < ch.endTime;
                            return (
                              <span
                                key={`${ch.chordIndex}-${idx}`}
                                className={`rounded-md px-1.5 py-0.5 text-sm font-bold ${
                                  activeCh
                                    ? "bg-white text-black"
                                    : "bg-white/10 text-sky-300"
                                }`}
                              >
                                {transposeChord(ch.rawChord, transposeSemitones, "sharps")}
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
                  const lineHasChord = item.words.some((w) => w.chords.length > 0);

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
                        <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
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
                                  // Only reserve minimal spacing if two adjacent syllables BOTH carry chords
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
                                              clock >= ch.startTime && clock < ch.endTime;
                                            return (
                                              <span
                                                key={`${ch.chordIndex}-${cIdx}`}
                                                className={`text-xs font-extrabold leading-none ${
                                                  activeCh
                                                    ? "text-white underline decoration-2"
                                                    : "text-sky-300/90"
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
                                          isLineActive
                                            ? pct > 0
                                              ? "text-white"
                                              : "text-white/45"
                                            : "text-white/45"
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
                                      clock >= ch.startTime && clock < ch.endTime;
                                    return (
                                      <span
                                        key={`${ch.chordIndex}-${cIdx}`}
                                        className={`text-xs font-extrabold leading-none ${
                                          activeCh
                                            ? "text-white underline decoration-2"
                                            : "text-sky-300/90"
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
                                  isLineActive ? "text-white" : "text-white/45"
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
              /* Chord Grid Fallback when track has chords but no synced lyrics */
              <div className="grid grid-cols-4 gap-2">
                {activeAnalysis.chords
                  .filter((c) => c.chord && c.chord !== "N")
                  .map((ch, idx) => {
                    const clock = isPlaying ? liveTime : currentTime;
                    const activeCh = clock >= ch.start_time && clock < ch.end_time;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => onSeek(ch.start_time)}
                        className={`min-h-[48px] rounded-xl border px-2 py-2 text-center text-sm font-bold transition-colors ${
                          activeCh
                            ? "border-white bg-white text-black"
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

          {/* Persistent Compact Transport Footer */}
          <div className="flex shrink-0 items-center justify-between border-t border-white/10 bg-black/35 px-5 py-2.5 backdrop-blur-md">
            <span className="text-xs font-medium tabular-nums text-white/65">
              {formatTime(currentTime)} / {formatTime(totalDuration)}
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onPrev}
                aria-label="Previous track"
                className="flex h-11 w-11 items-center justify-center text-white"
              >
                <SkipBack className="h-5 w-5 fill-current" />
              </button>
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? "Pause" : "Play"}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-black"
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
                className="flex h-11 w-11 items-center justify-center text-white"
              >
                <SkipForward className="h-5 w-5 fill-current" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
