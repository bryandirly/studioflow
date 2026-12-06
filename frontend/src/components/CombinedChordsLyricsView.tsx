"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownCircle,
  ArrowRight,
  LayoutGrid,
  Loader2,
  Mic2,
  Minus,
  Music,
  PanelTop,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { ChordMode, Job } from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import { api, getCoverUrl } from "@/lib/api";
import {
  formatKeyJourney,
  getActiveKeySegment,
  transposeChord,
  transposeKey,
} from "@/lib/chordTranspose";
import {
  formatLyricsOffset,
  getSeekTimeForLyricLine,
} from "@/lib/lyrics";
import {
  ActiveTimelineState,
  buildCombinedSongTimeline,
  findExclusiveActiveTimelineItem,
} from "@/lib/chordLyricAlign";
import { ChordifyGrid } from "@/components/ChordifyGrid";
import { LyricsSearchModal } from "@/components/LyricsSearchModal";
import { AutoDetectLyricsModal } from "@/components/AutoDetectLyricsModal";
import { getSyllableProgressPct } from "@/components/SyllableLineText";
import { Tooltip } from "@/components/Tooltip";
import { MetaChip, SegmentedControl, ToolbarButton } from "@/components/ui/controls";

interface CombinedChordsLyricsViewProps {
  variant?: "panel" | "fullscreen";
  activeChordJob?: Job | null;
  activeLyricsJob?: Job | null;
  onJobQueued?: () => void;
  onCloseChords?: () => void;
  onCloseLyrics?: () => void;
}

const OFFSET_STEP_MS = 500;
const TOP_STRIP_STORAGE_KEY = "studioflow-show-top-chord-strip";

interface InlineChordSlot {
  key: string;
  startTime: number;
  endTime: number;
}

function findActiveInlineChordKey(
  slots: InlineChordSlot[],
  chordTimeSec: number
): string | null {
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (chordTimeSec >= s.startTime && chordTimeSec < s.endTime) {
      return s.key;
    }
  }
  return null;
}

