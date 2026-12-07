"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Heart,
  LayoutGrid,
  ListMusic,
  LocateFixed,
  Maximize2,
  Mic2,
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
  SlidersHorizontal,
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
import {
  buildMobileChordMeasures,
  findMobileActiveBeatIndex,
  MobileChordifyGrid,
  scrollElementToUpperZone,
} from "@/components/mobile/MobileChordifyGrid";
import { MobileCoverArt } from "@/components/mobile/MobileCoverArt";
import { MobileQueueSheet } from "@/components/mobile/MobileQueueSheet";
import { getEqPresetLabel, isEqFlat, type MobileEqState } from "@/lib/mobile/eqPresets";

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
  eqState: MobileEqState;
  getPreciseTime: () => number;
  onClose: () => void;
  onSetQueueOpen: (open: boolean) => void;
  onOpenEqualizer: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (sec: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: (trackId: string) => void;
  onSelectQueueIndex: (index: number) => void;
  onReorderUpcoming: (fromUpcomingIdx: number, toUpcomingIdx: number) => void;
  onRemoveUpcoming: (queueIndex: number) => void;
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
  eqState,
  getPreciseTime,
  onClose,
  onSetQueueOpen,
  onOpenEqualizer,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onSelectQueueIndex,
  onReorderUpcoming,
  onRemoveUpcoming,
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

  // Two independent On/Off toggles (matching StudioFlow PC):
  //   both OFF -> Scrollable Spotify-style Now Playing
  //   Lyrics ON -> Lyrics Only
  //   Chords ON -> Chords Only
  //   both ON -> Combined Chords + Lyrics
  const [showLyrics, setShowLyrics] = useState(false);
  const [showChords, setShowChords] = useState(false);
  const [showRomanization, setShowRomanization] = useState(true);
  const [showTopStrip, setShowTopStrip] = useState(true);
  const [selectedChordMode, setSelectedChordMode] = useState<ChordMode>("normal");
  const [enharmonicPref, setEnharmonicPref] =
    useState<EnharmonicPreference>("sharps");

  const viewMode: "now-playing" | "lyrics" | "chords" | "both" =
    showLyrics && showChords
      ? "both"
      : showLyrics
        ? "lyrics"
        : showChords
          ? "chords"
          : "now-playing";

  // Manual scroll pause + Sync to playback pill for Lyrics & Combined views
  const [manualScrollPaused, setManualScrollPaused] = useState(false);
  const programmaticScrollRef = useRef(false);
  const progTimerRef = useRef<number | null>(null);

  // Explicit scroll container refs for upper ~22% alignment & scroll-safe swipe-down dismissal
  const nowPlayingScrollRef = useRef<HTMLDivElement | null>(null);
  const lyricsScrollRef = useRef<HTMLDivElement | null>(null);
  const bothScrollRef = useRef<HTMLDivElement | null>(null);

  // Swipe-down to dismiss tracking (header grabber always works; scrollable Now Playing ONLY when scrollTop <= 0!)
  const dragStartYRef = useRef<number | null>(null);
  const dragStartTimeRef = useRef<number>(0);
  const dragAllowedRef = useRef<boolean>(false);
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
  }, [viewMode]);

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
    viewMode === "both" ? combinedTimeline : lyricsTimeline;

  // 60fps precise playback clock (keeps Lyrics/Chords views & Now Playing preview cards live!)
  const [liveTime, setLiveTime] = useState(currentTime);
  const [activeState, setActiveState] = useState(() =>
    findExclusiveActiveTimelineItem(activeTimeline, currentTime)
  );

  useEffect(() => {
    if (!open) return;
    if (!isPlaying) {
      setLiveTime(currentTime);
      setActiveState(findExclusiveActiveTimelineItem(activeTimeline, currentTime));
      return;
    }

    let rafId = 0;
    let lastTs = 0;
    const minInterval = viewMode === "now-playing" ? 120 : 24;
    const tick = (ts: number) => {
      const now = getPreciseTime();
      const next = findExclusiveActiveTimelineItem(activeTimeline, now);
      setActiveState((prev) =>
        prev.activeItemKey === next.activeItemKey &&
        prev.activeItemIndex === next.activeItemIndex
          ? prev
          : next
      );
      if (ts - lastTs >= minInterval) {
        lastTs = ts;
        setLiveTime(now);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, viewMode, isPlaying, currentTime, activeTimeline, getPreciseTime]);

  const markProgrammaticScroll = () => {
    programmaticScrollRef.current = true;
    if (progTimerRef.current) window.clearTimeout(progTimerRef.current);
    progTimerRef.current = window.setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 950);
  };

  // Auto-scroll active lyric/combined item into the upper ~22% reading zone
  useEffect(() => {
    if (
      !open ||
      (viewMode !== "lyrics" && viewMode !== "both") ||
      manualScrollPaused ||
      !activeState.activeItemKey
    ) {
      return;
    }
    const container =
      viewMode === "both" ? bothScrollRef.current : lyricsScrollRef.current;
    const node = itemRefs.current.get(activeState.activeItemKey);
    if (container && node) {
      markProgrammaticScroll();
      scrollElementToUpperZone(container, node, 0.22, "smooth");
    }
  }, [open, viewMode, manualScrollPaused, activeState.activeItemKey]);

  const handleManualScroll = () => {
    if (programmaticScrollRef.current) return;
    if (!manualScrollPaused) {
      setManualScrollPaused(true);
    }
  };

  const handleResync = () => {
    setManualScrollPaused(false);
    const container =
      viewMode === "both" ? bothScrollRef.current : lyricsScrollRef.current;
    if (container && activeState.activeItemKey) {
      const node = itemRefs.current.get(activeState.activeItemKey);
      if (node) {
        markProgrammaticScroll();
        scrollElementToUpperZone(container, node, 0.22, "smooth");
      }
    }
  };

  // Precomputed live data for the Scrollable Now Playing preview cards
  const clockSec = isPlaying ? liveTime : currentTime;

  const previewMeasures = useMemo(() => {
    if (!activeAnalysis || activeAnalysis.chords.length === 0) return [];
    return buildMobileChordMeasures(
      activeAnalysis.chords,
      activeAnalysis.key_segments ?? []
    );
  }, [activeAnalysis]);

  const previewActiveBeatIdx = useMemo(() => {
    if (!activeAnalysis || activeAnalysis.chords.length === 0) return -1;
    return findMobileActiveBeatIndex(activeAnalysis.chords, clockSec);
  }, [activeAnalysis, clockSec]);

  const previewChordBars = useMemo(() => {
    if (previewMeasures.length === 0) return [];
    const activeBarNum =
      previewActiveBeatIdx >= 0 && activeAnalysis
        ? activeAnalysis.chords[previewActiveBeatIdx]?.bar ?? -1
        : -1;
    const idx =
      activeBarNum >= 0
        ? Math.max(
            0,
            previewMeasures.findIndex((m) => m.bar === activeBarNum)
          )
        : 0;
    return previewMeasures.slice(idx, idx + 3);
  }, [previewMeasures, previewActiveBeatIdx, activeAnalysis]);

  const previewLyricSlice = useMemo(() => {
    if (lyricsTimeline.length > 0) {
      const lyricOnly = lyricsTimeline.filter((it) => it.type === "lyric");
      if (lyricOnly.length === 0) return [];
      const activeIdx = lyricOnly.findIndex(
        (it) => `lyric-${it.lineIndex}` === activeState.activeItemKey
      );
      const center = activeIdx >= 0 ? activeIdx : 0;
      const start = Math.max(0, center - (activeIdx > 0 ? 1 : 0));
      return lyricOnly.slice(start, start + 4).map((it) => ({
        key: `lyric-${it.lineIndex}`,
        text: it.rawText,
        romanized: it.romanized,
        isActive: `lyric-${it.lineIndex}` === activeState.activeItemKey,
      }));
    }
    if (lyrics && lyrics.lines.length > 0) {
      return lyrics.lines.slice(0, 4).map((ln, idx) => ({
        key: `plain-${idx}`,
        text: ln.text,
        romanized: ln.romanized,
        isActive: idx === 0,
      }));
    }
    return [];
  }, [lyricsTimeline, activeState.activeItemKey, lyrics]);

  const upNextPreview = useMemo(() => {
    return queue
      .map((item, idx) => ({ item, idx }))
      .filter(({ idx }) => idx > queueIndex)
      .slice(0, 3);
  }, [queue, queueIndex]);

  if (!rendered) return null;

  const progressPct =
    totalDuration > 0
      ? Math.min(100, Math.max(0, (currentTime / totalDuration) * 100))
      : 0;

  const activeKeySeg = getActiveKeySegment(
    activeAnalysis?.key_segments ?? [],
    clockSec
  );
  const rawKey = activeKeySeg?.key ?? activeAnalysis?.estimated_key ?? null;
  const displayedKey = rawKey
    ? transposeKey(rawKey, transposeSemitones, enharmonicPref)
    : null;

  // Header grabber ALWAYS allows swipe-down dismiss
  const handleHeaderTouchStart = (e: React.TouchEvent) => {
    dragStartYRef.current = e.touches[0]?.clientY ?? null;
    dragStartTimeRef.current = performance.now();
    dragAllowedRef.current = true;
  };

  // Scrollable Now Playing content ONLY allows swipe-down dismiss when scrollTop <= 0!
  const handleScrollContentTouchStart = (e: React.TouchEvent) => {
    const scroller = nowPlayingScrollRef.current;
    const atTop = !scroller || scroller.scrollTop <= 1;
    dragStartYRef.current = e.touches[0]?.clientY ?? null;
    dragStartTimeRef.current = performance.now();
    dragAllowedRef.current = atTop;
  };

  const handleDismissTouchMove = (e: React.TouchEvent) => {
    if (!dragAllowedRef.current || dragStartYRef.current === null) return;
    const dy = (e.touches[0]?.clientY ?? 0) - dragStartYRef.current;
    // If inside scrollable Now Playing and user scrolls down (dy < 0) or container moved off top, abort sheet drag
    if (viewMode === "now-playing") {
      const scroller = nowPlayingScrollRef.current;
      if (dy < 0 || (scroller && scroller.scrollTop > 1)) {
        dragAllowedRef.current = false;
        if (dragOffsetY !== 0) setDragOffsetY(0);
        return;
      }
      if (dy > 8) {
        setDragOffsetY(Math.min(360, dy - 8));
      }
      return;
    }
    if (dy > 0) {
      setDragOffsetY(Math.min(360, dy));
    }
  };

  const handleDismissTouchEnd = () => {
    const dt = Math.max(1, performance.now() - dragStartTimeRef.current);
    const velocity = dragOffsetY / dt;
    const shouldClose =
      dragAllowedRef.current &&
      (dragOffsetY > 110 || (dragOffsetY > 36 && velocity > 0.45));
    setDragOffsetY(0);
    dragStartYRef.current = null;
    dragAllowedRef.current = false;
    if (shouldClose) {
      onClose();
    }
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
  const sheetBgColor = isLight ? "#E6E2DA" : "#121212";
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
    ? "border-[#1C1B18]/10 bg-[#E6E2DA]/95"
    : "border-white/10 bg-[#121212]/95";
  const dividerBorder = isLight ? "border-[#1C1B18]/10" : "border-white/10";
  const neutralCardClass = isLight
    ? "border-[#1C1B18]/10 bg-[#F5F3EE]/88"
    : "border-white/10 bg-white/[0.06]";
  const coverCardStyle: React.CSSProperties = isLight
    ? {
        backgroundColor: "#EFECE6",
        backgroundImage: `linear-gradient(145deg, rgba(${accentRgb}, 0.18) 0%, rgba(245, 243, 238, 0.94) 100%)`,
      }
    : {
        backgroundColor: "#1B1B1F",
        backgroundImage: `linear-gradient(145deg, rgba(${accentRgb}, 0.34) 0%, rgba(24, 24, 28, 0.94) 100%)`,
      };

  const hasAnyLyrics = Boolean(lyrics && lyrics.lines.length > 0);
  const hasAnyChords = Boolean(activeAnalysis && activeAnalysis.chords.length > 0);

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

        {includeTopStripToggle && hasAnyChords && (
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
      data-mobile-study-footer="true"
      className={`flex shrink-0 flex-col gap-1 border-t px-4 pb-2 pt-2 backdrop-blur-md ${footerSurface}`}
    >
      {/* Interactive Touch-Friendly Seekbar (Lyrics, Chords & Combined modes) */}
      <div
        className="flex items-center gap-2.5"
        onTouchStart={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span
          className={`w-[36px] shrink-0 text-[11px] font-semibold tabular-nums ${textSecondary}`}
        >
          {formatTime(currentTime)}
        </span>
        <div className="flex min-h-[32px] flex-1 items-center">
          <input
            type="range"
            min={0}
            max={Math.max(1, totalDuration)}
            step={0.1}
            value={Math.min(currentTime, Math.max(1, totalDuration))}
            onChange={(e) => onSeek(Number(e.target.value))}
            aria-label="Seek playback position"
            data-mobile-study-seekbar="true"
            className="h-1.5 w-full cursor-pointer appearance-none rounded-full"
            style={{
              accentColor: "var(--accent-color)",
              background: isLight
                ? `linear-gradient(90deg, var(--accent-color) ${progressPct}%, rgba(28,27,24,0.18) ${progressPct}%)`
                : `linear-gradient(90deg, var(--accent-color) ${progressPct}%, rgba(255,255,255,0.22) ${progressPct}%)`,
            }}
          />
        </div>
        <span
          className={`w-[36px] shrink-0 text-right text-[11px] font-semibold tabular-nums ${textSecondary}`}
        >
          {formatTime(totalDuration)}
        </span>
      </div>

      {/* Compact Centered Transport Controls */}
      <div className="flex items-center justify-center gap-5">
        <button
          type="button"
          onClick={onPrev}
          aria-label="Previous track"
          className={`flex h-10 w-10 items-center justify-center active:scale-90 ${textPrimary}`}
        >
          <SkipBack className="h-5 w-5 fill-current" />
        </button>
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={isPlaying ? "Pause" : "Play"}
          className={`flex h-11 w-11 items-center justify-center rounded-full shadow-md transition-transform active:scale-90 ${primaryBtn}`}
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
          className={`flex h-10 w-10 items-center justify-center active:scale-90 ${textPrimary}`}
        >
          <SkipForward className="h-5 w-5 fill-current" />
        </button>
      </div>
    </div>
  );

  return (
    <div
      data-mobile-now-playing="true"
      data-mobile-view-mode={viewMode}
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
        paddingBottom: "max(10px, env(safe-area-inset-bottom))",
      }}
    >
      {/* Top Swipe-Down Handle + Context Header + 2 Independent Toggles (Lyrics & Chords) */}
      <div
        onTouchStart={handleHeaderTouchStart}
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
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full active:scale-95 ${iconBtnBg}`}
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
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full active:scale-95 ${iconBtnBg}`}
          >
            <ListMusic className="h-5 w-5" />
          </button>
        </div>

        {/* Two Independent On/Off Toggle Buttons: Lyrics & Chords (No Track/Both Tabs!) */}
        <div
          data-mobile-sheet-toggles="true"
          className="mt-2.5 flex items-center justify-center gap-2.5"
        >
          <button
            type="button"
            data-mobile-toggle="lyrics"
            aria-pressed={showLyrics}
            onClick={() => setShowLyrics((v) => !v)}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-4 text-xs font-extrabold transition-all duration-200 active:scale-95 ${
              showLyrics
                ? `border-transparent shadow-md ${primaryBtn}`
                : `${surfacePill} ${textPrimary}`
            }`}
          >
            <Mic2 className="h-3.5 w-3.5" />
            <span>Lyrics</span>
          </button>

          <button
            type="button"
            data-mobile-toggle="chords"
            aria-pressed={showChords}
            onClick={() => setShowChords((v) => !v)}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-4 text-xs font-extrabold transition-all duration-200 active:scale-95 ${
              showChords
                ? `border-transparent shadow-md ${primaryBtn}`
                : `${surfacePill} ${textPrimary}`
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>Chords</span>
          </button>
        </div>
      </div>

      {/* Always-Visible Compact Track Identity Bar across Lyrics, Chords, & Combined views */}
      {viewMode !== "now-playing" && (
        <div
          data-mobile-track-strip="true"
          className={`flex shrink-0 items-center justify-between gap-2.5 border-b px-4 py-2 ${dividerBorder}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <MobileCoverArt
              src={coverUrl}
              alt={track.title}
              className="h-9 w-9 rounded-lg"
              iconClassName="h-4.5 w-4.5"
              surfaceClassName={isLight ? "bg-[#E2DDD4]" : "bg-white/10"}
              iconColorClassName={textMuted}
            />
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
            {(viewMode === "lyrics" || viewMode === "both") && (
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

      {/* MODE 1: SCROLLABLE SPOTIFY-STYLE NOW PLAYING (Both Toggles OFF) */}
      {viewMode === "now-playing" ? (
        <div
          key="panel-now-playing"
          ref={nowPlayingScrollRef}
          data-mobile-now-playing-scroll="true"
          onTouchStart={handleScrollContentTouchStart}
          onTouchMove={handleDismissTouchMove}
          onTouchEnd={handleDismissTouchEnd}
          className="sf-mobile-tab-enter no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 pb-10"
        >
          {/* Above-the-Fold Primary Player Section (sized so first preview card peeks below) */}
          <div className="flex flex-col justify-between pb-5 pt-1">
            {/* Large Crisp Square Album Art */}
            <div className="flex items-center justify-center py-2.5">
              <div
                className={`aspect-square max-h-[34dvh] w-full max-w-[272px] overflow-hidden rounded-2xl border shadow-2xl transition-transform duration-300 ${
                  visible ? "scale-100" : "scale-[0.94]"
                } ${
                  isLight
                    ? "border-[#1C1B18]/10 bg-[#E2DDD4]"
                    : "border-white/10 bg-white/5"
                }`}
              >
                <MobileCoverArt
                  src={coverUrl}
                  alt={track.title}
                  className="h-full w-full rounded-none"
                  iconClassName="h-20 w-20"
                  surfaceClassName={isLight ? "bg-[#E2DDD4]" : "bg-[#1F1F1F]"}
                  iconColorClassName={textMuted}
                />
              </div>
            </div>

            {/* Track Title, Artist, Like, Seek Bar, Spotify Transport & Compact Transpose Pill */}
            <div className="mt-2 space-y-3">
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
                  className={`flex h-15 w-15 items-center justify-center rounded-full shadow-xl transition-transform active:scale-90 ${primaryBtn}`}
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

              {/* Compact Dedicated Mobile Live Transpose & Equalizer Action Row */}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
                {renderTransposeStepper(false)}
                <button
                  type="button"
                  data-mobile-eq-trigger="true"
                  onClick={onOpenEqualizer}
                  aria-label="Open Equalizer"
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-extrabold transition-colors active:scale-95 ${
                    !isEqFlat(eqState)
                      ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                      : `${surfacePill} ${textPrimary}`
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>
                    {!isEqFlat(eqState) ? getEqPresetLabel(eqState.presetId) : "EQ"}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Scrollable Spotify-Style Preview Cards Below the Fold */}
          <div className="space-y-3.5 pt-1">
            {/* 1. Lyrics Preview Card */}
            {hasAnyLyrics && (
              <div
                role="button"
                tabIndex={0}
                data-mobile-preview-card="lyrics"
                onClick={() => setShowLyrics(true)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setShowLyrics(true);
                  }
                }}
                style={coverCardStyle}
                className={`cursor-pointer rounded-2xl border p-4 shadow-lg transition-transform active:scale-[0.99] ${dividerBorder}`}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Mic2 className="h-4 w-4 text-[var(--accent-text)]" />
                    <span className={`text-xs font-extrabold uppercase tracking-[0.08em] ${textPrimary}`}>
                      Lyrics Preview
                    </span>
                  </div>
                  <span
                    aria-label="Expand full lyrics"
                    className={`flex h-8 w-8 items-center justify-center rounded-full ${iconBtnBg}`}
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </span>
                </div>

                <div className="space-y-2.5">
                  {previewLyricSlice.map((ln) => (
                    <div key={ln.key}>
                      <p
                        className={`text-base font-extrabold leading-snug transition-colors ${
                          ln.isActive ? textPrimary : textMuted
                        }`}
                      >
                        {ln.text}
                      </p>
                      {showRomanization && ln.romanized && (
                        <p
                          className={`mt-0.5 text-[11px] leading-snug ${
                            ln.isActive ? textSecondary : textMuted
                          }`}
                        >
                          {ln.romanized}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 2. Chords Preview Card (with Live Key/BPM, Mini Beat Strip & 1-tap `+ Lyrics` pill) */}
            {hasAnyChords && (
              <div
                role="button"
                tabIndex={0}
                data-mobile-preview-card="chords"
                onClick={() => setShowChords(true)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setShowChords(true);
                  }
                }}
                style={coverCardStyle}
                className={`cursor-pointer rounded-2xl border p-4 shadow-lg transition-transform active:scale-[0.99] ${dividerBorder}`}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <LayoutGrid className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                    <span className={`text-xs font-extrabold uppercase tracking-[0.08em] ${textPrimary}`}>
                      Chords Preview
                    </span>
                    {displayedKey && (
                      <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-extrabold text-[var(--accent-text)]">
                        {displayedKey}
                      </span>
                    )}
                    {activeAnalysis?.bpm && (
                      <span className={`text-[11px] font-semibold tabular-nums ${textSecondary}`}>
                        {Math.round(activeAnalysis.bpm)} BPM
                        {activeAnalysis.time_signature
                          ? ` · ${activeAnalysis.time_signature}`
                          : ""}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {hasAnyLyrics && (
                      <button
                        type="button"
                        data-mobile-preview-combo="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowChords(true);
                          setShowLyrics(true);
                        }}
                        className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1 text-[10px] font-extrabold text-[var(--accent-text)] active:scale-95"
                      >
                        + Lyrics
                      </button>
                    )}
                    <span
                      aria-label="Expand full chords"
                      className={`flex h-8 w-8 items-center justify-center rounded-full ${iconBtnBg}`}
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </div>

                {/* Live Mini Horizontal Beat-Strip of Active & Upcoming Bars */}
                <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5">
                  {previewChordBars.map((measure) => (
                    <div
                      key={measure.bar}
                      className={`flex shrink-0 items-center gap-1 rounded-xl border px-2 py-1.5 ${
                        isLight
                          ? "border-[#1C1B18]/10 bg-[#F5F3EE]/70"
                          : "border-white/10 bg-black/30"
                      }`}
                    >
                      <span className={`mr-0.5 text-[10px] font-bold tabular-nums ${textMuted}`}>
                        {measure.bar}
                      </span>
                      {measure.beats.map((cell) => {
                        const isBeatActive = cell.index === previewActiveBeatIdx;
                        const label = cell.isRest
                          ? "—"
                          : transposeChord(
                              cell.rawChord,
                              transposeSemitones,
                              enharmonicPref
                            );
                        return (
                          <span
                            key={cell.index}
                            className={`min-w-[32px] whitespace-nowrap rounded-lg px-1.5 py-1 text-center text-xs font-extrabold ${
                              isBeatActive
                                ? "bg-[var(--accent-color)] text-[var(--accent-foreground)]"
                                : cell.isChange
                                  ? isLight
                                    ? "bg-[#EFECE6] text-[#1C1B18]"
                                    : "bg-white/10 text-white"
                                  : textMuted
                            }`}
                          >
                            {cell.isChange || isBeatActive || cell.isRest
                              ? label
                              : "·"}
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 3. Up Next Card */}
            <div
              data-mobile-preview-card="up-next"
              className={`rounded-2xl border p-4 ${neutralCardClass}`}
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ListMusic className={`h-4 w-4 ${textSecondary}`} />
                  <span className={`text-xs font-extrabold uppercase tracking-[0.08em] ${textPrimary}`}>
                    Up Next
                  </span>
                </div>
                <button
                  type="button"
                  data-mobile-open-queue-card="true"
                  onClick={() => onSetQueueOpen(true)}
                  className={`rounded-full border px-3 py-1 text-[11px] font-bold active:scale-95 ${surfacePill} ${textPrimary}`}
                >
                  Open Queue
                </button>
              </div>

              {upNextPreview.length === 0 ? (
                <p className={`py-1 text-xs ${textSecondary}`}>
                  End of queue — add or pick another track from your Library.
                </p>
              ) : (
                <div className="space-y-2">
                  {upNextPreview.map(({ item, idx }) => (
                    <button
                      key={`${item.id}-${idx}`}
                      type="button"
                      onClick={() => onSelectQueueIndex(idx)}
                      className="flex w-full items-center gap-3 rounded-xl px-1.5 py-1 text-left transition-colors active:bg-white/10"
                    >
                      <MobileCoverArt
                        src={coverUrls[item.id]}
                        alt={item.title}
                        className="h-10 w-10 rounded-lg"
                        iconClassName="h-4.5 w-4.5"
                      />
                      <div className="min-w-0 flex-1">
                        <p className={`truncate text-xs font-bold ${textPrimary}`}>
                          {item.title}
                        </p>
                        <p className={`truncate text-[11px] ${textSecondary}`}>
                          {item.artist}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 4. Track Details Card */}
            <div
              data-mobile-preview-card="details"
              className={`rounded-2xl border p-4 ${neutralCardClass}`}
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className={`text-xs font-extrabold uppercase tracking-[0.08em] ${textPrimary}`}>
                  Track Details
                </span>
                {track.is_downloaded && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[10px] font-extrabold text-[var(--accent-text)]">
                    <CheckCircle2 className="h-3 w-3" />
                    <span>Offline Ready</span>
                  </span>
                )}
              </div>

              <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                <div className="min-w-0">
                  <dt className={`text-[10px] font-bold uppercase tracking-wider ${textMuted}`}>
                    Album
                  </dt>
                  <dd className={`mt-0.5 truncate font-semibold ${textPrimary}`}>
                    {track.album || "Single"}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className={`text-[10px] font-bold uppercase tracking-wider ${textMuted}`}>
                    Artist
                  </dt>
                  <dd className={`mt-0.5 truncate font-semibold ${textPrimary}`}>
                    {track.artist}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className={`text-[10px] font-bold uppercase tracking-wider ${textMuted}`}>
                    Genre
                  </dt>
                  <dd className={`mt-0.5 truncate font-semibold ${textPrimary}`}>
                    {track.genre || "Uncategorized"}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className={`text-[10px] font-bold uppercase tracking-wider ${textMuted}`}>
                    Duration
                  </dt>
                  <dd className={`mt-0.5 font-semibold tabular-nums ${textPrimary}`}>
                    {formatTime(totalDuration)}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      ) : viewMode === "lyrics" ? (
        /* MODE 2: LYRICS ONLY (Read-Only Per-Syllable Karaoke + Upper ~22% Auto-Scroll) */
        <div
          key="panel-lyrics"
          className="sf-mobile-tab-enter relative flex min-h-0 flex-1 flex-col"
        >
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={lyricsScrollRef}
              onScroll={handleManualScroll}
              data-mobile-lyrics-scroll="true"
              className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-5 pb-[55vh] pt-5"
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
                          data-mobile-lyric-active={isInstActive ? "true" : undefined}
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
                        data-mobile-lyric-active={isActive ? "true" : undefined}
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
      ) : viewMode === "chords" ? (
        /* MODE 3: CHORDS ONLY (1 Full-Width Bar Per Row + Dynamic Beat Columns + Upper ~22% Scroll) */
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
        /* MODE 4: COMBINED CHORDS + LYRICS (Both Toggles ON + Upper ~22% Auto-Scroll) */
        <div
          key="panel-both"
          className="sf-mobile-tab-enter flex min-h-0 flex-1 flex-col"
        >
          {renderChordUtilityStrip(true)}

          {showTopStrip && hasAnyChords && activeAnalysis && (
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
              ref={bothScrollRef}
              onScroll={handleManualScroll}
              data-mobile-both-scroll="true"
              className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-[55vh] pt-4"
            >
              {!hasAnyChords && !hasAnyLyrics ? (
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
                          data-mobile-lyric-active={isInstActive ? "true" : undefined}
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
                        data-mobile-lyric-active={isLineActive ? "true" : undefined}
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

      {/* Slide-Up Mobile Queue Sheet (Touch-Isolated Drag-to-Reorder & Remove) */}
      <MobileQueueSheet
        open={queueOpen}
        queue={queue}
        currentIndex={queueIndex}
        coverUrls={coverUrls}
        contextLabel={contextLabel}
        onClose={() => onSetQueueOpen(false)}
        onSelectTrack={onSelectQueueIndex}
        onReorderUpcoming={onReorderUpcoming}
        onRemoveUpcoming={onRemoveUpcoming}
      />
    </div>
  );
}
