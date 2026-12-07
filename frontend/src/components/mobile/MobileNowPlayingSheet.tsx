"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Disc3,
  Heart,
  ListMusic,
  LocateFixed,
  Minus,
  Music2,
  PanelTop,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
} from "lucide-react";
import type { MobileTrack } from "@/lib/mobile/types";
import type { ChordMode, RepeatMode } from "@/types/studioflow";
import { useTheme } from "@/context/ThemeContext";
import { formatTime } from "@/lib/format";
import {
  buildCombinedSongTimeline,
  findExclusiveActiveTimelineItem,
} from "@/lib/chordLyricAlign";
import {
  EnharmonicPreference,
  getActiveKeySegment,
  getPreferredEnharmonicForKey,
  transposeChord,
  transposeKey,
} from "@/lib/chordTranspose";
import {
  getSyllableProgressPct,
  SyllableLineText,
} from "@/components/SyllableLineText";
import { MobileChordifyGrid } from "@/components/mobile/MobileChordifyGrid";
import { MobileQueueSheet } from "@/components/mobile/MobileQueueSheet";

export type MobileSheetMode = "track" | "lyrics" | "chords" | "both";

const SHEET_MODES: Array<{ id: MobileSheetMode; label: string }> = [
  { id: "track", label: "Track" },
  { id: "lyrics", label: "Lyrics" },
  { id: "chords", label: "Chords" },
  { id: "both", label: "Both" },
];

interface MobileNowPlayingSheetProps {
  open: boolean;
  /** Optional live upward drag offset (<= 0) from Floating Mini-Player swipe-up gesture */
  miniDragUpY?: number;
  track: MobileTrack;
  coverUrl: string | null;
  accentRgb: string;
  queue: MobileTrack[];
  queueIndex: number;
  queueOpen: boolean;
  coverUrls: Record<string, string>;
  contextLabel: string;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  transposeSemitones: number;
  getPreciseTime: () => number;
  onClose: () => void;
  onSetQueueOpen: (open: boolean) => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (sec: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: (trackId: string) => void;
  onSelectQueueIndex: (index: number) => void;
  onChangeTranspose: (nextSemitones: number) => void;
}

export function MobileNowPlayingSheet({
  open,
  miniDragUpY = 0,
  track,
  coverUrl,
  accentRgb,
  queue,
  queueIndex,
  queueOpen,
  coverUrls,
  contextLabel,
  isPlaying,
  currentTime,
  duration,
  shuffle,
  repeatMode,
  transposeSemitones,
  getPreciseTime,
  onClose,
  onSetQueueOpen,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onSelectQueueIndex,
  onChangeTranspose,
}: MobileNowPlayingSheetProps) {
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === "light";

  // Smooth GPU enter/exit mounting lifecycle (closed sheet sets pointer-events:none & unmounts)
  const isDraggingFromMini = !open && miniDragUpY < -4;
  const [rendered, setRendered] = useState(open || isDraggingFromMini);
  const [visible, setVisible] = useState(open);

  useEffect(() => {
    if (open) {
      setRendered(true);
      const raf = window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => setVisible(true));
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (isDraggingFromMini) {
      setRendered(true);
      setVisible(false);
      return;
    }
    setVisible(false);
    const tid = window.setTimeout(() => setRendered(false), 310);
    return () => window.clearTimeout(tid);
  }, [open, isDraggingFromMini]);

  const [sheetMode, setSheetMode] = useState<MobileSheetMode>("track");
  const [showRomanization, setShowRomanization] = useState(true);
  const [showTopStrip, setShowTopStrip] = useState(true);
  const [selectedChordMode, setSelectedChordMode] = useState<ChordMode>("normal");
  const [enharmonicPref, setEnharmonicPref] =
    useState<EnharmonicPreference>("sharps");

  // Manual scroll pause + Sync to playback pill for Lyrics & Both views
  const [manualScrollPaused, setManualScrollPaused] = useState(false);
  const programmaticScrollRef = useRef(false);
  const progTimerRef = useRef<number | null>(null);

  // Swipe-down to dismiss tracking (header + Track artwork)
  const dragStartYRef = useRef<number | null>(null);
  const dragStartTimeRef = useRef<number>(0);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const itemRefs = useRef<Map<string, HTMLElement | null>>(new Map());

  const hasNormalChords = Boolean(
    track.analyses?.normal && track.analyses.normal.chords.length > 0
  );
  const hasDetailedChords = Boolean(
    track.analyses?.detailed && track.analyses.detailed.chords.length > 0
  );

  // Sync preferred chord mode & enharmonic spelling when switching tracks
  useEffect(() => {
    const preferred: ChordMode =
      track.active_chord_mode === "detailed" && hasDetailedChords
        ? "detailed"
        : hasNormalChords
          ? "normal"
          : hasDetailedChords
            ? "detailed"
            : "normal";
    setSelectedChordMode(preferred);
    setManualScrollPaused(false);
  }, [track.id, track.active_chord_mode, hasNormalChords, hasDetailedChords]);

  const activeAnalysis = useMemo(() => {
    return (
      track.analyses?.[selectedChordMode] ||
      track.analyses?.normal ||
      track.analyses?.detailed ||
      null
    );
  }, [track.analyses, selectedChordMode]);

  useEffect(() => {
    if (activeAnalysis?.estimated_key) {
      setEnharmonicPref(
        getPreferredEnharmonicForKey(
          transposeKey(activeAnalysis.estimated_key, transposeSemitones, "sharps")
        )
      );
    }
  }, [activeAnalysis?.estimated_key, transposeSemitones]);

  useEffect(() => {
    setManualScrollPaused(false);
  }, [sheetMode]);

  useEffect(() => {
    return () => {
      if (progTimerRef.current) window.clearTimeout(progTimerRef.current);
    };
  }, []);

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
    sheetMode === "both" ? combinedTimeline : lyricsTimeline;

  // 60fps precise playback clock for zero-rush karaoke & beat-synced chord grids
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

  const markProgrammaticScroll = () => {
    programmaticScrollRef.current = true;
    if (progTimerRef.current) window.clearTimeout(progTimerRef.current);
    progTimerRef.current = window.setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 450);
  };