export function CombinedChordsLyricsView({
  variant = "panel",
  activeChordJob,
  activeLyricsJob,
  onJobQueued,
  onCloseChords,
  onCloseLyrics,
}: CombinedChordsLyricsViewProps) {
  const {
    currentTrack,
    isPlaying,
    currentTime,
    duration,
    currentAnalysis,
    currentLyrics,
    transposeSemitones,
    enharmonicPref,
    chordOffsetMs,
    showRomanization,
    toggleRomanization,
    getPreciseAudioTime,
    toggleEnharmonicPref,
    stepChordOffset,
    resetChordOffset,
    switchChordMode,
    seekTo,
    saveOnlineLyrics,
    updateLyricsOffset,
    refreshCurrentAnalysis,
    refreshCurrentLyrics,
  } = usePlayer();
  const { resolvedTheme } = useTheme();
  const { showToast } = useToast();

  const [selectedMode, setSelectedMode] = useState<ChordMode>("normal");
  const [triggeringChords, setTriggeringChords] = useState(false);
  const [cancelingChords, setCancelingChords] = useState(false);
  const [cancelingLyrics, setCancelingLyrics] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [autoDetectOpen, setAutoDetectOpen] = useState(false);
  const [manualScrollPaused, setManualScrollPaused] = useState(false);
  const [showTopStrip, setShowTopStrip] = useState<boolean>(true);

  const itemRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const programmaticScrollRef = useRef(false);
  const resumeTimerRef = useRef<number | null>(null);

  // Hydrate Top Chord Strip visibility preference from localStorage
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(TOP_STRIP_STORAGE_KEY);
      if (saved === "false") {
        setShowTopStrip(false);
      } else if (saved === "true") {
        setShowTopStrip(true);
      }
    } catch {
      // Ignore storage failures
    }
  }, []);

  const toggleTopStrip = () => {
    setShowTopStrip((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(TOP_STRIP_STORAGE_KEY, String(next));
      } catch {
        // Non-blocking
      }
      return next;
    });
  };

  const isFullscreen = variant === "fullscreen";
  const isLight = !isFullscreen && resolvedTheme === "light";
  const hasChords = Boolean(
    currentAnalysis &&
      currentAnalysis.analysis_status === "completed" &&
      currentAnalysis.chords.length > 0
  );
  const hasLyrics = Boolean(currentLyrics && currentLyrics.lines.length > 0);
  const offsetMs = currentLyrics?.lyrics_offset_ms ?? 0;

  const hasNormalSaved = Boolean(
    currentAnalysis?.available_modes?.includes("normal") ||
      (currentAnalysis?.analyses?.normal?.analysis_status === "completed" &&
        (currentAnalysis?.analyses?.normal?.chords.length ?? 0) > 0)
  );
  const hasDetailedSaved = Boolean(
    currentAnalysis?.available_modes?.includes("detailed") ||
      (currentAnalysis?.analyses?.detailed?.analysis_status === "completed" &&
        (currentAnalysis?.analyses?.detailed?.chords.length ?? 0) > 0)
  );
  const isSelectedModeSaved =
    selectedMode === "detailed" ? hasDetailedSaved : hasNormalSaved;
  const oppositeMode: ChordMode =
    selectedMode === "detailed" ? "normal" : "detailed";
  const hasOppositeSaved =
    oppositeMode === "detailed" ? hasDetailedSaved : hasNormalSaved;

  useEffect(() => {
    const mode = currentAnalysis?.active_mode ?? currentAnalysis?.chord_mode;
    if (mode === "normal" || mode === "detailed") {
      setSelectedMode(mode);
    }
  }, [currentTrack?.id, currentAnalysis?.active_mode, currentAnalysis?.chord_mode]);

  const handleSelectMode = (nextMode: ChordMode) => {
    setSelectedMode(nextMode);
    switchChordMode(nextMode);
  };

  const keySegments = useMemo(
    () => currentAnalysis?.key_segments ?? [],
    [currentAnalysis?.key_segments]
  );

  const activeKeySeg = useMemo(
    () => getActiveKeySegment(keySegments, currentTime),
    [keySegments, currentTime]
  );

  const activeRawKey = activeKeySeg?.key ?? currentAnalysis?.estimated_key ?? null;
  const displayedKey = activeRawKey
    ? transposeKey(activeRawKey, transposeSemitones, enharmonicPref)
    : null;

  const hasModulations = keySegments.length > 1;
  const keyJourney = useMemo(
    () =>
      hasModulations
        ? formatKeyJourney(keySegments, transposeSemitones, enharmonicPref)
        : "",
    [hasModulations, keySegments, transposeSemitones, enharmonicPref]
  );

  const totalDuration = duration || currentTrack?.duration_sec || 0;

  const timeline = useMemo(() => {
    if (!currentLyrics || !currentLyrics.has_synced) return [];
    return buildCombinedSongTimeline(
      currentLyrics.lines,
      currentLyrics.has_synced,
      offsetMs,
      hasChords ? currentAnalysis?.chords ?? [] : [],
      hasChords ? keySegments : [],
      totalDuration
    );
  }, [
    currentLyrics,
    offsetMs,
    hasChords,
    currentAnalysis?.chords,
    keySegments,
    totalDuration,
  ]);

  const inlineChordSlots = useMemo<InlineChordSlot[]>(() => {
    const slots: InlineChordSlot[] = [];
    for (const item of timeline) {
      if (item.type === "instrumental") {
        item.chords.forEach((ch, cIdx) => {
          slots.push({
            key: `${item.id}-ch-${cIdx}`,
            startTime: ch.startTime,
            endTime: ch.endTime,
          });
        });
      } else {
        item.words.forEach((word, wIdx) => {
          if (word.syllables && word.syllables.length > 0) {
            word.syllables.forEach((syl, sIdx) => {
              syl.chords.forEach((wc, cIdx) => {
                slots.push({
                  key: `lyric-${item.lineIndex}-w-${wIdx}-s-${sIdx}-ch-${cIdx}`,
                  startTime: wc.startTime,
                  endTime: wc.endTime,
                });
              });
            });
          } else {
            word.chords.forEach((wc, cIdx) => {
              slots.push({
                key: `lyric-${item.lineIndex}-w-${wIdx}-ch-${cIdx}`,
                startTime: wc.startTime,
                endTime: wc.endTime,
              });
            });
          }
        });
      }
    }
    return slots;
  }, [timeline]);

  const hasAnySyllables = useMemo(
    () => timeline.some((item) => item.type === "lyric" && item.hasSyllables),
    [timeline]
  );

  // Zero-lag 60fps clock while playing: exclusively tracks 1 active Lyric OR Instrumental + exact inline chord
  // plus smooth syllable progress when Studio Syllable timestamps are present.
  const [activeTimelineState, setActiveTimelineState] =
    useState<ActiveTimelineState>(() =>
      findExclusiveActiveTimelineItem(timeline, currentTime)
    );
  const [activeInlineChordKey, setActiveInlineChordKey] = useState<string | null>(
    () => findActiveInlineChordKey(inlineChordSlots, currentTime + chordOffsetMs / 1000)
  );
  const [liveTimeSec, setLiveTimeSec] = useState<number>(currentTime);

  useEffect(() => {
    const chordOffsetSec = chordOffsetMs / 1000;
    if (!isPlaying) {
      const nextItem = findExclusiveActiveTimelineItem(timeline, currentTime);
      setActiveTimelineState((prev) =>
        prev.activeItemKey === nextItem.activeItemKey &&
        prev.activeItemIndex === nextItem.activeItemIndex
          ? prev
          : nextItem
      );
      const nextChord = findActiveInlineChordKey(
        inlineChordSlots,
        currentTime + chordOffsetSec
      );
      setActiveInlineChordKey((prev) => (prev === nextChord ? prev : nextChord));
      setLiveTimeSec(currentTime);
      return;
    }

    let rafId = 0;
    let lastSylUpdate = 0;
    const tick = (frameTs: number) => {
      const now = getPreciseAudioTime();
      const nextItem = findExclusiveActiveTimelineItem(timeline, now);
      setActiveTimelineState((prev) =>
        prev.activeItemKey === nextItem.activeItemKey &&
        prev.activeItemIndex === nextItem.activeItemIndex
          ? prev
          : nextItem
      );
      const nextChord = findActiveInlineChordKey(
        inlineChordSlots,
        now + chordOffsetSec
      );
      setActiveInlineChordKey((prev) => (prev === nextChord ? prev : nextChord));
      if (hasAnySyllables && nextItem.activeItemKey?.startsWith("lyric-")) {
        if (frameTs - lastSylUpdate >= 16) {
          lastSylUpdate = frameTs;
          setLiveTimeSec(now);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    timeline,
    inlineChordSlots,
    hasAnySyllables,
    currentTime,
    chordOffsetMs,
    isPlaying,
    getPreciseAudioTime,
  ]);

  const activeItemKey = activeTimelineState.activeItemKey;
  const activeItemIndex = activeTimelineState.activeItemIndex;

  useEffect(() => {
    setManualScrollPaused(false);
    itemRefs.current.clear();
  }, [currentTrack?.id]);

  useEffect(() => {
    if (!activeItemKey || manualScrollPaused) return;
    const node = itemRefs.current.get(activeItemKey);
    if (!node) return;
    programmaticScrollRef.current = true;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    const tid = window.setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 450);
    return () => window.clearTimeout(tid);
  }, [activeItemKey, manualScrollPaused]);

  const handleUserScroll = () => {
    if (programmaticScrollRef.current) return;
    setManualScrollPaused(true);
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
    }
    resumeTimerRef.current = window.setTimeout(() => {
      setManualScrollPaused(false);
    }, 6500);
  };

  const handleAnalyzeChords = async () => {
    if (!currentTrack || triggeringChords || activeChordJob) return;
    setTriggeringChords(true);
    try {
      const res = await api.startChordAnalysis(currentTrack.id, {
        mode: selectedMode,
        force: isSelectedModeSaved,
      });
      showToast(res.message, "info");
      onJobQueued?.();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to start chord analysis.",
        "error"
      );
    } finally {
      setTriggeringChords(false);
    }
  };

  const isAnalyzingChords = Boolean(
    activeChordJob ||
      currentAnalysis?.analysis_status === "running" ||
      currentAnalysis?.analysis_status === "queued"
  );
  const isTranscribingLyrics = Boolean(activeLyricsJob);
  const cover = currentTrack ? getCoverUrl(currentTrack) : null;

  return (
    <div
      className={`adaptive-surface relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden ${
        variant === "panel"
          ? "rounded-2xl"
          : "rounded-2xl border border-white/10 bg-[#121212]/55 text-[#FFFFFF] backdrop-blur-md"
      }`}
      style={
        variant === "panel"
          ? {
              background:
                "linear-gradient(180deg, var(--ambient-accent) 0%, var(--ambient-dominant) 40%, var(--bg-panel) 86%)",
            }
          : undefined
      }
    >
      {/* Compact Combined Top Header */}
      <div
        className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 backdrop-blur-md sm:px-6 ${
          isFullscreen
            ? "border-white/10 bg-[#121212]/45"
            : "border-[var(--border-panel)] bg-[var(--bg-glass)]"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {variant === "panel" && currentTrack && (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
              {cover ? (
                <img
                  src={cover}
                  alt={currentTrack.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music className="h-4 w-4 text-[var(--text-subdued)]" />
              )}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              {currentTrack && (
                <h2
                  className={`truncate text-sm font-bold tracking-[-0.01em] ${
                    isFullscreen
                      ? "text-[#FFFFFF]"
                      : "text-[var(--text-primary)]"
                  }`}
                >
                  {currentTrack.title}
                </h2>
              )}
              {hasChords && currentAnalysis?.bpm && (
                <MetaChip isLight={isLight}>
                  {Math.round(currentAnalysis.bpm)} BPM
                </MetaChip>
              )}
              {hasChords && currentAnalysis?.time_signature && (
                <MetaChip isLight={isLight}>
                  {currentAnalysis.time_signature}
                </MetaChip>
              )}
              {hasChords && displayedKey && (
                <Tooltip
                  content={
                    hasModulations
                      ? `Key journey: ${keyJourney}`
                      : transposeSemitones !== 0
                        ? `Transposed ${transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} st (Original: ${activeRawKey})`
                        : "Detected musical key"
                  }
                >
                  <MetaChip
                    isLight={isLight}
                    subtleAccent={transposeSemitones !== 0 || hasModulations}
                  >
                    <span>Key: {displayedKey}</span>
                    {hasModulations && (
                      <span className="inline-flex items-center gap-0.5 opacity-80">
                        <ArrowRight className="h-2.5 w-2.5" />
                        <span>{keySegments.length}</span>
                      </span>
                    )}
                  </MetaChip>
                </Tooltip>
              )}
            </div>
          </div>
        </div>

        {/* Action Cluster */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Normal vs Detailed Dual-Mode Switcher (instant 0ms when saved) */}
          <SegmentedControl<ChordMode>
            ariaLabel="Chord detection mode"
            value={selectedMode}
            onChange={handleSelectMode}
            isLight={isLight}
            options={[
              {
                value: "normal",
                label: "Normal",
                dot: hasNormalSaved,
                tooltip: hasNormalSaved
                  ? "Normal (Saved) — Click to switch instantly"
                  : "Normal (Not analyzed yet) — Fast BTC 170-class detection",
              },
              {
                value: "detailed",
                label: "Detailed",
                dot: hasDetailedSaved,
                tooltip: hasDetailedSaved
                  ? "Detailed (Saved) — Click to switch instantly"
                  : "Detailed (Not analyzed yet) — Hybrid stem + bass & extended chords",
              },
            ]}
          />

          {/* Analyze / Re-analyze Chords */}
          {currentTrack && (
            <Tooltip content="Analyze or re-analyze chords with selected mode">
              <ToolbarButton
                isLight={isLight}
                variant={isSelectedModeSaved ? "default" : "primary"}
                disabled={triggeringChords || isAnalyzingChords}
                onClick={() => void handleAnalyzeChords()}
              >
                {isAnalyzingChords || triggeringChords ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isSelectedModeSaved ? (
                  <RefreshCw className="h-3.5 w-3.5" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>
                  {isSelectedModeSaved
                    ? "Re-analyze"
                    : `Analyze ${selectedMode === "detailed" ? "Detailed" : "Normal"}`}
                </span>
              </ToolbarButton>
            </Tooltip>
          )}

          {/* Show / Hide Top Horizontal Chord Strip Toggle */}
          {hasChords && (
            <Tooltip
              content={
                showTopStrip ? "Hide top chord strip" : "Show top chord strip"
              }
            >
              <ToolbarButton
                isLight={isLight}
                active={showTopStrip}
                onClick={toggleTopStrip}
                aria-pressed={showTopStrip}
                aria-label={
                  showTopStrip ? "Hide top chord strip" : "Show top chord strip"
                }
              >
                <PanelTop className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Top Strip</span>
              </ToolbarButton>
            </Tooltip>
          )}

          {/* Fine Chord Sync Trim (-1000ms to +1000ms in 50ms steps) */}
          {hasChords && (
            <div
              className={`inline-flex items-center gap-0.5 rounded-full border p-0.5 ${
                isLight
                  ? "border-slate-900/[0.08] bg-slate-900/[0.06]"
                  : "border-white/[0.08] bg-white/[0.06]"
              }`}
            >
              <Tooltip content="Fine-tune chord highlight sync (-50ms)">
                <button
                  type="button"
                  disabled={chordOffsetMs <= -1000}
                  onClick={() => stepChordOffset(-50)}
                  aria-label="Shift chords earlier by 50ms"
                  className={`flex h-6 w-6 items-center justify-center rounded-full disabled:opacity-35 ${
                    isLight
                      ? "text-slate-800 hover:bg-slate-900/[0.08]"
                      : "text-white/85 hover:bg-white/[0.10]"
                  }`}
                >
                  <Minus className="h-3 w-3" />
                </button>
              </Tooltip>
              <Tooltip content="Fine-tune chord highlight sync (click to reset to 0ms)">
                <button
                  type="button"
                  onClick={resetChordOffset}
                  aria-label="Reset chord sync trim"
                  className={`min-w-[40px] rounded-full px-1 text-center text-[11px] font-medium tabular-nums transition-colors ${
                    chordOffsetMs !== 0
                      ? isLight
                        ? "bg-[var(--bg-card)] text-[var(--text-primary)] shadow-xs"
                        : "bg-white/[0.16] text-white"
                      : isLight
                        ? "text-slate-700"
                        : "text-white/85"
                  }`}
                >
                  {chordOffsetMs > 0 ? `+${chordOffsetMs}ms` : `${chordOffsetMs}ms`}
                </button>
              </Tooltip>
              <Tooltip content="Fine-tune chord highlight sync (+50ms)">
                <button
                  type="button"
                  disabled={chordOffsetMs >= 1000}
                  onClick={() => stepChordOffset(50)}
                  aria-label="Shift chords later by 50ms"
                  className={`flex h-6 w-6 items-center justify-center rounded-full disabled:opacity-35 ${
                    isLight
                      ? "text-slate-800 hover:bg-slate-900/[0.08]"
                      : "text-white/85 hover:bg-white/[0.10]"
                  }`}
                >
                  <Plus className="h-3 w-3" />
                </button>
              </Tooltip>
            </div>
          )}

          {/* # / b Enharmonic Toggle */}
          <Tooltip
            content={
              enharmonicPref === "sharps"
                ? "Using Sharps (#) — click for Flats (b)"
                : "Using Flats (b) — click for Sharps (#)"
            }
          >
            <ToolbarButton
              isLight={isLight}
              onClick={toggleEnharmonicPref}
              aria-label="Toggle sharps or flats"
            >
              <span
                className={
                  enharmonicPref === "sharps" ? "font-semibold" : "opacity-45"
                }
              >
                ♯
              </span>
              <span className="opacity-35">/</span>
              <span
                className={
                  enharmonicPref === "flats" ? "font-semibold" : "opacity-45"
                }
              >
                ♭
              </span>
            </ToolbarButton>
          </Tooltip>

          {/* Sync Offset Control when synced lyrics exist */}
          {currentLyrics?.has_synced && (
            <div
              className={`inline-flex items-center gap-0.5 rounded-full border p-0.5 ${
                isLight
                  ? "border-slate-900/[0.08] bg-slate-900/[0.06]"
                  : "border-white/[0.08] bg-white/[0.06]"
              }`}
            >
              <Tooltip content="Shift lyrics earlier (-0.5s)">
                <button
                  type="button"
                  onClick={() => void updateLyricsOffset(offsetMs - OFFSET_STEP_MS)}
                  aria-label="Shift lyrics earlier"
                  className={`flex h-6 w-6 items-center justify-center rounded-full ${
                    isLight
                      ? "text-slate-800 hover:bg-slate-900/[0.08]"
                      : "text-white/85 hover:bg-white/[0.10]"
                  }`}
                >
                  <Minus className="h-3 w-3" />
                </button>
              </Tooltip>
              <Tooltip content="Reset lyrics sync offset (0.0s)">
                <button
                  type="button"
                  onClick={() => void updateLyricsOffset(0)}
                  className="px-1.5 text-[11px] font-medium tabular-nums text-[var(--text-primary)]"
                >
                  {formatLyricsOffset(offsetMs)}
                </button>
              </Tooltip>
              <Tooltip content="Shift lyrics later (+0.5s)">
                <button
                  type="button"
                  onClick={() => void updateLyricsOffset(offsetMs + OFFSET_STEP_MS)}
                  aria-label="Shift lyrics later"
                  className={`flex h-6 w-6 items-center justify-center rounded-full ${
                    isLight
                      ? "text-slate-800 hover:bg-slate-900/[0.08]"
                      : "text-white/85 hover:bg-white/[0.10]"
                  }`}
                >
                  <Plus className="h-3 w-3" />
                </button>
              </Tooltip>
            </div>
          )}

          {/* Romanization Toggle (Aa) */}
          {currentTrack && hasLyrics && (
            <Tooltip
              content={
                showRomanization
                  ? "Hide Latin romanization subtitles"
                  : "Show Latin romanization subtitles"
              }
            >
              <button
                type="button"
                aria-pressed={showRomanization}
                onClick={toggleRomanization}
                className={`inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold transition-colors ${
                  showRomanization
                    ? isFullscreen
                      ? "border-white/25 bg-white/15 text-white"
                      : "adaptive-accent-soft"
                    : isLight
                      ? "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      : "border-white/[0.10] bg-white/[0.06] text-white/70 hover:bg-white/[0.12] hover:text-white"
                }`}
              >
                <span className="text-[11px] font-bold">Aa</span>
              </button>
            </Tooltip>
          )}

          {/* Search Online Lyrics */}
          {currentTrack && (
            <Tooltip content="Search Online Lyrics (LRCLIB)">
              <ToolbarButton
                isLight={isLight}
                onClick={() => setSearchOpen(true)}
              >
                <Search className="h-3.5 w-3.5" />
                <span className="hidden md:inline">Lyrics</span>
              </ToolbarButton>
            </Tooltip>
          )}

          {/* Edit / Fix Lyrics Trigger when lyrics exist */}
          {currentTrack && hasLyrics && (
            <Tooltip content="Edit saved lyrics & re-sync timestamps with AI or save text changes instantly">
              <ToolbarButton
                isLight={isLight}
                disabled={isTranscribingLyrics}
                onClick={() => setAutoDetectOpen(true)}
              >
                <Pencil className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">Edit / Fix Lyrics</span>
              </ToolbarButton>
            </Tooltip>
          )}

          {/* Auto-Detect (AI) Lyrics Trigger */}
          {currentTrack && (
            <Tooltip content="Auto-Detect (AI) multilingual lyrics (pre-fills existing lyrics for quick fixes)">
              <ToolbarButton
                isLight={isLight}
                disabled={isTranscribingLyrics}
                onClick={() => setAutoDetectOpen(true)}
              >
                {isTranscribingLyrics ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span className="hidden lg:inline">
                  {isTranscribingLyrics
                    ? `${activeLyricsJob?.progress ?? 0}%`
                    : "Auto-Detect (AI)"}
                </span>
              </ToolbarButton>
            </Tooltip>
          )}

          {variant === "panel" && (onCloseChords || onCloseLyrics) && (
            <Tooltip content="Return to Library">
              <ToolbarButton
                isLight={isLight}
                size="icon"
                onClick={() => {
                  onCloseChords?.();
                  onCloseLyrics?.();
                }}
                aria-label="Close combined view"
              >
                <X className="h-4 w-4" />
              </ToolbarButton>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Inline Job Progress Banners */}
      {(isAnalyzingChords || isTranscribingLyrics) && (
        <div className="shrink-0 space-y-2 border-b border-[var(--border-panel)] bg-[var(--bg-glass-strong)] px-5 py-2.5">
          {isAnalyzingChords && (
            <div>
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-text)]" />
                  <span className="truncate">
                    {activeChordJob?.message || "Analyzing chords & modulations..."}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-2.5">
                  <span className="text-xs font-medium tabular-nums text-[var(--text-secondary)]">
                    {activeChordJob ? `${activeChordJob.progress}%` : "..."}
                  </span>
                  {currentTrack && (
                    <button
                      type="button"
                      disabled={cancelingChords}
                      onClick={async () => {
                        setCancelingChords(true);
                        try {
                          if (activeChordJob) {
                            await api.cancelJob(activeChordJob.id);
                          } else {
                            await api.cancelChordAnalysis(currentTrack.id);
                            showToast(`Chord analysis canceled for "${currentTrack.title}".`, "info");
                          }
                          await Promise.all([
                            refreshCurrentAnalysis(),
                            Promise.resolve(onJobQueued?.()),
                          ]);
                        } catch (err) {
                          showToast(
                            err instanceof Error ? err.message : "Failed to cancel chord analysis.",
                            "error"
                          );
                        } finally {
                          setCancelingChords(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-500 disabled:opacity-50"
                    >
                      <X className="h-3 w-3" />
                      <span>{cancelingChords ? "Canceling..." : "Cancel"}</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                <div
                  className="h-full rounded-full bg-[var(--accent-color)] transition-all duration-300"
                  style={{ width: `${Math.max(8, activeChordJob?.progress ?? 18)}%` }}
                />
              </div>
            </div>
          )}
          {isTranscribingLyrics && (
            <div>
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-text)]" />
                  <span className="truncate">
                    {activeLyricsJob?.message || "Transcribing AI lyrics..."}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-2.5">
                  <span className="text-xs font-medium tabular-nums text-[var(--text-secondary)]">
                    {activeLyricsJob ? `${activeLyricsJob.progress}%` : "..."}
                  </span>
                  {activeLyricsJob && (
                    <button
                      type="button"
                      disabled={cancelingLyrics}
                      onClick={async () => {
                        setCancelingLyrics(true);
                        try {
                          await api.cancelJob(activeLyricsJob.id);
                          onJobQueued?.();
                        } catch (err) {
                          showToast(
                            err instanceof Error ? err.message : "Failed to cancel lyrics sync.",
                            "error"
                          );
                        } finally {
                          setCancelingLyrics(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-500 disabled:opacity-50"
                    >
                      <X className="h-3 w-3" />
                      <span>{cancelingLyrics ? "Canceling..." : "Cancel"}</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                <div
                  className="h-full rounded-full bg-[var(--accent-color)] transition-all duration-300"
                  style={{ width: `${Math.max(8, activeLyricsJob?.progress ?? 15)}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Inline Dual-Mode CTA when switched to an unanalyzed mode while opposite mode exists */}
      {!hasChords && !isAnalyzingChords && hasOppositeSaved && currentTrack && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-panel)] bg-[var(--bg-glass-strong)] px-5 py-2.5 text-xs">
          <span className="text-[var(--text-secondary)]">
            No{" "}
            <strong className="text-[var(--text-primary)]">
              {selectedMode === "detailed" ? "Detailed" : "Normal"}
            </strong>{" "}
            chords saved yet — your{" "}
            <strong className="text-[var(--text-primary)]">
              {oppositeMode === "detailed" ? "Detailed" : "Normal"}
            </strong>{" "}
            analysis stays preserved.
          </span>
          <div className="flex items-center gap-1.5">
            <ToolbarButton
              isLight={isLight}
              variant="primary"
              disabled={triggeringChords}
              onClick={() => void handleAnalyzeChords()}
            >
              <Sparkles className="h-3 w-3" />
              Analyze {selectedMode === "detailed" ? "Detailed" : "Normal"}
            </ToolbarButton>
            <ToolbarButton
              isLight={isLight}
              onClick={() => handleSelectMode(oppositeMode)}
            >
              View Saved {oppositeMode === "detailed" ? "Detailed" : "Normal"}
            </ToolbarButton>
          </div>
        </div>
      )}

      {/* Pinned Compact 1-Row Monochrome Horizontal Chordify Playhead Strip (toggleable) */}
      {hasChords && showTopStrip && (
        <div
          className={`shrink-0 border-b ${
            isLight
              ? "border-[var(--border-panel)] bg-[var(--bg-card)]/95"
              : "border-white/10 bg-[#121212]/95"
          }`}
        >
          <ChordifyGrid
            chords={currentAnalysis?.chords ?? []}
            keySegments={keySegments}
            timeSignature={currentAnalysis?.time_signature}
            currentTime={currentTime}
            transposeSemitones={transposeSemitones}
            enharmonicPref={enharmonicPref}
            layout="horizontal"
            variant={variant}
            compact
            onSeek={seekTo}
          />
        </div>
      )}

      {/* Main Combined Body — Lyrics-First Typography + Borderless Floating Chords Over Dynamic Album-Art Gradient */}
      {!currentTrack ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <Music className="mb-3 h-10 w-10 text-[var(--text-subdued)]" />
          <p className="text-base font-bold text-[var(--text-primary)]">
            Play a song to view Chords & Lyrics together
          </p>
        </div>
      ) : !hasLyrics ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="adaptive-accent mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--accent-border)]">
            <Mic2 className="h-6 w-6" />
          </div>
          <h3
            className={`text-lg font-bold ${
              isFullscreen ? "text-[#FFFFFF]" : "text-[var(--text-primary)]"
            }`}
          >
            Add lyrics to pair with the chord strip above
          </h3>
          <p
            className={`mt-1.5 max-w-md text-xs leading-relaxed ${
              isFullscreen ? "text-[#B3B3B3]" : "text-[var(--text-secondary)]"
            }`}
          >
            Search synced online lyrics via LRCLIB or run offline multilingual
            AI detection to see floating chords directly above every lyric line.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="adaptive-accent inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-4 py-2 text-xs font-bold"
            >
              <Search className="h-3.5 w-3.5" />
              Search Online
            </button>
            <button
              type="button"
              disabled={isTranscribingLyrics}
              onClick={() => setAutoDetectOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-bold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              {isTranscribingLyrics ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              )}
              Auto-Detect (AI)
            </button>
          </div>
        </div>
      ) : !currentLyrics?.has_synced ? (
        /* Plain (unsynced) lyrics fallback cleanly below the pinned Horizontal Chordify strip */
        <div className="mb-scroll lyrics-mask min-h-0 flex-1 overflow-y-auto px-6 py-12 sm:px-10 md:px-14">
          <div
            className={`mx-auto space-y-5 ${
              isFullscreen ? "max-w-2xl" : "max-w-3xl"
            }`}
          >
            <p
              className={`text-xs font-semibold uppercase tracking-wider ${
                isLight ? "text-slate-900/45" : "text-white/45"
              }`}
            >
              Plain lyrics (unsynced) — follow beats on the Chordify strip above
            </p>
            {currentLyrics?.lines.map((ln, idx) => (
              <div
                key={idx}
                className={
                  isLight ? "text-[var(--text-primary)]/90" : "text-[#FFFFFF]/90"
                }
              >
                <p className="text-2xl font-bold leading-[1.42] tracking-[-0.02em] sm:text-3xl">
                  {ln.text}
                </p>
                {showRomanization && ln.romanized && (
                  <p
                    data-romanized-line="true"
                    className={`mt-1 text-xs font-normal leading-snug sm:text-sm ${
                      isLight ? "text-[#1C1B18]/65" : "text-white/65"
                    }`}
                  >
                    {ln.romanized}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Synced Lyrics-First + Borderless Inline Chords Body */
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            onScroll={handleUserScroll}
            className="mb-scroll lyrics-mask min-h-0 flex-1 overflow-y-auto px-6 py-12 sm:px-10 md:px-14"
          >
            <div
              className={`mx-auto space-y-6 pb-20 ${
                isFullscreen ? "max-w-2xl" : "max-w-3xl"
              }`}
            >
              {!hasChords && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-panel)] pb-4 text-xs">
                  <span
                    className={
                      isLight ? "text-slate-900/65" : "text-white/65"
                    }
                  >
                    No chords analyzed yet — analyze chords to display floating
                    chord symbols above these synced lyrics.
                  </span>
                  <button
                    type="button"
                    disabled={triggeringChords || isAnalyzingChords}
                    onClick={() => void handleAnalyzeChords()}
                    className="adaptive-accent inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-3 py-1 font-semibold disabled:opacity-50"
                  >
                    <Sparkles className="h-3 w-3" />
                    Analyze Chords
                  </button>
                </div>
              )}

              {timeline.map((item, itemIdx) => {
                if (item.type === "instrumental") {
                  const isInstActive = activeItemKey === item.id;
                  const instSpan = Math.max(0.5, item.endTime - item.startTime);
                  const instPct = isInstActive
                    ? Math.max(
                        4,
                        Math.min(100, ((currentTime - item.startTime) / instSpan) * 100)
                      )
                    : 0;
                  const modText = item.modulationKey
                    ? transposeKey(
                        item.modulationKey,
                        transposeSemitones,
                        enharmonicPref
                      )
                    : null;

                  return (
                    <div
                      key={item.id}
                      ref={(el) => {
                        itemRefs.current.set(item.id, el);
                      }}
                      data-instrumental-cue="true"
                      data-instrumental-active={isInstActive ? "true" : "false"}
                      onClick={() => {
                        setManualScrollPaused(false);
                        seekTo(item.startTime);
                      }}
                      className={`group cursor-pointer select-none rounded-2xl px-3.5 py-2.5 transition-all duration-300 ${
                        isInstActive
                          ? isLight
                            ? "border border-[var(--accent-border)] bg-[var(--bg-glass-strong)] shadow-sm"
                            : "border border-white/15 bg-white/[0.07] shadow-sm"
                          : "hover:bg-white/[0.03]"
                      }`}
                    >
                      {modText && (
                        <p
                          className={`mb-2 text-xs font-semibold tracking-wide ${
                            isLight ? "text-slate-900/60" : "text-white/60"
                          }`}
                        >
                          ↗ Modulation → {modText}
                        </p>
                      )}
                      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2.5">
                        <span
                          className={`inline-flex items-center gap-1.5 text-lg font-bold tracking-wide transition-colors duration-300 sm:text-xl ${
                            isInstActive
                              ? isLight
                                ? "text-[#0F172A]"
                                : "text-[#FFFFFF]"
                              : isLight
                                ? "text-slate-900/40 group-hover:text-slate-900/80"
                                : "text-white/42 group-hover:text-white/82"
                          }`}
                        >
                          <span
                            className={
                              isInstActive
                                ? "inline-block animate-pulse text-[var(--accent-text)]"
                                : ""
                            }
                          >
                            ♪
                          </span>
                          <span>{item.label}</span>
                        </span>
                        {item.chords.map((ch, cIdx) => {
                          const slotKey = `${item.id}-ch-${cIdx}`;
                          const isSounding = activeInlineChordKey === slotKey;
                          const lbl = transposeChord(
                            ch.rawChord,
                            transposeSemitones,
                            enharmonicPref
                          );
                          return (
                            <button
                              key={`${ch.chordIndex}-${cIdx}`}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setManualScrollPaused(false);
                                seekTo(ch.startTime);
                              }}
                              className={`cursor-pointer border-0 bg-transparent p-0 text-base tracking-tight transition-colors duration-150 sm:text-lg ${
                                isSounding
                                  ? isLight
                                    ? "font-bold text-[#0F172A]"
                                    : "font-bold text-[#FFFFFF]"
                                  : isLight
                                    ? "font-semibold text-slate-900/35 hover:text-slate-900/75"
                                    : "font-semibold text-white/40 hover:text-white/80"
                              }`}
                            >
                              {lbl}
                            </button>
                          );
                        })}
                      </div>
                      {isInstActive && (
                        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                          <div
                            className="h-full rounded-full bg-[var(--accent-color)] transition-all duration-150"
                            style={{ width: `${instPct}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                }

                // LYRIC LINE — Exclusive Active Focus + Borderless Floating Chords Above Words
                const lineKey = `lyric-${item.lineIndex}`;
                const isLineActive = activeItemKey === lineKey;
                const isLinePast =
                  activeItemIndex >= 0 && itemIdx < activeItemIndex;
                const transposedLineMod = item.modulationKey
                  ? transposeKey(
                      item.modulationKey,
                      transposeSemitones,
                      enharmonicPref
                    )
                  : null;
                const lineHasAnyChord = item.words.some(
                  (w) => w.chords.length > 0
                );

                return (
                  <div
                    key={lineKey}
                    ref={(el) => {
                      itemRefs.current.set(lineKey, el);
                    }}
                    onClick={() => {
                      setManualScrollPaused(false);
                      seekTo(
                        getSeekTimeForLyricLine(
                          currentLyrics?.lines[item.lineIndex]?.start_time ??
                            item.startTime,
                          offsetMs
                        )
                      );
                    }}
                    className="group cursor-pointer select-none text-left transition-all duration-300"
                  >
                    {item.sectionLabel && (
                      <p
                        data-section-divider="true"
                        className={`mb-1.5 pt-2 text-[11px] font-bold uppercase tracking-[0.14em] ${
                          isLight ? "text-[#1C1B18]/45" : "text-white/42"
                        }`}
                      >
                        {item.sectionLabel}
                      </p>
                    )}

                    {transposedLineMod && (
                      <p
                        className={`mb-2 text-xs font-semibold tracking-wide ${
                          isLight ? "text-slate-900/60" : "text-white/60"
                        }`}
                      >
                        ↗ Modulation → {transposedLineMod}
                      </p>
                    )}

                    <div
                      className={`flex flex-wrap items-baseline gap-x-2.5 ${
                        lineHasAnyChord ? "gap-y-7 pt-6" : "gap-y-2.5"
                      }`}
                    >
                      {item.words.map((word, wIdx) => {
                        const effectiveClock = isPlaying ? liveTimeSec : currentTime;
                        const litColor = isLight ? "#1C1B18" : "#FFFFFF";
                        const mutedActiveColor = isLight
                          ? "rgba(28, 27, 24, 0.36)"
                          : "rgba(255, 255, 255, 0.42)";

                        if (word.syllables && word.syllables.length > 0) {
                          const sylList = word.syllables;
                          return (
                            <span
                              key={`${lineKey}-w-${wIdx}`}
                              data-syllable-word="true"
                              className="inline-flex items-baseline"
                            >
                              {sylList.map((syl, sIdx) => {
                                const pct = isLineActive
                                  ? getSyllableProgressPct(syl, effectiveClock)
                                  : 0;
                                const isSylLit = isLineActive && pct >= 100;
                                const isSylSweeping = isLineActive && pct > 0 && pct < 100;
                                const sylStyle: React.CSSProperties | undefined = isLineActive
                                  ? isSylSweeping
                                    ? {
                                        backgroundImage: `linear-gradient(90deg, ${litColor} 0%, ${litColor} ${pct.toFixed(1)}%, ${mutedActiveColor} ${Math.min(100, pct + 4).toFixed(1)}%, ${mutedActiveColor} 100%)`,
                                        WebkitBackgroundClip: "text",
                                        backgroundClip: "text",
                                        color: "transparent",
                                        WebkitTextFillColor: "transparent",
                                      }
                                    : {
                                        color: isSylLit ? litColor : mutedActiveColor,
                                      }
                                  : undefined;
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
                                    key={`${lineKey}-w-${wIdx}-s-${sIdx}`}
                                    style={minW ? { minWidth: minW } : undefined}
                                    className="relative inline-block"
                                  >
                                    {syl.chords.length > 0 && (
                                      <span className="absolute -top-5 left-0 flex items-end gap-2 whitespace-nowrap">
                                        {syl.chords.map((wc, cIdx) => {
                                          const slotKey = `lyric-${item.lineIndex}-w-${wIdx}-s-${sIdx}-ch-${cIdx}`;
                                          const isChordSounding =
                                            activeInlineChordKey === slotKey;
                                          const chordLabel = transposeChord(
                                            wc.rawChord,
                                            transposeSemitones,
                                            enharmonicPref
                                          );
                                          return (
                                            <button
                                              key={`${wc.chordIndex}-${cIdx}`}
                                              type="button"
                                              data-syllable-chord={chordLabel}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setManualScrollPaused(false);
                                                seekTo(wc.startTime);
                                              }}
                                              className={`cursor-pointer border-0 bg-transparent p-0 text-sm leading-none tracking-tight transition-colors duration-150 sm:text-base ${
                                                isChordSounding
                                                  ? isLight
                                                    ? "font-bold text-[#0F172A]"
                                                    : "font-bold text-[#FFFFFF]"
                                                  : isLight
                                                    ? "font-semibold text-slate-900/35 hover:text-slate-900/75"
                                                    : "font-semibold text-white/40 hover:text-white/80"
                                              }`}
                                            >
                                              {chordLabel}
                                            </button>
                                          );
                                        })}
                                      </span>
                                    )}
                                    <span
                                      style={sylStyle}
                                      className={`text-2xl font-bold leading-[1.35] tracking-[-0.02em] transition-colors duration-150 sm:text-3xl xl:text-[2.15rem] ${
                                        isLineActive
                                          ? ""
                                          : isLinePast
                                            ? isLight
                                              ? "text-[#1C1B18]/38 group-hover:text-[#1C1B18]/80"
                                              : "text-white/40 group-hover:text-white/85"
                                            : isLight
                                              ? "text-[#1C1B18]/45 group-hover:text-[#1C1B18]/85"
                                              : "text-white/48 group-hover:text-white/90"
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
                            key={`${lineKey}-w-${wIdx}`}
                            className="relative inline-block"
                          >
                            {/* Borderless Floating Chord Text Tucked Directly Above Word */}
                            {word.chords.length > 0 && (
                              <span className="absolute -top-5 left-0 flex items-end gap-2.5 whitespace-nowrap">
                                {word.chords.map((wc, cIdx) => {
                                  const slotKey = `lyric-${item.lineIndex}-w-${wIdx}-ch-${cIdx}`;
                                  const isChordSounding =
                                    activeInlineChordKey === slotKey;
                                  const chordLabel = transposeChord(
                                    wc.rawChord,
                                    transposeSemitones,
                                    enharmonicPref
                                  );
                                  return (
                                    <button
                                      key={`${wc.chordIndex}-${cIdx}`}
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setManualScrollPaused(false);
                                        seekTo(wc.startTime);
                                      }}
                                      className={`cursor-pointer border-0 bg-transparent p-0 text-sm leading-none tracking-tight transition-colors duration-150 sm:text-base ${
                                        isChordSounding
                                          ? isLight
                                            ? "font-bold text-[#0F172A]"
                                            : "font-bold text-[#FFFFFF]"
                                          : isLight
                                            ? "font-semibold text-slate-900/35 hover:text-slate-900/75"
                                            : "font-semibold text-white/40 hover:text-white/80"
                                      }`}
                                    >
                                      {chordLabel}
                                    </button>
                                  );
                                })}
                              </span>
                            )}

                            {/* Lyric Word — Exact Lyrics-Only Bold Figtree Scale */}
                            <span
                              className={`text-2xl font-bold leading-[1.35] tracking-[-0.02em] transition-colors duration-200 sm:text-3xl xl:text-[2.15rem] ${
                                isLineActive
                                  ? isLight
                                    ? "text-[var(--text-primary)]"
                                    : "text-[#FFFFFF]"
                                  : isLinePast
                                    ? isLight
                                      ? "text-[#1C1B18]/38 group-hover:text-[#1C1B18]/80"
                                      : "text-white/40 group-hover:text-white/85"
                                    : isLight
                                      ? "text-[#1C1B18]/45 group-hover:text-[#1C1B18]/85"
                                      : "text-white/48 group-hover:text-white/90"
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
                        data-romanized-line="true"
                        data-romanized-active={isLineActive ? "true" : "false"}
                        className={`mt-1 text-xs leading-snug transition-colors duration-200 sm:text-sm ${
                          isLineActive
                            ? isLight
                              ? "font-medium text-[#1C1B18]/85"
                              : "font-medium text-white/92"
                            : isLight
                              ? "font-normal text-[#1C1B18]/35 group-hover:text-[#1C1B18]/65"
                              : "font-normal text-white/35 group-hover:text-white/65"
                        }`}
                      >
                        {item.romanized}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {manualScrollPaused && activeItemKey && (
            <button
              type="button"
              onClick={() => setManualScrollPaused(false)}
              className="absolute bottom-5 right-6 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-card)]/95 px-4 py-2 text-xs font-semibold text-[var(--text-primary)] shadow-xl backdrop-blur-md transition-transform hover:scale-105 hover:bg-[var(--bg-hover)]"
            >
              <ArrowDownCircle className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              Sync to playback
            </button>
          )}
        </div>
      )}

      {currentTrack && (
        <>
          <LyricsSearchModal
            open={searchOpen}
            track={currentTrack}
            onClose={() => setSearchOpen(false)}
            onSelectCandidate={saveOnlineLyrics}
            onUseAndResyncCandidate={async (cand) => {
              const rawText = (cand.plain_lyrics || cand.synced_lyrics || "")
                .replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, "")
                .trim();
              if (!rawText) {
                await saveOnlineLyrics(cand);
                return;
              }
              const res = await api.startLyricsTranscription(currentTrack.id, {
                reference_lyrics: rawText,
                strict_reference: true,
              });
              showToast(res.message, "info");
              onJobQueued?.();
            }}
          />
          <AutoDetectLyricsModal
            open={autoDetectOpen}
            track={currentTrack}
            existingLyrics={currentLyrics}
            onClose={() => setAutoDetectOpen(false)}
            onJobQueued={onJobQueued}
            onLyricsSaved={refreshCurrentLyrics}
          />
        </>
      )}
    </div>
  );
}
