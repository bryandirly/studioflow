"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownCircle,
  Globe,
  Loader2,
  Mic2,
  Minus,
  Music,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import { api, getCoverUrl } from "@/lib/api";
import type { Job } from "@/types/studioflow";
import {
  formatLyricsOffset,
  getSeekTimeForLyricLine,
} from "@/lib/lyrics";
import {
  ActiveTimelineState,
  buildCombinedSongTimeline,
  findExclusiveActiveTimelineItem,
} from "@/lib/chordLyricAlign";
import { formatTime } from "@/lib/format";
import { LyricsSearchModal } from "@/components/LyricsSearchModal";
import { AutoDetectLyricsModal } from "@/components/AutoDetectLyricsModal";
import { SyllableLineText } from "@/components/SyllableLineText";
import { Tooltip } from "@/components/Tooltip";
import { MetaChip, ToolbarButton } from "@/components/ui/controls";

interface LyricsViewProps {
  variant?: "panel" | "fullscreen";
  activeJob?: Job | null;
  onJobQueued?: () => void;
  onClose?: () => void;
}

const OFFSET_STEP_MS = 500;

export function LyricsView({
  variant = "panel",
  activeJob,
  onJobQueued,
  onClose,
}: LyricsViewProps) {
  const {
    currentTrack,
    isPlaying,
    currentTime,
    duration,
    currentLyrics,
    lyricsLoading,
    showRomanization,
    artworkPalette,
    toggleRomanization,
    getPreciseAudioTime,
    seekTo,
    saveOnlineLyrics,
    updateLyricsOffset,
    clearCurrentLyrics,
    refreshCurrentLyrics,
  } = usePlayer();
  const { resolvedTheme } = useTheme();
  const { showToast } = useToast();

  const [searchOpen, setSearchOpen] = useState(false);
  const [autoDetectOpen, setAutoDetectOpen] = useState(false);
  const [cancelingJob, setCancelingJob] = useState(false);
  const [manualScrollPaused, setManualScrollPaused] = useState(false);

  const itemRefs = useRef<Map<string, HTMLElement | null>>(new Map());
  const resumeTimerRef = useRef<number | null>(null);
  const programmaticScrollRef = useRef<boolean>(false);

  const offsetMs = currentLyrics?.lyrics_offset_ms ?? 0;
  const totalDuration = duration || currentTrack?.duration_sec || 0;

  const syncedTimeline = useMemo(() => {
    if (!currentLyrics || !currentLyrics.has_synced) return [];
    return buildCombinedSongTimeline(
      currentLyrics.lines,
      true,
      offsetMs,
      [],
      [],
      totalDuration
    );
  }, [currentLyrics, offsetMs, totalDuration]);

  const hasAnySyllables = useMemo(
    () =>
      syncedTimeline.some(
        (item) => item.type === "lyric" && item.hasSyllables
      ),
    [syncedTimeline]
  );

  // 60fps exclusive active cue (either 1 Lyric line OR 1 Intro / Instrumental / Outro section)
  // plus smooth 60fps syllable time when Studio Syllable timestamps are present.
  const [activeState, setActiveState] = useState<ActiveTimelineState>(() =>
    findExclusiveActiveTimelineItem(syncedTimeline, currentTime)
  );
  const [liveTimeSec, setLiveTimeSec] = useState<number>(currentTime);

  useEffect(() => {
    if (!currentLyrics?.has_synced || syncedTimeline.length === 0) {
      setActiveState({ activeItemKey: null, activeItemIndex: -1 });
      setLiveTimeSec(currentTime);
      return;
    }
    if (!isPlaying) {
      const next = findExclusiveActiveTimelineItem(syncedTimeline, currentTime);
      setActiveState((prev) =>
        prev.activeItemKey === next.activeItemKey &&
        prev.activeItemIndex === next.activeItemIndex
          ? prev
          : next
      );
      setLiveTimeSec(currentTime);
      return;
    }

    let rafId = 0;
    let lastSylUpdate = 0;
    const tick = (frameTs: number) => {
      const now = getPreciseAudioTime();
      const next = findExclusiveActiveTimelineItem(syncedTimeline, now);
      setActiveState((prev) =>
        prev.activeItemKey === next.activeItemKey &&
        prev.activeItemIndex === next.activeItemIndex
          ? prev
          : next
      );
      if (hasAnySyllables && next.activeItemKey?.startsWith("lyric-")) {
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
    currentLyrics?.has_synced,
    syncedTimeline,
    hasAnySyllables,
    currentTime,
    isPlaying,
    getPreciseAudioTime,
  ]);

  const activeItemKey = activeState.activeItemKey;
  const activeItemIndex = activeState.activeItemIndex;

  useEffect(() => {
    if (!activeItemKey || manualScrollPaused) return;
    const node = itemRefs.current.get(activeItemKey);
    if (!node) return;
    programmaticScrollRef.current = true;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    const resetId = window.setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 450);
    return () => window.clearTimeout(resetId);
  }, [activeItemKey, manualScrollPaused]);

  useEffect(() => {
    setManualScrollPaused(false);
    itemRefs.current.clear();
  }, [currentTrack?.id]);

  const handleUserScroll = () => {
    if (programmaticScrollRef.current || !currentLyrics?.has_synced) return;
    setManualScrollPaused(true);
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
    }
    resumeTimerRef.current = window.setTimeout(() => {
      setManualScrollPaused(false);
    }, 7000);
  };

  const cover = currentTrack ? getCoverUrl(currentTrack) : null;
  const isFullscreen = variant === "fullscreen";
  const isLight = !isFullscreen && resolvedTheme === "light";
  const hasLines = Boolean(currentLyrics && currentLyrics.lines.length > 0);
  const hasAnyRomanized = Boolean(
    currentLyrics?.lines.some((ln) => Boolean(ln.romanized))
  );
  const isTranscribing = Boolean(activeJob);
  const fsAccent = artworkPalette.accentDark;

  return (
    <div
      className={`adaptive-surface relative flex h-full min-h-0 flex-col overflow-hidden ${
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
      {/* Top Action Header */}
      <div
        className={`flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b px-5 py-3.5 backdrop-blur-md sm:px-7 ${
          isFullscreen
            ? "border-white/10 bg-[#121212]/45"
            : "border-[var(--border-panel)] bg-[var(--bg-glass)]"
        }`}
      >
        <div className="flex min-w-0 items-center gap-3">
          {variant === "panel" && currentTrack && (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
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
            <div className="flex items-center gap-2">
              <Mic2
                className="h-4 w-4 shrink-0"
                style={{
                  color: isFullscreen ? fsAccent.text : "var(--accent-text)",
                }}
              />
              <h2
                className={`truncate text-base font-bold tracking-[-0.02em] ${
                  isFullscreen ? "text-[#FFFFFF]" : "text-[var(--text-primary)]"
                }`}
              >
                {currentTrack ? currentTrack.title : "Lyrics"}
              </h2>
              {currentLyrics && (
                <MetaChip isLight={isLight} className="hidden sm:inline-flex">
                  {currentLyrics.has_synced ? "Synced" : "Plain"}
                </MetaChip>
              )}
              {currentLyrics?.detected_language && (
                <MetaChip isLight={isLight} className="hidden sm:inline-flex">
                  AI · {currentLyrics.detected_language.toUpperCase()}
                </MetaChip>
              )}
            </div>
            {currentTrack && (
              <p
                className={`truncate text-xs ${
                  isFullscreen
                    ? "text-[#B3B3B3]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                {currentTrack.artist}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Romanization pronunciation toggle (Aa) */}
          {currentTrack && hasLines && (
            <Tooltip
              content={
                showRomanization
                  ? "Hide Latin romanization subtitles"
                  : "Show Latin romanization subtitles for non-Latin lyrics"
              }
            >
              <button
                type="button"
                aria-pressed={showRomanization}
                onClick={toggleRomanization}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold transition-colors ${
                  showRomanization
                    ? isFullscreen
                      ? "border-white/25 bg-white/15 text-white"
                      : "adaptive-accent-soft"
                    : isLight
                      ? "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      : "border-white/[0.10] bg-white/[0.06] text-white/70 hover:bg-white/[0.12] hover:text-white"
                }`}
              >
                <span className="text-[11px] font-bold tracking-tight">Aa</span>
                <span className="hidden sm:inline">
                  {hasAnyRomanized ? "Romanization" : "Aa"}
                </span>
              </button>
            </Tooltip>
          )}

          {/* Live Sync Offset Controls when synced lyrics exist */}
          {currentTrack && hasLines && currentLyrics?.has_synced && (
            <div
              className={`inline-flex items-center rounded-full border p-0.5 ${
                isLight
                  ? "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                  : "border-white/[0.08] bg-white/[0.06] text-white"
              }`}
            >
              <Tooltip content="Delay lyrics by 0.5s (-0.5s)">
                <button
                  type="button"
                  onClick={() => void updateLyricsOffset(offsetMs - OFFSET_STEP_MS)}
                  aria-label="Shift lyrics -0.5 seconds"
                  className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors ${
                    isLight ? "hover:bg-[var(--bg-hover)]" : "hover:bg-white/[0.10]"
                  }`}
                >
                  <Minus className="h-3 w-3" />
                </button>
              </Tooltip>
              <Tooltip content="Sync offset (click to reset to 0.0s)">
                <button
                  type="button"
                  onClick={() => {
                    if (offsetMs !== 0) void updateLyricsOffset(0);
                  }}
                  className="px-2 text-xs font-medium tabular-nums"
                >
                  {formatLyricsOffset(offsetMs)}
                </button>
              </Tooltip>
              <Tooltip content="Advance lyrics by 0.5s (+0.5s)">
                <button
                  type="button"
                  onClick={() => void updateLyricsOffset(offsetMs + OFFSET_STEP_MS)}
                  aria-label="Shift lyrics +0.5 seconds"
                  className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors ${
                    isLight ? "hover:bg-[var(--bg-hover)]" : "hover:bg-white/[0.10]"
                  }`}
                >
                  <Plus className="h-3 w-3" />
                </button>
              </Tooltip>
            </div>
          )}

          {currentTrack && (
            <>
              <Tooltip
                content={
                  hasLines
                    ? "Search LRCLIB to switch lyrics"
                    : "Search synced lyrics online via LRCLIB"
                }
              >
                <ToolbarButton
                  isLight={isLight}
                  onClick={() => setSearchOpen(true)}
                >
                  <Search className="h-3.5 w-3.5" />
                  <span>{hasLines ? "Change Lyrics" : "Search Online"}</span>
                </ToolbarButton>
              </Tooltip>

              {hasLines && (
                <Tooltip content="Edit saved lyrics and re-sync timestamps with AI or save text changes instantly">
                  <ToolbarButton
                    isLight={isLight}
                    disabled={isTranscribing}
                    onClick={() => setAutoDetectOpen(true)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Edit / Fix Lyrics</span>
                  </ToolbarButton>
                </Tooltip>
              )}

              <Tooltip content="Auto-detect multilingual lyrics locally via faster-whisper (pre-fills existing lyrics for quick fixes)">
                <ToolbarButton
                  isLight={isLight}
                  variant="primary"
                  disabled={isTranscribing}
                  onClick={() => setAutoDetectOpen(true)}
                >
                  {isTranscribing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">
                    {isTranscribing
                      ? `Transcribing ${activeJob?.progress ?? 0}%`
                      : "Auto-Detect (AI)"}
                  </span>
                </ToolbarButton>
              </Tooltip>

              {hasLines && (
                <Tooltip content="Remove saved lyrics">
                  <ToolbarButton
                    isLight={isLight}
                    variant="danger"
                    size="icon"
                    onClick={() => void clearCurrentLyrics()}
                    aria-label="Remove saved lyrics"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </ToolbarButton>
                </Tooltip>
              )}
            </>
          )}

          {variant === "panel" && onClose && (
            <Tooltip content="Hide lyrics">
              <ToolbarButton
                isLight={isLight}
                size="icon"
                onClick={onClose}
                aria-label="Hide lyrics"
              >
                <X className="h-4 w-4" />
              </ToolbarButton>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Inline AI Transcription Progress Bar */}
      {isTranscribing && (
        <div className="shrink-0 border-b border-[var(--border-panel)] bg-[var(--bg-glass-strong)] px-5 py-2.5 sm:px-7">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-text)]" />
              <span className="truncate">
                {activeJob?.message ||
                  "Transcribing multilingual lyrics via faster-whisper..."}
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="tabular-nums text-[var(--text-secondary)]">
                {activeJob?.progress ?? 15}%
              </span>
              {activeJob && (
                <button
                  type="button"
                  disabled={cancelingJob}
                  onClick={async () => {
                    setCancelingJob(true);
                    try {
                      await api.cancelJob(activeJob.id);
                      onJobQueued?.();
                    } catch (err) {
                      showToast(
                        err instanceof Error ? err.message : "Failed to cancel lyrics sync.",
                        "error"
                      );
                    } finally {
                      setCancelingJob(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-500 disabled:opacity-50"
                >
                  <X className="h-3 w-3" />
                  <span>{cancelingJob ? "Canceling..." : "Cancel"}</span>
                </button>
              )}
            </div>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
            <div
              className="h-full rounded-full bg-[var(--accent-color)] transition-all duration-300"
              style={{ width: `${Math.max(8, activeJob?.progress ?? 15)}%` }}
            />
          </div>
        </div>
      )}

      {/* Lyrics Body */}
      {!currentTrack ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-7 backdrop-blur-md">
            <Mic2 className="mx-auto mb-3 h-10 w-10 text-[var(--accent-text)]" />
            <p className="text-lg font-bold tracking-[-0.02em] text-[var(--text-primary)]">
              Play a track to view lyrics
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              Once a song is playing, search LRCLIB for synced lyrics or let downloads auto-match lyrics for offline playback.
            </p>
          </div>
        </div>
      ) : lyricsLoading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-8 text-center">
          <Loader2
            className="h-7 w-7 animate-spin"
            style={{ color: isFullscreen ? fsAccent.text : "var(--accent-text)" }}
          />
          <p
            className={`text-xs font-medium ${
              isFullscreen ? "text-[#B3B3B3]" : "text-[var(--text-secondary)]"
            }`}
          >
            Loading saved lyrics...
          </p>
        </div>
      ) : !hasLines ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center sm:p-10">
          <div
            className={`w-full max-w-md rounded-2xl border p-7 shadow-xl backdrop-blur-md ${
              isFullscreen
                ? "border-white/10 bg-[#121212]/65"
                : "border-[var(--border-subtle)] bg-[var(--bg-glass)]"
            }`}
          >
            <div className="adaptive-accent mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-[var(--accent-border)]">
              <Mic2 className="h-6 w-6" />
            </div>
            <h3
              className={`text-xl font-bold tracking-[-0.02em] ${
                isFullscreen ? "text-[#FFFFFF]" : "text-[var(--text-primary)]"
              }`}
            >
              No lyrics saved for this track yet
            </h3>
            <p
              className={`mt-2 text-xs leading-relaxed ${
                isFullscreen
                  ? "text-[#B3B3B3]"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              Search LRCLIB online to save time-synced lyrics straight into your local library for offline click-to-seek playback.
            </p>

            <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className={`inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-xs font-bold transition-transform hover:scale-[1.02] ${
                  isFullscreen
                    ? "bg-[#FFFFFF] text-[#000000] hover:bg-[#F0F0F0]"
                    : "bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)] hover:opacity-90"
                }`}
              >
                <Globe className="h-4 w-4" />
                Search Online
              </button>
              <button
                type="button"
                disabled={isTranscribing}
                onClick={() => setAutoDetectOpen(true)}
                className="adaptive-accent inline-flex items-center justify-center gap-2 rounded-full border border-[var(--accent-border)] px-5 py-2.5 text-xs font-semibold disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                Auto-Detect Lyrics (AI)
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="relative min-h-0 flex-1">
          <div
            onScroll={handleUserScroll}
            className="mb-scroll lyrics-mask h-full overflow-y-auto px-6 py-16 sm:px-10 md:px-14"
          >
            <div
              className={`mx-auto space-y-5 ${
                variant === "fullscreen" ? "max-w-2xl" : "max-w-3xl"
              }`}
            >
              {currentLyrics!.has_synced && syncedTimeline.length > 0
                ? syncedTimeline.map((item, itemIdx) => {
                    if (item.type === "instrumental") {
                      const isInstActive = activeItemKey === item.id;
                      const instSpan = Math.max(0.5, item.endTime - item.startTime);
                      const instPct = isInstActive
                        ? Math.max(
                            4,
                            Math.min(100, ((currentTime - item.startTime) / instSpan) * 100)
                          )
                        : 0;
                      return (
                        <button
                          key={item.id}
                          ref={(el) => {
                            itemRefs.current.set(item.id, el);
                          }}
                          type="button"
                          data-instrumental-cue="true"
                          data-instrumental-active={isInstActive ? "true" : "false"}
                          onClick={() => {
                            setManualScrollPaused(false);
                            seekTo(item.startTime);
                          }}
                          className={`group flex w-full flex-col gap-2 rounded-2xl px-3.5 py-2.5 text-left transition-all duration-300 ${
                            isInstActive
                              ? isLight
                                ? "border border-[var(--accent-border)] bg-[var(--bg-glass-strong)] text-[var(--text-primary)] shadow-sm"
                                : "border border-white/15 bg-white/[0.07] text-[#FFFFFF] shadow-sm"
                              : isLight
                                ? "text-[var(--text-primary)]/40 hover:bg-[var(--bg-glass)] hover:text-[var(--text-primary)]/80"
                                : "text-white/42 hover:bg-white/[0.04] hover:text-white/82"
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-4">
                            <span className="inline-flex items-center gap-2 text-base font-bold tracking-wide sm:text-lg">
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
                            <span
                              className={`shrink-0 text-xs tabular-nums transition-opacity ${
                                isInstActive
                                  ? "opacity-80"
                                  : "opacity-0 group-hover:opacity-75"
                              } ${
                                isFullscreen
                                  ? "text-[#B3B3B3]"
                                  : "text-[var(--text-secondary)]"
                              }`}
                            >
                              {formatTime(item.startTime)} – {formatTime(item.endTime)}
                            </span>
                          </div>
                          {isInstActive && (
                            <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                              <div
                                className="h-full rounded-full bg-[var(--accent-color)] transition-all duration-150"
                                style={{ width: `${instPct}%` }}
                              />
                            </div>
                          )}
                        </button>
                      );
                    }

                    const lineKey = `lyric-${item.lineIndex}`;
                    const isActive = activeItemKey === lineKey;
                    const isPast =
                      activeItemIndex >= 0 && itemIdx < activeItemIndex;
                    const rawStart =
                      currentLyrics!.lines[item.lineIndex]?.start_time ??
                      item.startTime;

                    return (
                      <div key={`${lineKey}-${item.startTime}`} className="space-y-1.5">
                        {item.sectionLabel && (
                          <p
                            data-section-divider="true"
                            className={`pt-2 text-[11px] font-bold uppercase tracking-[0.14em] ${
                              isLight ? "text-[#1C1B18]/45" : "text-white/42"
                            }`}
                          >
                            {item.sectionLabel}
                          </p>
                        )}
                        <button
                          ref={(el) => {
                            itemRefs.current.set(lineKey, el);
                          }}
                          type="button"
                          onClick={() => {
                            setManualScrollPaused(false);
                            seekTo(getSeekTimeForLyricLine(rawStart, offsetMs));
                          }}
                          className="group flex w-full items-baseline gap-4 text-left"
                        >
                          <div className="min-w-0 flex-1">
                            <span
                              className={`block text-2xl font-bold leading-[1.35] tracking-[-0.02em] transition-colors duration-200 sm:text-3xl xl:text-[2.15rem] ${
                                isActive
                                  ? isLight
                                    ? "text-[var(--text-primary)]"
                                    : "text-[#FFFFFF]"
                                  : isLight
                                    ? isPast
                                      ? "text-[#1C1B18]/38 group-hover:text-[#1C1B18]/80"
                                      : "text-[#1C1B18]/45 group-hover:text-[#1C1B18]/85"
                                    : isPast
                                      ? "text-white/40 group-hover:text-white/85"
                                      : "text-white/48 group-hover:text-white/90"
                              }`}
                            >
                              {item.hasSyllables ? (
                                <SyllableLineText
                                  rawText={item.rawText}
                                  syllables={item.syllables}
                                  isActive={isActive}
                                  liveTimeSec={isPlaying ? liveTimeSec : currentTime}
                                  isLight={isLight}
                                />
                              ) : (
                                item.rawText
                              )}
                            </span>
                            {showRomanization && item.romanized && (
                              <span
                                data-romanized-line="true"
                                data-romanized-active={isActive ? "true" : "false"}
                                className={`mt-1 block text-xs leading-snug tracking-normal transition-colors duration-200 sm:text-sm ${
                                  isActive
                                    ? isLight
                                      ? "font-medium text-[#1C1B18]/85"
                                      : "font-medium text-white/92"
                                    : isLight
                                      ? "font-normal text-[#1C1B18]/35 group-hover:text-[#1C1B18]/65"
                                      : "font-normal text-white/35 group-hover:text-white/65"
                                }`}
                              >
                                {item.romanized}
                              </span>
                            )}
                          </div>
                          <span
                            className={`shrink-0 text-xs tabular-nums opacity-0 transition-opacity group-hover:opacity-75 ${
                              isFullscreen
                                ? "text-[#B3B3B3]"
                                : "text-[var(--text-secondary)]"
                            }`}
                          >
                            {formatTime(getSeekTimeForLyricLine(rawStart, offsetMs))}
                          </span>
                        </button>
                      </div>
                    );
                  })
                : currentLyrics!.lines.map((line, idx) => (
                    <div
                      key={idx}
                      ref={(el) => {
                        itemRefs.current.set(`plain-${idx}`, el);
                      }}
                      className={
                        isFullscreen
                          ? "text-[#FFFFFF]/90"
                          : "text-[var(--text-primary)]/90"
                      }
                    >
                      <p className="text-2xl font-bold leading-[1.4] tracking-[-0.02em] sm:text-3xl">
                        {line.text}
                      </p>
                      {showRomanization && line.romanized && (
                        <p
                          data-romanized-line="true"
                          className={`mt-1 text-xs font-normal leading-snug sm:text-sm ${
                            isLight ? "text-[#1C1B18]/65" : "text-white/65"
                          }`}
                        >
                          {line.romanized}
                        </p>
                      )}
                    </div>
                  ))}
            </div>
          </div>

          {manualScrollPaused &&
            currentLyrics!.has_synced &&
            activeItemKey && (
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