  useEffect(() => {
    if (
      !open ||
      (sheetMode !== "lyrics" && sheetMode !== "both") ||
      manualScrollPaused ||
      !activeState.activeItemKey
    ) {
      return;
    }
    const node = itemRefs.current.get(activeState.activeItemKey);
    if (node) {
      markProgrammaticScroll();
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [open, sheetMode, manualScrollPaused, activeState.activeItemKey]);

  const handleManualScroll = () => {
    if (programmaticScrollRef.current) return;
    if (!manualScrollPaused) {
      setManualScrollPaused(true);
    }
  };

  const handleResync = () => {
    setManualScrollPaused(false);
    if (activeState.activeItemKey) {
      const node = itemRefs.current.get(activeState.activeItemKey);
      if (node) {
        markProgrammaticScroll();
        node.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  };

  if (!rendered) return null;

  const progressPct =
    totalDuration > 0
      ? Math.min(100, Math.max(0, (currentTime / totalDuration) * 100))
      : 0;

  const activeKeySeg = getActiveKeySegment(
    activeAnalysis?.key_segments ?? [],
    isPlaying ? liveTime : currentTime
  );
  const rawKey = activeKeySeg?.key ?? activeAnalysis?.estimated_key ?? null;
  const displayedKey = rawKey
    ? transposeKey(rawKey, transposeSemitones, enharmonicPref)
    : null;

  const handleDismissTouchStart = (e: React.TouchEvent) => {
    dragStartYRef.current = e.touches[0]?.clientY ?? null;
    dragStartTimeRef.current = performance.now();
  };

  const handleDismissTouchMove = (e: React.TouchEvent) => {
    if (dragStartYRef.current === null) return;
    const dy = (e.touches[0]?.clientY ?? 0) - dragStartYRef.current;
    if (dy > 0) {
      setDragOffsetY(Math.min(360, dy));
    }
  };

  const handleDismissTouchEnd = () => {
    const dt = Math.max(1, performance.now() - dragStartTimeRef.current);
    const velocity = dragOffsetY / dt;
    if (dragOffsetY > 110 || (dragOffsetY > 36 && velocity > 0.45)) {
      setDragOffsetY(0);
      dragStartYRef.current = null;
      onClose();
      return;
    }
    setDragOffsetY(0);
    dragStartYRef.current = null;
  };

  // Compute GPU transform for open / closing / mini-player swipe-up reveal / swipe-down dismiss
  let sheetTransform = "translate3d(0, 100%, 0)";
  if (isDraggingFromMini) {
    sheetTransform = `translate3d(0, calc(100% + ${miniDragUpY}px), 0)`;
  } else if (visible) {
    sheetTransform =
      dragOffsetY > 0
        ? `translate3d(0, ${dragOffsetY}px, 0)`
        : "translate3d(0, 0, 0)";
  }
  const sheetTransition =
    isDraggingFromMini || dragOffsetY > 0
      ? "none"
      : "transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease";

  const sheetOpacity =
    dragOffsetY > 0
      ? Math.max(0.55, 1 - dragOffsetY / 700)
      : isDraggingFromMini
        ? Math.min(1, 0.65 + Math.abs(miniDragUpY) / 220)
        : visible
          ? 1
          : 0.92;

  // Opaque cover-adaptive backdrop in both Dark obsidian & warm Light paper modes
  const sheetBgColor = isLight ? "#EFECE6" : "#121212";
  const sheetBgImage = isLight
    ? `linear-gradient(180deg, rgba(${accentRgb}, 0.24) 0%, #EFECE6 46%, #E6E2DA 100%)`
    : `linear-gradient(180deg, rgba(${accentRgb}, 0.44) 0%, #151517 48%, #121212 100%)`;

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
  const footerSurface = isLight
    ? "border-[#1C1B18]/10 bg-[#EFECE6]/92"
    : "border-white/10 bg-[#121212]/90";
  const dividerBorder = isLight ? "border-[#1C1B18]/10" : "border-white/10";

  const modeIndex = Math.max(
    0,
    SHEET_MODES.findIndex((m) => m.id === sheetMode)
  );
  const clockSec = isPlaying ? liveTime : currentTime;

  const renderTransposeStepper = (compact = false) => {
    const isTransposed = transposeSemitones !== 0;
    return (
      <div
        data-mobile-transpose-control="true"
        className={`inline-flex items-center rounded-full border p-0.5 transition-colors ${
          isTransposed
            ? "border-[var(--accent-border)] bg-[var(--accent-soft)]"
            : surfacePill
        }`}
      >
        <button
          type="button"
          onClick={() => onChangeTranspose(Math.max(-12, transposeSemitones - 1))}
          disabled={transposeSemitones <= -12}
          aria-label="Transpose down 1 semitone"
          data-mobile-transpose-down="true"
          className={`flex items-center justify-center rounded-full active:scale-90 disabled:opacity-35 ${
            compact ? "h-7 w-7" : "h-8 w-8"
          } ${textPrimary}`}
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onChangeTranspose(0)}
          aria-label="Reset transpose to 0 semitones"
          data-mobile-transpose-value="true"
          className={`px-1.5 text-center font-extrabold tabular-nums ${
            compact ? "min-w-[44px] text-[11px]" : "min-w-[92px] text-xs"
          } ${isTransposed ? "text-[var(--accent-text)]" : textPrimary}`}
        >
          {compact
            ? `${transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} st`
            : `Transpose: ${transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} st`}
        </button>
        <button
          type="button"
          onClick={() => onChangeTranspose(Math.min(12, transposeSemitones + 1))}
          disabled={transposeSemitones >= 12}
          aria-label="Transpose up 1 semitone"
          data-mobile-transpose-up="true"
          className={`flex items-center justify-center rounded-full active:scale-90 disabled:opacity-35 ${
            compact ? "h-7 w-7" : "h-8 w-8"
          } ${textPrimary}`}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        {!compact && isTransposed && (
          <button
            type="button"
            onClick={() => onChangeTranspose(0)}
            aria-label="Reset transpose"
            className="mr-0.5 flex h-7 w-7 items-center justify-center rounded-full text-[var(--accent-text)] active:scale-90"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        )}
      </div>
    );
  };

  const renderChordUtilityStrip = (includeTopStripToggle: boolean) => (
    <div
      className={`flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b px-4 py-2 ${dividerBorder}`}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {displayedKey && (
          <span
            data-mobile-key-badge="true"
            className={`rounded-full border px-2.5 py-0.5 font-extrabold ${
              transposeSemitones !== 0
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : isLight
                  ? "border-[#1C1B18]/15 bg-[#1C1B18]/[0.06] text-[#1C1B18]"
                  : "border-white/15 bg-white/10 text-white"
            }`}
          >
            Key: {displayedKey}
          </span>
        )}
        {activeAnalysis?.bpm && (
          <span
            className={`rounded-full px-2 py-0.5 font-semibold tabular-nums ${
              isLight
                ? "bg-[#1C1B18]/[0.05] text-[#5C5851]"
                : "bg-white/8 text-white/75"
            }`}
          >
            {Math.round(activeAnalysis.bpm)} BPM
            {activeAnalysis.time_signature ? ` · ${activeAnalysis.time_signature}` : ""}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        {renderTransposeStepper(true)}

        <button
          type="button"
          onClick={() =>
            setEnharmonicPref((p) => (p === "sharps" ? "flats" : "sharps"))
          }
          aria-label="Toggle sharp or flat chord spelling"
          className={`flex h-8 min-w-[32px] items-center justify-center rounded-full border px-2 text-xs font-extrabold ${surfacePill} ${textPrimary}`}
        >
          {enharmonicPref === "sharps" ? "♯" : "♭"}
        </button>

        {hasNormalChords && hasDetailedChords && (
          <button
            type="button"
            onClick={() =>
              setSelectedChordMode((m) =>
                m === "normal" ? "detailed" : "normal"
              )
            }
            aria-label="Switch Normal or Detailed chords"
            className={`min-h-[32px] rounded-full border px-2.5 text-[10px] font-extrabold capitalize ${surfacePill} ${textPrimary}`}
          >
            {selectedChordMode}
          </button>
        )}

        {includeTopStripToggle && activeAnalysis && activeAnalysis.chords.length > 0 && (
          <button
            type="button"
            onClick={() => setShowTopStrip((v) => !v)}
            aria-label="Toggle top beat strip"
            aria-pressed={showTopStrip}
            className={`flex h-8 w-8 items-center justify-center rounded-full border transition-colors ${
              showTopStrip
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : `${surfacePill} ${textSecondary}`
            }`}
          >
            <PanelTop className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );

  const renderCompactTransportFooter = () => (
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
          className={`flex h-11 w-11 items-center justify-center active:scale-90 ${textPrimary}`}
        >
          <SkipBack className="h-5 w-5 fill-current" />
        </button>
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={isPlaying ? "Pause" : "Play"}
          className={`flex h-11 w-11 items-center justify-center rounded-full transition-transform active:scale-90 ${primaryBtn}`}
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
          className={`flex h-11 w-11 items-center justify-center active:scale-90 ${textPrimary}`}
        >
          <SkipForward className="h-5 w-5 fill-current" />
        </button>
      </div>
    </div>
  );

  return (
    <div
      data-mobile-now-playing="true"
      aria-hidden={!open && !isDraggingFromMini}
      className={`fixed inset-0 z-[90] flex flex-col overflow-hidden will-change-transform ${textPrimary} ${
        open ? "pointer-events-auto" : "pointer-events-none"
      }`}
      style={{
        transform: sheetTransform,
        transition: sheetTransition,
        opacity: sheetOpacity,
        backgroundColor: sheetBgColor,
        backgroundImage: sheetBgImage,
        paddingTop: "max(10px, env(safe-area-inset-top))",
        paddingBottom: "max(12px, env(safe-area-inset-bottom))",
      }}
    >
      {/* Top Swipe-Down Handle + Context Header + Queue Button */}
      <div
        onTouchStart={handleDismissTouchStart}
        onTouchMove={handleDismissTouchMove}
        onTouchEnd={handleDismissTouchEnd}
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
            onClick={() => onSetQueueOpen(true)}
            aria-label="Open Queue"
            data-mobile-queue-trigger="true"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:scale-95 ${iconBtnBg}`}
          >
            <ListMusic className="h-5 w-5" />
          </button>
        </div>

        {/* Gliding 4-Mode Pill Switcher: Track | Lyrics | Chords | Both */}
        <div className="mt-2.5 flex justify-center">
          <div
            data-mobile-sheet-pills="true"
            className={`relative grid w-full max-w-[336px] grid-cols-4 items-center rounded-full border p-1 backdrop-blur-md ${surfacePill}`}
          >
            {/* Gliding active background indicator */}
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute bottom-1 left-1 top-1 w-[calc(25%-2px)] rounded-full shadow-sm ${primaryBtn}`}
              style={{
                transform: `translate3d(${modeIndex * 100}%, 0, 0)`,
                transition: "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
            {SHEET_MODES.map((m) => {
              const active = sheetMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-mobile-pill={m.id}
                  aria-pressed={active}
                  onClick={() => setSheetMode(m.id)}
                  className={`relative z-10 min-h-[34px] rounded-full px-2 text-xs font-bold transition-colors ${
                    active
                      ? isLight
                        ? "text-[#F5F3EE]"
                        : "text-black"
                      : textSecondary
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Always-Visible Compact Track Identity Bar across Lyrics, Chords, & Both (including empty states!) */}
      {sheetMode !== "track" && (
        <div
          data-mobile-track-strip="true"
          className={`flex shrink-0 items-center justify-between gap-2.5 border-b px-4 py-2 ${dividerBorder}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div
              className={`h-9 w-9 shrink-0 overflow-hidden rounded-lg ${
                isLight ? "bg-[#E2DDD4]" : "bg-white/10"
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
                <div className="flex h-full w-full items-center justify-center">
                  <Disc3 className={`h-4.5 w-4.5 ${textMuted}`} />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className={`truncate text-xs font-extrabold leading-tight ${textPrimary}`}>
                {track.title}
              </p>
              <p className={`mt-0.5 truncate text-[11px] leading-tight ${textSecondary}`}>
                {track.artist}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {(sheetMode === "lyrics" || sheetMode === "both") && (
              <button
                type="button"
                onClick={() => setShowRomanization((v) => !v)}
                aria-label="Toggle romanization"
                aria-pressed={showRomanization}
                className={`min-h-[32px] rounded-full border px-2.5 text-xs font-bold transition-colors ${
                  showRomanization
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : `${surfacePill} ${textSecondary}`
                }`}
              >
                Aa
              </button>
            )}
            <button
              type="button"
              onClick={() => onToggleLike(track.id)}
              aria-label={track.is_liked ? "Remove from Liked" : "Add to Liked"}
              className="flex h-9 w-9 items-center justify-center rounded-full active:scale-90"
            >
              <Heart
                className={`h-4.5 w-4.5 transition-colors ${
                  track.is_liked
                    ? "fill-[var(--accent-color)] text-[var(--accent-color)]"
                    : textSecondary
                }`}
              />
            </button>
          </div>
        </div>
      )}

      {/* MODE 1: TRACK (Spotify-style player + compact Transpose control) */}
      {sheetMode === "track" ? (
        <div
          key="panel-track"
          className="sf-mobile-tab-enter flex min-h-0 flex-1 flex-col justify-between px-6 pb-2 pt-2"
        >
          {/* Large Crisp Square Album Art (supports swipe-down dismiss too!) */}
          <div
            onTouchStart={handleDismissTouchStart}
            onTouchMove={handleDismissTouchMove}
            onTouchEnd={handleDismissTouchEnd}
            className="flex min-h-0 flex-1 items-center justify-center py-2"
          >
            <div
              className={`aspect-square max-h-[320px] w-full max-w-[300px] overflow-hidden rounded-2xl border shadow-2xl transition-transform duration-300 ${
                visible ? "scale-100" : "scale-[0.94]"
              } ${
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

          {/* Track Metadata, Like, Seek Bar, Transport & Transpose Pill */}
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h2
                  className={`truncate text-xl font-extrabold tracking-[-0.02em] ${textPrimary}`}
                >
                  {track.title}
                </h2>
                <p
                  className={`mt-0.5 truncate text-sm font-medium ${textSecondary}`}
                >
                  {track.artist}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onToggleLike(track.id)}
                aria-label={
                  track.is_liked ? "Remove from Liked" : "Add to Liked"
                }
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:scale-90"
              >
                <Heart
                  className={`h-6 w-6 transition-colors ${
                    track.is_liked
                      ? "fill-[var(--accent-color)] text-[var(--accent-color)]"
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
                  accentColor: "var(--accent-color)",
                  background: isLight
                    ? `linear-gradient(90deg, var(--accent-color) ${progressPct}%, rgba(28,27,24,0.18) ${progressPct}%)`
                    : `linear-gradient(90deg, var(--accent-color) ${progressPct}%, rgba(255,255,255,0.22) ${progressPct}%)`,
                }}
              />
              <div
                className={`flex items-center justify-between text-[11px] font-medium tabular-nums ${textSecondary}`}
              >
                <span>{formatTime(currentTime)}</span>
                <span>{formatTime(totalDuration)}</span>
              </div>
            </div>

            {/* Spotify Transport Controls */}
            <div className="flex items-center justify-between pt-0.5">
              <button
                type="button"
                onClick={onToggleShuffle}
                aria-label="Toggle Shuffle"
                className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors active:scale-90 ${
                  shuffle ? "text-[var(--accent-color)]" : textSecondary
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
                className={`flex h-16 w-16 items-center justify-center rounded-full shadow-xl transition-transform active:scale-90 ${primaryBtn}`}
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
                className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors active:scale-90 ${
                  repeatMode !== "off"
                    ? "text-[var(--accent-color)]"
                    : textSecondary
                }`}
              >
                {repeatMode === "one" ? (
                  <Repeat1 className="h-5 w-5" />
                ) : (
                  <Repeat className="h-5 w-5" />
                )}
              </button>
            </div>

            {/* Dedicated Mobile Live Transpose Pill */}
            <div className="flex items-center justify-center pt-1">
              {renderTransposeStepper(false)}
            </div>
          </div>
        </div>
      ) : sheetMode === "lyrics" ? (
        /* MODE 2: LYRICS ONLY (Read-Only Per-Syllable Karaoke + Sync to playback) */
        <div
          key="panel-lyrics"
          className="sf-mobile-tab-enter relative flex min-h-0 flex-1 flex-col"
        >
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              onScroll={handleManualScroll}
              data-mobile-lyrics-scroll="true"
              className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-5 pb-20 pt-5"
            >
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
                              ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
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
                              liveTimeSec={clockSec}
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
                      <p className={`text-xl font-bold leading-snug ${textPrimary}`}>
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

            {/* Floating Sync to Playback Pill */}
            <div
              className={`pointer-events-none absolute bottom-3 left-0 right-0 flex justify-center transition-all duration-200 ${
                manualScrollPaused && lyricsTimeline.length > 0
                  ? "translate-y-0 opacity-100"
                  : "translate-y-3 opacity-0"
              }`}
            >
              <button
                type="button"
                data-mobile-sync-playback="true"
                onClick={handleResync}
                tabIndex={manualScrollPaused ? 0 : -1}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[var(--accent-color)] px-4 text-xs font-extrabold text-[var(--accent-foreground)] shadow-xl active:scale-95 ${
                  manualScrollPaused && lyricsTimeline.length > 0
                    ? "pointer-events-auto"
                    : "pointer-events-none"
                }`}
              >
                <LocateFixed className="h-3.5 w-3.5" />
                <span>Sync to playback</span>
              </button>
            </div>
          </div>

          {renderCompactTransportFooter()}
        </div>
      ) : sheetMode === "chords" ? (
        /* MODE 3: CHORDS ONLY (Dedicated Beat-Synced Mobile Chordify Bar Grid) */
        <div
          key="panel-chords"
          className="sf-mobile-tab-enter flex min-h-0 flex-1 flex-col"
        >
          {renderChordUtilityStrip(false)}

          {!activeAnalysis || activeAnalysis.chords.length === 0 ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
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
          ) : (
            <MobileChordifyGrid
              trackId={track.id}
              chords={activeAnalysis.chords}
              keySegments={activeAnalysis.key_segments ?? []}
              timeSignature={activeAnalysis.time_signature ?? track.time_signature}
              liveTimeSec={clockSec}
              transposeSemitones={transposeSemitones}
              enharmonicPref={enharmonicPref}
              isLight={isLight}
              variant="grid"
              onSeek={onSeek}
            />
          )}

          {renderCompactTransportFooter()}
        </div>
      ) : (
        /* MODE 4: BOTH (Combined Chords + Lyrics + Toggleable Top Beat Strip) */
        <div
          key="panel-both"
          className="sf-mobile-tab-enter flex min-h-0 flex-1 flex-col"
        >
          {renderChordUtilityStrip(true)}

          {showTopStrip &&
            activeAnalysis &&
            activeAnalysis.chords.length > 0 && (
              <MobileChordifyGrid
                trackId={track.id}
                chords={activeAnalysis.chords}
                keySegments={activeAnalysis.key_segments ?? []}
                timeSignature={
                  activeAnalysis.time_signature ?? track.time_signature
                }
                liveTimeSec={clockSec}
                transposeSemitones={transposeSemitones}
                enharmonicPref={enharmonicPref}
                isLight={isLight}
                variant="strip"
                onSeek={onSeek}
              />
            )}

          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              onScroll={handleManualScroll}
              data-mobile-both-scroll="true"
              className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-20 pt-4"
            >
              {(!activeAnalysis || activeAnalysis.chords.length === 0) &&
              (!lyrics || lyrics.lines.length === 0) ? (
                <div className="flex h-full flex-col items-center justify-center text-center">
                  <Music2 className={`mb-3 h-10 w-10 ${textMuted}`} />
                  <p className={`text-base font-bold ${textPrimary}`}>
                    No chords or lyrics synced yet
                  </p>
                  <p
                    className={`mt-1.5 max-w-xs text-xs leading-relaxed ${textSecondary}`}
                  >
                    Analyze chords &amp; lyrics on StudioFlow PC, then tap Sync.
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
                              ? "border-[var(--accent-border)] bg-[var(--accent-soft)]"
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
                              const activeCh =
                                clockSec >= ch.startTime &&
                                clockSec < ch.endTime;
                              return (
                                <span
                                  key={`${ch.chordIndex}-${idx}`}
                                  className={`rounded-md px-1.5 py-0.5 text-sm font-extrabold ${
                                    activeCh
                                      ? "bg-[var(--accent-color)] text-[var(--accent-foreground)]"
                                      : "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                                  }`}
                                >
                                  {transposeChord(
                                    ch.rawChord,
                                    transposeSemitones,
                                    enharmonicPref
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
                                      ? getSyllableProgressPct(syl, clockSec)
                                      : 0;
                                    const nextSylHasChord =
                                      sIdx + 1 < sylList.length &&
                                      sylList[sIdx + 1].chords.length > 0;
                                    const firstChordLen =
                                      syl.chords.length > 0
                                        ? transposeChord(
                                            syl.chords[0].rawChord,
                                            transposeSemitones,
                                            enharmonicPref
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
                                                clockSec >= ch.startTime &&
                                                clockSec < ch.endTime;
                                              return (
                                                <span
                                                  key={`${ch.chordIndex}-${cIdx}`}
                                                  className={`text-xs font-extrabold leading-none ${
                                                    activeCh
                                                      ? "text-[var(--accent-color)] underline decoration-2"
                                                      : "text-[var(--accent-text)] opacity-85"
                                                  }`}
                                                >
                                                  {transposeChord(
                                                    ch.rawChord,
                                                    transposeSemitones,
                                                    enharmonicPref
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
                                        clockSec >= ch.startTime &&
                                        clockSec < ch.endTime;
                                      return (
                                        <span
                                          key={`${ch.chordIndex}-${cIdx}`}
                                          className={`text-xs font-extrabold leading-none ${
                                            activeCh
                                              ? "text-[var(--accent-color)] underline decoration-2"
                                              : "text-[var(--accent-text)] opacity-85"
                                          }`}
                                        >
                                          {transposeChord(
                                            ch.rawChord,
                                            transposeSemitones,
                                            enharmonicPref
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
                        {showRomanization && item.romanized && (
                          <p
                            className={`mt-1 text-xs leading-snug ${
                              isLineActive
                                ? `font-semibold ${textPrimary} opacity-85`
                                : textMuted
                            }`}
                          >
                            {item.romanized}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : activeAnalysis && activeAnalysis.chords.length > 0 ? (
                <div className="space-y-3">
                  <p className={`text-xs ${textSecondary}`}>
                    Synced lyrics unavailable — showing beat-synced chords:
                  </p>
                  <div className="grid grid-cols-4 gap-2">
                    {activeAnalysis.chords
                      .filter((c) => c.chord && c.chord !== "N")
                      .map((ch, idx) => {
                        const activeCh =
                          clockSec >= ch.start_time && clockSec < ch.end_time;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => onSeek(ch.start_time)}
                            className={`min-h-[44px] rounded-xl border px-2 py-2 text-center text-xs font-extrabold transition-colors ${
                              activeCh
                                ? "border-[var(--accent-color)] bg-[var(--accent-color)] text-[var(--accent-foreground)]"
                                : isLight
                                  ? "border-[#1C1B18]/12 bg-[#1C1B18]/[0.05] text-[#1C1B18]"
                                  : "border-white/10 bg-white/[0.06] text-white"
                            }`}
                          >
                            {transposeChord(
                              ch.chord,
                              transposeSemitones,
                              enharmonicPref
                            )}
                          </button>
                        );
                      })}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {lyrics?.lines.map((ln, idx) => (
                    <div key={idx}>
                      <p className={`text-lg font-bold leading-snug ${textPrimary}`}>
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

            {/* Floating Sync to Playback Pill */}
            <div
              className={`pointer-events-none absolute bottom-3 left-0 right-0 flex justify-center transition-all duration-200 ${
                manualScrollPaused && combinedTimeline.length > 0
                  ? "translate-y-0 opacity-100"
                  : "translate-y-3 opacity-0"
              }`}
            >
              <button
                type="button"
                data-mobile-sync-playback="true"
                onClick={handleResync}
                tabIndex={manualScrollPaused ? 0 : -1}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[var(--accent-color)] px-4 text-xs font-extrabold text-[var(--accent-foreground)] shadow-xl active:scale-95 ${
                  manualScrollPaused && combinedTimeline.length > 0
                    ? "pointer-events-auto"
                    : "pointer-events-none"
                }`}
              >
                <LocateFixed className="h-3.5 w-3.5" />
                <span>Sync to playback</span>
              </button>
            </div>
          </div>

          {renderCompactTransportFooter()}
        </div>
      )}

      {/* Slide-Up Mobile Queue Sheet */}
      <MobileQueueSheet
        open={queueOpen}
        queue={queue}
        currentIndex={queueIndex}
        coverUrls={coverUrls}
        contextLabel={contextLabel}
        onClose={() => onSetQueueOpen(false)}
        onSelectTrack={onSelectQueueIndex}
      />
    </div>
  );
}
