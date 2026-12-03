"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  AudioWaveform,
  Ban,
  CheckCircle2,
  Clock,
  Download,
  FileMusic,
  GripVertical,
  Heart,
  LayoutGrid,
  Loader2,
  Mic2,
  Music,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import type { GenreSummary, Job, JobStatus, Playlist, Track } from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { getCoverUrl } from "@/lib/api";
import { formatTime } from "@/lib/format";
import {
  formatKeyJourney,
  getActiveKeySegment,
  transposeKey,
} from "@/lib/chordTranspose";
import {
  getLyricsPreviewWindow,
  getSeekTimeForLyricLine,
} from "@/lib/lyrics";
import { ArtistLinks } from "@/components/ArtistLinks";
import { QueueCoverStack } from "@/components/QueueCoverStack";
import { Tooltip } from "@/components/Tooltip";
import { WrongGenrePopover } from "@/components/WrongGenrePopover";

export type RightPanelTab = "now_playing" | "queue" | "downloads";

type QueueDragSection = "manual" | "upcoming";

interface ActiveQueueDrag {
  section: QueueDragSection;
  index: number;
  track: Track;
  left: number;
  width: number;
  clientY: number;
}

interface QueueDropTarget {
  section: QueueDragSection;
  insertIndex: number;
}

const NO_DRAG_STYLE = { WebkitAppRegion: "no-drag" } as React.CSSProperties;

function QueueDropIndicator() {
  return (
    <div
      data-queue-drop-indicator="true"
      className="pointer-events-none my-0.5 flex items-center"
    >
      <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent-color)] shadow-[0_0_8px_var(--accent-ring)]" />
      <div className="h-[2px] flex-1 rounded-full bg-[var(--accent-color)] shadow-[0_0_8px_var(--accent-ring)]" />
    </div>
  );
}

interface RightPanelProps {
  open: boolean;
  activeTab: RightPanelTab;
  desktopWidth: number;
  isResizing: boolean;
  jobs: Job[];
  activeJobsCount: number;
  playlists?: Playlist[];
  genres?: GenreSummary[];
  onSelectTab: (tab: RightPanelTab) => void;
  onClose: () => void;
  onEditTrack: (track: Track) => void;
  onSelectArtist?: (artistName: string) => void;
  onSelectGenre?: (genreName: string) => void;
  onMoveTrackGenre?: (track: Track, targetGenre: string) => Promise<void>;
  onToggleLike?: (trackId: string) => void;
  onAddToPlaylist?: (playlistId: string, trackId: string) => Promise<void>;
  onOpenCreatePlaylist?: (initialTrackId?: string) => void;
  onClearFinishedJobs: () => Promise<void>;
  onDeleteJob: (jobId: string) => Promise<void>;
  onCancelJob?: (jobId: string) => Promise<void>;
  onRetryJob?: (jobId: string) => Promise<void>;
  onPlayTrackById: (trackId: string) => Promise<void>;
}

const DEFAULT_JOB_TASK_LABELS: Record<string, string> = {
  analyze_chords: "Chord Analysis",
  detect_lyrics: "AI Lyrics Sync",
  separate_stems: "6-Stem Separation",
  generate_sheet: "Sheet Music Generation",
  download: "URL Import",
  genre_classify: "Auto-Classify Genres",
};

const STATUS_META: Record<
  JobStatus,
  { label: string; badgeClass: string; active: boolean }
> = {
  queued: {
    label: "Queued",
    badgeClass: "bg-[var(--bg-elevated)] text-[var(--text-secondary)]",
    active: true,
  },
  downloading: {
    label: "Downloading",
    badgeClass: "adaptive-accent-soft border",
    active: true,
  },
  processing: {
    label: "Processing",
    badgeClass: "adaptive-accent-soft border",
    active: true,
  },
  running: {
    label: "Running",
    badgeClass: "adaptive-accent-soft border",
    active: true,
  },
  completed: {
    label: "Completed",
    badgeClass: "adaptive-accent-soft border",
    active: false,
  },
  failed: {
    label: "Failed",
    badgeClass: "bg-red-500/15 text-red-600 dark:text-red-300",
    active: false,
  },
  canceled: {
    label: "Canceled",
    badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    active: false,
  },
};

export function RightPanel({
  open,
  activeTab,
  desktopWidth,
  isResizing,
  jobs,
  activeJobsCount,
  playlists = [],
  genres = [],
  onSelectTab,
  onClose,
  onEditTrack,
  onSelectArtist,
  onSelectGenre,
  onMoveTrackGenre,
  onToggleLike,
  onAddToPlaylist,
  onOpenCreatePlaylist,
  onClearFinishedJobs,
  onDeleteJob,
  onCancelJob,
  onRetryJob,
  onPlayTrackById,
}: RightPanelProps) {
  const {
    currentTrack,
    currentTime,
    currentLyrics,
    showRomanization,
    currentAnalysis,
    transposeSemitones,
    enharmonicPref,
    userQueue,
    contextSourceLabel,
    upcomingContextTracks,
    upcomingPreviewTracks,
    totalUpcomingCount,
    shuffle,
    repeat,
    isPlaying,
    isWaveformOpen,
    isLyricsOpen,
    isChordsOpen,
    isStemsOpen,
    isSheetOpen,
    setIsLyricsOpen,
    toggleWaveform,
    toggleLyrics,
    toggleChords,
    toggleStems,
    toggleSheet,
    seekTo,
    playFromUserQueue,
    removeFromUserQueue,
    reorderManualQueue,
    reorderUpcomingQueue,
    moveUpcomingToManualQueue,
    moveManualToUpcomingQueue,
    clearUserQueue,
    playFromContextQueue,
    removeFromContextQueue,
  } = usePlayer();
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === "light";

  const [activeDrag, setActiveDrag] = useState<ActiveQueueDrag | null>(null);
  const [dropTarget, setDropTarget] = useState<QueueDropTarget | null>(null);
  const [playlistPopoverOpen, setPlaylistPopoverOpen] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const queueHandlersRef = useRef({
    reorderManualQueue,
    reorderUpcomingQueue,
    moveUpcomingToManualQueue,
    moveManualToUpcomingQueue,
  });
  queueHandlersRef.current = {
    reorderManualQueue,
    reorderUpcomingQueue,
    moveUpcomingToManualQueue,
    moveManualToUpcomingQueue,
  };

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const handleQueueRowPointerDown = useCallback(
    (
      e: React.PointerEvent<HTMLLIElement>,
      section: QueueDragSection,
      index: number,
      track: Track
    ) => {
      if (e.button !== 0) return;
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest("[data-queue-action='true']")) return;

      const rowEl = e.currentTarget;
      const containerEl = rowEl.closest(
        "[data-queue-scroll-container='true']"
      ) as HTMLElement | null;
      if (!containerEl) return;

      const rowRect = rowEl.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      let started = false;
      let latestTarget: QueueDropTarget | null = null;

      const computeTarget = (clientY: number): QueueDropTarget => {
        const manualBox = containerEl.querySelector(
          "[data-queue-section-box='manual']"
        ) as HTMLElement | null;
        const upcomingBox = containerEl.querySelector(
          "[data-queue-section-box='upcoming']"
        ) as HTMLElement | null;

        let chosenSection: QueueDragSection = section;
        if (manualBox && upcomingBox) {
          const mRect = manualBox.getBoundingClientRect();
          const uRect = upcomingBox.getBoundingClientRect();
          const boundaryY = (mRect.bottom + uRect.top) / 2;
          chosenSection = clientY <= boundaryY ? "manual" : "upcoming";
        } else if (manualBox) {
          chosenSection = "manual";
        } else if (upcomingBox) {
          chosenSection = "upcoming";
        }

        const rows = Array.from(
          containerEl.querySelectorAll<HTMLElement>(
            `[data-queue-row='${chosenSection}']`
          )
        );
        if (rows.length === 0) {
          return { section: chosenSection, insertIndex: 0 };
        }

        let insertIndex = rows.length;
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i].getBoundingClientRect();
          const midY = (r.top + r.bottom) / 2;
          if (clientY < midY) {
            insertIndex = i;
            break;
          }
        }
        return { section: chosenSection, insertIndex };
      };

      const finish = (applyDrop: boolean) => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);
        dragCleanupRef.current = null;

        if (started) {
          document.body.style.cursor = "";
          suppressClickRef.current = true;
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 120);

          if (applyDrop && latestTarget) {
            const { section: toSection, insertIndex } = latestTarget;
            const h = queueHandlersRef.current;
            if (section === "manual" && toSection === "manual") {
              const adjusted =
                insertIndex > index ? insertIndex - 1 : insertIndex;
              if (adjusted !== index) {
                h.reorderManualQueue(index, adjusted);
              }
            } else if (section === "upcoming" && toSection === "upcoming") {
              const adjusted =
                insertIndex > index ? insertIndex - 1 : insertIndex;
              if (adjusted !== index) {
                h.reorderUpcomingQueue(index, adjusted);
              }
            } else if (section === "upcoming" && toSection === "manual") {
              h.moveUpcomingToManualQueue(index, insertIndex);
            } else if (section === "manual" && toSection === "upcoming") {
              h.moveManualToUpcomingQueue(index, insertIndex);
            }
          }
        }

        setActiveDrag(null);
        setDropTarget(null);
      };

      const onPointerMove = (ev: PointerEvent) => {
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (!started) {
          if (dist < 5) return;
          started = true;
          document.body.style.cursor = "grabbing";
        }
        ev.preventDefault();

        // Smooth edge auto-scroll when dragging near top or bottom of queue list
        const cRect = containerEl.getBoundingClientRect();
        if (ev.clientY < cRect.top + 44) {
          containerEl.scrollTop -= 8;
        } else if (ev.clientY > cRect.bottom - 44) {
          containerEl.scrollTop += 8;
        }

        const nextTarget = computeTarget(ev.clientY);
        latestTarget = nextTarget;
        setActiveDrag({
          section,
          index,
          track,
          left: rowRect.left,
          width: rowRect.width,
          clientY: ev.clientY,
        });
        setDropTarget(nextTarget);
      };

      const onPointerUp = () => finish(true);
      const onPointerCancel = () => finish(false);

      dragCleanupRef.current?.();
      dragCleanupRef.current = () => finish(false);
      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
    },
    []
  );

  const lyricsPreview = useMemo(() => {
    if (!currentLyrics || currentLyrics.lines.length === 0) return [];
    return getLyricsPreviewWindow(
      currentLyrics.lines,
      currentLyrics.has_synced,
      currentTime,
      currentLyrics.lyrics_offset_ms,
      3,
      currentTrack?.duration_sec ?? 0
    );
  }, [currentLyrics, currentTime, currentTrack?.duration_sec]);

  if (!open) return null;

  const hasFinishedJobs = jobs.some(
    (j) =>
      j.status === "completed" ||
      j.status === "failed" ||
      j.status === "canceled"
  );

  const currentCover = currentTrack ? getCoverUrl(currentTrack) : null;

  const panelBody = (
    <div
      className="adaptive-surface marble-panel flex h-full flex-col overflow-hidden rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-panel)] shadow-[var(--panel-shadow)]"
      style={{
        background:
          "linear-gradient(180deg, var(--ambient-accent) 0%, var(--ambient-dominant) 36%, var(--bg-panel) 76%)",
      }}
    >
      {/* Tab Header — Balanced 3-slot layout: centered tabs with zero overlap against X */}
      <div className="rp-header flex shrink-0 items-center gap-1.5 px-2.5 pb-2.5 pt-3">
        <div
          className="rp-header-spacer h-7 w-7 shrink-0"
          aria-hidden="true"
        />

        <div className="flex min-w-0 flex-1 justify-center">
          <div
            data-right-panel-tabs="true"
            className="flex max-w-full min-w-0 items-center gap-0.5 overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-0.5 backdrop-blur-md"
          >
            <button
              type="button"
              onClick={() => onSelectTab("now_playing")}
              className={`rp-tab-btn whitespace-nowrap rounded-full font-semibold transition-colors ${
                activeTab === "now_playing"
                  ? "bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Now Playing
            </button>
            <button
              type="button"
              onClick={() => onSelectTab("queue")}
              className={`rp-tab-btn whitespace-nowrap rounded-full font-semibold transition-colors ${
                activeTab === "queue"
                  ? "bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Queue
              {totalUpcomingCount > 0 && (
                <span className="ml-1 tabular-nums opacity-75">
                  {totalUpcomingCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => onSelectTab("downloads")}
              className={`rp-tab-btn relative whitespace-nowrap rounded-full font-semibold transition-colors ${
                activeTab === "downloads"
                  ? "bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Downloads
              {activeJobsCount > 0 && (
                <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-text)] align-middle" />
              )}
            </button>
          </div>
        </div>

        <div className="shrink-0">
          <Tooltip content="Close panel" side="bottom">
            <button
              type="button"
              data-right-panel-close="true"
              onClick={onClose}
              aria-label="Close right panel"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-glass)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Tab Body */}
      <div
        data-queue-scroll-container="true"
        className="mb-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-1"
      >
        {/* TAB 1: NOW PLAYING */}
        {activeTab === "now_playing" && (
          <div className="space-y-4">
            {!currentTrack ? (
              <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 text-center backdrop-blur-md">
                <Music className="mb-3 h-10 w-10 text-[var(--text-subdued)]" />
                <p className="text-sm font-bold text-[var(--text-primary)]">
                  Nothing playing
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  Select any song in your library to see artwork, track info,
                  lyrics preview, and upcoming tracks here.
                </p>
              </div>
            ) : (
              <>
                {/* Fanned 3-Cover Queue Artwork Stack (falls back cleanly to 1 cover when queue is empty) */}
                <QueueCoverStack
                  currentTrack={currentTrack}
                  upcomingItems={upcomingPreviewTracks}
                  isLight={isLight}
                  onSelectUpcoming={(item) => {
                    if (item.source === "user") {
                      playFromUserQueue(item.index);
                    } else {
                      playFromContextQueue(item.index);
                    }
                  }}
                />

                {/* Track Title, Clickable Individual Artists & Like Toggle */}
                <div className="flex items-start justify-between gap-2.5">
                  <div className="min-w-0 flex-1">
                    <h3
                      title={currentTrack.title}
                      className="line-clamp-2 text-lg font-bold leading-snug tracking-[-0.02em] text-[var(--text-primary)]"
                    >
                      {currentTrack.title}
                    </h3>
                    <ArtistLinks
                      artist={currentTrack.artist}
                      onSelectArtist={onSelectArtist}
                      className="mt-0.5 text-sm font-medium text-[var(--text-secondary)]"
                    />
                  </div>
                  {onToggleLike && (
                    <div className="mt-0.5 shrink-0">
                      <Tooltip
                        content={
                          currentTrack.is_liked
                            ? "Remove from Liked Songs"
                            : "Save to Liked Songs"
                        }
                      >
                        <button
                          type="button"
                          onClick={() => onToggleLike(currentTrack.id)}
                          aria-label={
                            currentTrack.is_liked
                              ? "Remove from Liked Songs"
                              : "Save to Liked Songs"
                          }
                          className={`flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] transition-colors ${
                            currentTrack.is_liked
                              ? "text-rose-500 hover:bg-rose-500/10"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Heart
                            className={`h-4 w-4 ${currentTrack.is_liked ? "fill-current" : ""}`}
                          />
                        </button>
                      </Tooltip>
                    </div>
                  )}
                </div>

                {/* Compact Lyrics Preview Card (when lyrics exist for active track) */}
                {currentLyrics && lyricsPreview.length > 0 && (
                  <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 backdrop-blur-md">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Mic2 className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          Lyrics Preview
                        </span>
                        <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                          {currentLyrics.has_synced ? "Synced" : "Plain"}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setIsLyricsOpen(true)}
                        className="text-xs font-semibold text-[var(--accent-text)] hover:underline"
                      >
                        Open Lyrics
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      {lyricsPreview.map(({ line, index, isActive }) =>
                        currentLyrics.has_synced && line.start_time !== null ? (
                          <button
                            key={`${index}-${line.start_time}`}
                            type="button"
                            onClick={() =>
                              seekTo(
                                getSeekTimeForLyricLine(
                                  line.start_time!,
                                  currentLyrics.lyrics_offset_ms
                                )
                              )
                            }
                            className="group block w-full text-left"
                          >
                            <span
                              className={`block truncate text-xs leading-relaxed transition-colors duration-200 ${
                                line.is_instrumental
                                  ? isActive
                                    ? "font-bold italic text-[var(--accent-text)]"
                                    : isLight
                                      ? "font-medium italic text-[#1C1B18]/45 group-hover:text-[#1C1B18]/85"
                                      : "font-medium italic text-white/48 group-hover:text-white/88"
                                  : isActive
                                    ? "font-bold text-[var(--text-primary)]"
                                    : isLight
                                      ? "font-medium text-[#1C1B18]/45 group-hover:text-[#1C1B18]/85"
                                      : "font-medium text-white/48 group-hover:text-white/88"
                              }`}
                            >
                              {line.text}
                            </span>
                            {showRomanization && line.romanized && (
                              <span
                                data-romanized-line="true"
                                data-romanized-active={isActive ? "true" : "false"}
                                className={`block truncate text-[10px] leading-tight transition-colors duration-200 ${
                                  isActive
                                    ? isLight
                                      ? "font-medium text-[#1C1B18]/85"
                                      : "font-medium text-white/90"
                                    : isLight
                                      ? "font-normal text-[#1C1B18]/35 group-hover:text-[#1C1B18]/65"
                                      : "font-normal text-white/35 group-hover:text-white/65"
                                }`}
                              >
                                {line.romanized}
                              </span>
                            )}
                          </button>
                        ) : (
                          <div key={index}>
                            <p className="truncate text-xs font-medium leading-relaxed text-[var(--text-secondary)]">
                              {line.text}
                            </p>
                            {showRomanization && line.romanized && (
                              <p
                                data-romanized-line="true"
                                className={`truncate text-[10px] font-normal leading-tight ${
                                  isLight ? "text-[#1C1B18]/60" : "text-white/60"
                                }`}
                              >
                                {line.romanized}
                              </p>
                            )}
                          </div>
                        )
                      )}
                    </div>
                  </div>
                )}

                {/* Frosted Track Details Card */}
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 backdrop-blur-md">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-xs font-bold text-[var(--text-primary)]">
                      Track Details
                    </span>
                    <div className="relative flex items-center gap-1">
                      {onAddToPlaylist && (
                        <>
                          <Tooltip content="Add to Playlist">
                            <button
                              type="button"
                              onClick={() =>
                                setPlaylistPopoverOpen((prev) => !prev)
                              }
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                            >
                              <Plus className="h-3 w-3" />
                              Playlist
                            </button>
                          </Tooltip>
                          {playlistPopoverOpen && (
                            <div className="absolute right-0 top-8 z-30 w-52 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 shadow-2xl">
                              <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                                <span>Add to Playlist</span>
                                <button
                                  type="button"
                                  onClick={() => setPlaylistPopoverOpen(false)}
                                  className="rounded-full p-0.5 hover:bg-[var(--bg-hover)]"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                              {onOpenCreatePlaylist && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPlaylistPopoverOpen(false);
                                    onOpenCreatePlaylist(currentTrack.id);
                                  }}
                                  className="mb-1 flex w-full items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--bg-hover)]"
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                  New Playlist...
                                </button>
                              )}
                              <div className="mb-scroll max-h-40 overflow-y-auto">
                                {playlists.length === 0 ? (
                                  <p className="px-2.5 py-2 text-xs text-[var(--text-secondary)]">
                                    No playlists yet.
                                  </p>
                                ) : (
                                  playlists.map((pl) => (
                                    <button
                                      key={pl.id}
                                      type="button"
                                      onClick={async () => {
                                        setPlaylistPopoverOpen(false);
                                        await onAddToPlaylist(
                                          pl.id,
                                          currentTrack.id
                                        );
                                      }}
                                      className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                    >
                                      <span className="truncate">{pl.name}</span>
                                      <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-subdued)]">
                                        {pl.track_count}
                                      </span>
                                    </button>
                                  ))
                                )}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                      <Tooltip content="Edit metadata & genre">
                        <button
                          type="button"
                          onClick={() => onEditTrack(currentTrack)}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <Pencil className="h-3 w-3" />
                          Edit
                        </button>
                      </Tooltip>
                    </div>
                  </div>

                  <dl className="mt-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="shrink-0 text-[var(--text-secondary)]">Album</dt>
                      <dd
                        title={currentTrack.album}
                        className="truncate font-medium text-[var(--text-primary)]"
                      >
                        {currentTrack.album}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="shrink-0 text-[var(--text-secondary)]">Genre</dt>
                      <dd className="flex min-w-0 items-center justify-end gap-1.5 font-medium text-[var(--text-primary)]">
                        {currentTrack.genre ? (
                          onSelectGenre ? (
                            <button
                              type="button"
                              onClick={() => onSelectGenre(currentTrack.genre!)}
                              className="truncate hover:text-[var(--accent-text)] hover:underline"
                            >
                              {currentTrack.genre}
                            </button>
                          ) : (
                            <span className="truncate">{currentTrack.genre}</span>
                          )
                        ) : (
                          <span className="text-[var(--text-subdued)]">
                            Unclassified
                          </span>
                        )}
                        {onMoveTrackGenre && (
                          <WrongGenrePopover
                            track={currentTrack}
                            genres={genres}
                            onMoveTrackGenre={onMoveTrackGenre}
                            variant="inline-link"
                          />
                        )}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="shrink-0 text-[var(--text-secondary)]">Source</dt>
                      <dd className="font-medium text-[var(--text-primary)]">
                        {currentTrack.source_type === "youtube"
                          ? "YouTube"
                          : currentTrack.source_type === "spotify"
                            ? "Spotify"
                            : "Local File"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="shrink-0 text-[var(--text-secondary)]">Duration</dt>
                      <dd className="font-medium tabular-nums text-[var(--text-primary)]">
                        {formatTime(currentTrack.duration_sec)}
                      </dd>
                    </div>
                    {currentAnalysis?.analysis_status === "completed" &&
                      currentAnalysis.bpm && (() => {
                        const activeSeg = getActiveKeySegment(
                          currentAnalysis.key_segments,
                          currentTime
                        );
                        const liveRawKey =
                          activeSeg?.key ?? currentAnalysis.estimated_key;
                        const liveKeyText = liveRawKey
                          ? transposeKey(
                              liveRawKey,
                              transposeSemitones,
                              enharmonicPref
                            )
                          : null;
                        const modCount =
                          currentAnalysis.key_segments?.length ?? 0;
                        const journey =
                          modCount > 1
                            ? formatKeyJourney(
                                currentAnalysis.key_segments,
                                transposeSemitones,
                                enharmonicPref
                              )
                            : "";

                        return (
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-[var(--text-secondary)]">
                              Tempo / Key
                            </dt>
                            <dd className="truncate font-semibold tabular-nums text-[var(--text-primary)]">
                              {journey ? (
                                <Tooltip content={`Key journey: ${journey}`}>
                                  <span>
                                    {Math.round(currentAnalysis.bpm)} BPM
                                    {currentAnalysis.time_signature
                                      ? ` • ${currentAnalysis.time_signature}`
                                      : ""}
                                    {liveKeyText ? ` • ${liveKeyText}` : ""}
                                  </span>
                                </Tooltip>
                              ) : (
                                <>
                                  {Math.round(currentAnalysis.bpm)} BPM
                                  {currentAnalysis.time_signature
                                    ? ` • ${currentAnalysis.time_signature}`
                                    : ""}
                                  {liveKeyText ? ` • ${liveKeyText}` : ""}
                                </>
                              )}
                            </dd>
                          </div>
                        );
                      })()}
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--text-secondary)]">Storage</dt>
                      <dd className="font-semibold text-[var(--accent-text)]">
                        Offline Ready
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-3.5 grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={toggleWaveform}
                      className={`inline-flex items-center justify-center gap-1 rounded-full py-2 text-[11px] font-semibold transition-colors ${
                        isWaveformOpen
                          ? "adaptive-accent border border-[var(--accent-border)]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <AudioWaveform className="h-3.5 w-3.5" />
                      Deck
                    </button>
                    <button
                      type="button"
                      onClick={toggleChords}
                      className={`inline-flex items-center justify-center gap-1 rounded-full py-2 text-[11px] font-semibold transition-colors ${
                        isChordsOpen
                          ? "adaptive-accent border border-[var(--accent-border)]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                      Chords
                    </button>
                    <button
                      type="button"
                      onClick={toggleLyrics}
                      className={`inline-flex items-center justify-center gap-1 rounded-full py-2 text-[11px] font-semibold transition-colors ${
                        isLyricsOpen
                          ? "adaptive-accent border border-[var(--accent-border)]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <Mic2 className="h-3.5 w-3.5" />
                      Lyrics
                    </button>
                  </div>

                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={toggleStems}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-full py-2 text-[11px] font-semibold transition-colors ${
                        isStemsOpen
                          ? "adaptive-accent border border-[var(--accent-border)]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      Stems
                    </button>
                    <button
                      type="button"
                      onClick={toggleSheet}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-full py-2 text-[11px] font-semibold transition-colors ${
                        isSheetOpen
                          ? "adaptive-accent border border-[var(--accent-border)]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <FileMusic className="h-3.5 w-3.5" />
                      Sheet
                    </button>
                  </div>
                </div>

                {/* Frosted Next in Queue Preview Card */}
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 backdrop-blur-md">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-xs font-bold text-[var(--text-primary)]">
                        Next in Queue
                      </span>
                      {totalUpcomingCount > 0 && (
                        <span className="truncate text-[11px] font-semibold tabular-nums text-[var(--text-secondary)]">
                          • {totalUpcomingCount} upcoming
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectTab("queue")}
                      className="shrink-0 text-xs font-semibold text-[var(--accent-text)] hover:underline"
                    >
                      Open queue
                    </button>
                  </div>

                  {upcomingPreviewTracks.length > 0 ? (
                    <div className="space-y-1">
                      {upcomingPreviewTracks.map((item, idx) => {
                        const art = getCoverUrl(item.track);
                        return (
                          <button
                            key={`${item.source}-${item.track.id}-${item.index}-${idx}`}
                            type="button"
                            onClick={() => {
                              if (item.source === "user") {
                                playFromUserQueue(item.index);
                              } else {
                                playFromContextQueue(item.index);
                              }
                            }}
                            className="group flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]/80"
                          >
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-card)]">
                              {art ? (
                                <img
                                  src={art}
                                  alt={item.track.title}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Music className="h-3.5 w-3.5 text-[var(--text-subdued)]" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p
                                title={item.track.title}
                                className="truncate text-xs font-semibold text-[var(--text-primary)]"
                              >
                                {item.track.title}
                              </p>
                              <div className="flex min-w-0 items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                                <span className="truncate">{item.track.artist}</span>
                                {item.source === "user" && (
                                  <span className="shrink-0 text-[10px] font-semibold text-[var(--accent-text)]">
                                    · Queued
                                  </span>
                                )}
                              </div>
                            </div>
                            <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">
                              {formatTime(item.track.duration_sec)}
                            </span>
                          </button>
                        );
                      })}
                      {totalUpcomingCount > upcomingPreviewTracks.length && (
                        <button
                          type="button"
                          onClick={() => onSelectTab("queue")}
                          className="mt-1 block w-full rounded-xl py-1.5 text-center text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]/60 hover:text-[var(--text-primary)]"
                        >
                          +{totalUpcomingCount - upcomingPreviewTracks.length} more in queue
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--text-secondary)]">
                      End of queue. Add songs from your library to queue them up.
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 2: QUEUE */}
        {activeTab === "queue" && (
          <div className="space-y-5">
            {/* Section A: Now Playing */}
            <div>
              <h3 className="mb-2 text-xs font-medium text-[var(--text-secondary)]">
                Now Playing
              </h3>
              {currentTrack ? (
                <div className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-2.5 backdrop-blur-md">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-card)]">
                    {currentCover ? (
                      <img
                        src={currentCover}
                        alt={currentTrack.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Music className="h-4 w-4 text-[var(--text-subdued)]" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-[var(--accent-text)]">
                      {currentTrack.title}
                    </p>
                    <p className="truncate text-xs text-[var(--text-secondary)]">
                      {currentTrack.artist}
                    </p>
                  </div>
                  {isPlaying && (
                    <span className="flex h-3.5 shrink-0 items-end gap-[2px]">
                      <span className="mb-eq-bar-1 w-[3px] rounded-full bg-[var(--accent-text)]" />
                      <span className="mb-eq-bar-2 w-[3px] rounded-full bg-[var(--accent-text-soft)]" />
                      <span className="mb-eq-bar-3 w-[3px] rounded-full bg-[var(--accent-text)]" />
                    </span>
                  )}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-subdued)]">
                  No track playing.
                </p>
              )}
            </div>

            {/* Section B: Next in Queue */}
            <div data-queue-section-box="manual">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-medium text-[var(--text-secondary)]">
                  Next in Queue ({userQueue.length})
                </h3>
                {userQueue.length > 0 && (
                  <button
                    type="button"
                    onClick={clearUserQueue}
                    className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  >
                    Clear queue
                  </button>
                )}
              </div>

              {userQueue.length === 0 ? (
                <div
                  data-queue-empty="manual"
                  className={`rounded-2xl border px-3.5 py-3 text-xs backdrop-blur-md transition-colors ${
                    activeDrag && dropTarget?.section === "manual"
                      ? "border-dashed border-[var(--accent-color)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-glass)] text-[var(--text-secondary)]"
                  }`}
                >
                  {activeDrag && dropTarget?.section === "manual"
                    ? "Drop here to move into Next in Queue"
                    : 'Drag any song from Next Up here, or use "Play Next" / "Add to Queue" to build your priority queue.'}
                </div>
              ) : (
                <ul className="space-y-1">
                  {userQueue.map((track, idx) => {
                    const art = getCoverUrl(track);
                    const isDragged =
                      activeDrag?.section === "manual" &&
                      activeDrag.index === idx;
                    const showDropBefore =
                      Boolean(activeDrag) &&
                      dropTarget?.section === "manual" &&
                      dropTarget.insertIndex === idx &&
                      !(
                        activeDrag?.section === "manual" &&
                        (activeDrag.index === idx ||
                          activeDrag.index === idx - 1)
                      );
                    return (
                      <React.Fragment key={`${track.id}-uq-${idx}`}>
                        {showDropBefore && <QueueDropIndicator />}
                        <li
                          data-queue-row="manual"
                          data-queue-idx={idx}
                          data-track-id={track.id}
                          style={NO_DRAG_STYLE}
                          onPointerDown={(e) =>
                            handleQueueRowPointerDown(e, "manual", idx, track)
                          }
                          onDragStart={(e) => e.preventDefault()}
                          className={`group flex select-none items-center gap-2 rounded-xl bg-[var(--bg-glass)] p-2 backdrop-blur-xs transition-all hover:bg-[var(--bg-hover)] ${
                            isDragged
                              ? "scale-[0.99] opacity-40 ring-1 ring-[var(--accent-border)]"
                              : ""
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`flex shrink-0 items-center text-[var(--text-subdued)] transition-opacity group-hover:text-[var(--text-secondary)] ${
                              activeDrag
                                ? "cursor-grabbing opacity-100"
                                : "cursor-grab opacity-30 group-hover:opacity-100"
                            }`}
                          >
                            <GripVertical className="h-3.5 w-3.5" />
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              if (suppressClickRef.current) return;
                              playFromUserQueue(idx);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-card)]">
                              {art ? (
                                <img
                                  src={art}
                                  alt={track.title}
                                  draggable={false}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Music className="h-3.5 w-3.5 text-[var(--text-subdued)]" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                {track.title}
                              </p>
                              <p className="truncate text-[11px] text-[var(--text-secondary)]">
                                {track.artist}
                              </p>
                            </div>
                          </button>

                          <div
                            data-queue-action="true"
                            className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100"
                          >
                            <Tooltip content="Move up">
                              <button
                                type="button"
                                data-queue-action="true"
                                disabled={idx === 0}
                                onClick={() => reorderManualQueue(idx, idx - 1)}
                                aria-label="Move up"
                                className="rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-25"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                            </Tooltip>
                            <Tooltip content="Move down">
                              <button
                                type="button"
                                data-queue-action="true"
                                disabled={idx === userQueue.length - 1}
                                onClick={() => reorderManualQueue(idx, idx + 1)}
                                aria-label="Move down"
                                className="rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-25"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                            </Tooltip>
                            <Tooltip content="Remove from Queue">
                              <button
                                type="button"
                                data-queue-action="true"
                                onClick={() => removeFromUserQueue(idx)}
                                aria-label="Remove from Queue"
                                className="rounded-full p-1 text-[var(--text-secondary)] hover:text-red-500"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                          </div>
                        </li>
                      </React.Fragment>
                    );
                  })}
                  {Boolean(activeDrag) &&
                    dropTarget?.section === "manual" &&
                    dropTarget.insertIndex === userQueue.length &&
                    !(
                      activeDrag?.section === "manual" &&
                      activeDrag.index === userQueue.length - 1
                    ) && <QueueDropIndicator />}
                </ul>
              )}
            </div>

            {/* Section C: Next Up */}
            <div data-queue-section-box="upcoming">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
                <div className="min-w-0">
                  <h3 className="text-xs font-medium text-[var(--text-secondary)]">
                    Next Up ({upcomingContextTracks.length})
                  </h3>
                  <p className="truncate text-[11px] text-[var(--text-subdued)]">
                    Next up from {contextSourceLabel}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {shuffle && (
                    <span className="rounded-full border border-[var(--accent-ring)] bg-[var(--bg-glass)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-text)]">
                      Shuffled
                    </span>
                  )}
                  {repeat === "all" && (
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                      Repeat All
                    </span>
                  )}
                </div>
              </div>
              {upcomingContextTracks.length === 0 ? (
                <p
                  className={`rounded-2xl border px-3.5 py-3 text-xs transition-colors ${
                    activeDrag && dropTarget?.section === "upcoming"
                      ? "border-dashed border-[var(--accent-color)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "border-transparent px-0 py-0 text-[var(--text-subdued)]"
                  }`}
                >
                  {activeDrag && dropTarget?.section === "upcoming"
                    ? "Drop here to move to Next Up"
                    : `No upcoming tracks in ${contextSourceLabel}.`}
                </p>
              ) : (
                <ul className="space-y-1">
                  {upcomingContextTracks.map(
                    ({ track, absoluteIndex, wrapped }, upcomingIdx) => {
                      const art = getCoverUrl(track);
                      const isDragged =
                        activeDrag?.section === "upcoming" &&
                        activeDrag.index === upcomingIdx;
                      const showDropBefore =
                        Boolean(activeDrag) &&
                        dropTarget?.section === "upcoming" &&
                        dropTarget.insertIndex === upcomingIdx &&
                        !(
                          activeDrag?.section === "upcoming" &&
                          (activeDrag.index === upcomingIdx ||
                            activeDrag.index === upcomingIdx - 1)
                        );
                      return (
                        <React.Fragment
                          key={`${track.id}-ctx-${absoluteIndex}-${wrapped ? "w" : "n"}`}
                        >
                          {showDropBefore && <QueueDropIndicator />}
                          <li
                            data-queue-row="upcoming"
                            data-queue-idx={upcomingIdx}
                            data-track-id={track.id}
                            style={NO_DRAG_STYLE}
                            onPointerDown={(e) =>
                              handleQueueRowPointerDown(
                                e,
                                "upcoming",
                                upcomingIdx,
                                track
                              )
                            }
                            onDragStart={(e) => e.preventDefault()}
                            className={`group flex select-none items-center gap-2 rounded-xl bg-[var(--bg-glass)]/80 p-2 transition-all hover:bg-[var(--bg-hover)] ${
                              isDragged
                                ? "scale-[0.99] opacity-40 ring-1 ring-[var(--accent-border)]"
                                : ""
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`flex shrink-0 items-center text-[var(--text-subdued)] transition-opacity group-hover:text-[var(--text-secondary)] ${
                                activeDrag
                                  ? "cursor-grabbing opacity-100"
                                  : "cursor-grab opacity-25 group-hover:opacity-100"
                              }`}
                            >
                              <GripVertical className="h-3.5 w-3.5" />
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (suppressClickRef.current) return;
                                playFromContextQueue(absoluteIndex);
                              }}
                              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                            >
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-card)]">
                                {art ? (
                                  <img
                                    src={art}
                                    alt={track.title}
                                    draggable={false}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <Music className="h-3.5 w-3.5 text-[var(--text-subdued)]" />
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                  {track.title}
                                </p>
                                <p className="truncate text-[11px] text-[var(--text-secondary)]">
                                  {track.artist}
                                </p>
                              </div>
                            </button>
                            <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)] group-hover:hidden">
                              {formatTime(track.duration_sec)}
                            </span>
                            <Tooltip
                              content="Remove from Queue"
                              className="hidden group-hover:inline-flex"
                            >
                              <button
                                type="button"
                                data-queue-action="true"
                                onClick={() =>
                                  removeFromContextQueue(absoluteIndex)
                                }
                                aria-label="Remove from Queue"
                                className="rounded-full p-1 text-[var(--text-secondary)] hover:text-red-500"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                          </li>
                        </React.Fragment>
                      );
                    }
                  )}
                  {Boolean(activeDrag) &&
                    dropTarget?.section === "upcoming" &&
                    dropTarget.insertIndex === upcomingContextTracks.length &&
                    !(
                      activeDrag?.section === "upcoming" &&
                      activeDrag.index === upcomingContextTracks.length - 1
                    ) && <QueueDropIndicator />}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: DOWNLOADS & JOBS */}
        {activeTab === "downloads" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium text-[var(--text-secondary)]">
                Background Jobs ({jobs.length})
              </h3>
              {hasFinishedJobs && (
                <button
                  type="button"
                  onClick={() => void onClearFinishedJobs()}
                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  Clear Finished
                </button>
              )}
            </div>

            {jobs.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-5 text-center backdrop-blur-md">
                <Download className="mb-2.5 h-8 w-8 text-[var(--text-subdued)]" />
                <p className="text-sm font-bold text-[var(--text-primary)]">
                  No downloads yet
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  Use &ldquo;Import URL&rdquo; in the top bar to save tracks
                  from YouTube or Spotify locally.
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {jobs.map((job) => {
                  const meta = STATUS_META[job.status] ?? STATUS_META.queued;
                  const taskLabel =
                    job.task_label ||
                    DEFAULT_JOB_TASK_LABELS[job.job_type] ||
                    "Background Task";
                  const targetTitle = job.target_title || null;
                  const detailText =
                    job.status === "failed" || job.status === "canceled"
                      ? job.error_message || job.message || (job.status === "canceled" ? "Canceled by user." : "Task failed.")
                      : job.message || "Working...";
                  const isBusy = busyJobId === job.id;
                  const showProgressBar =
                    meta.active ||
                    (job.status === "failed" && job.progress > 0 && job.progress < 100);

                  return (
                    <li
                      key={job.id}
                      data-job-card={job.id}
                      data-job-status={job.status}
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-3.5 backdrop-blur-md"
                    >
                      {/* Row 1: Status pill + percentage */}
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
                        >
                          {job.status === "completed" ? (
                            <CheckCircle2 className="h-3 w-3 text-[var(--accent-text)]" />
                          ) : job.status === "failed" ? (
                            <AlertCircle className="h-3 w-3" />
                          ) : job.status === "canceled" ? (
                            <Ban className="h-3 w-3" />
                          ) : job.status === "queued" ? (
                            <Clock className="h-3 w-3" />
                          ) : (
                            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-text)]" />
                          )}
                          {meta.label}
                        </span>

                        <span className="text-[11px] font-medium tabular-nums text-[var(--text-secondary)]">
                          {job.progress}%
                        </span>
                      </div>

                      {/* Row 2: Unmistakable Job Identity (Task Type + Target Song/Playlist) */}
                      <div className="mt-2 min-w-0">
                        <p className="text-xs font-bold leading-snug text-[var(--text-primary)]">
                          <span>{taskLabel}</span>
                          {targetTitle && (
                            <>
                              <span className="mx-1.5 font-normal text-[var(--text-subdued)]">
                                ·
                              </span>
                              <span className="font-semibold text-[var(--text-primary)]/90">
                                {targetTitle}
                              </span>
                            </>
                          )}
                        </p>
                      </div>

                      {/* Row 3: Progress bar (when running or partially failed) */}
                      {showProgressBar && (
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              job.status === "failed"
                                ? "bg-red-500/80"
                                : "bg-[var(--accent-color)]"
                            }`}
                            style={{
                              width: `${Math.max(meta.active ? 6 : 0, job.progress)}%`,
                            }}
                          />
                        </div>
                      )}

                      {/* Row 4: Detail / Error Reason */}
                      <p
                        className={`mt-1.5 break-words text-[11px] leading-relaxed ${
                          job.status === "failed"
                            ? "text-red-500 dark:text-red-400"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {detailText}
                      </p>

                      {/* Row 5: Explicit Action Row (Cancel | Retry + Dismiss | Play + Dismiss) */}
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        {meta.active && onCancelJob && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyJobId(job.id);
                              try {
                                await onCancelJob(job.id);
                              } finally {
                                setBusyJobId((prev) => (prev === job.id ? null : prev));
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-500 disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <X className="h-3 w-3" />
                            )}
                            <span>{isBusy ? "Canceling..." : "Cancel"}</span>
                          </button>
                        )}

                        {(job.status === "failed" || job.status === "canceled") && (
                          <>
                            {job.can_retry && onRetryJob && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={async () => {
                                  setBusyJobId(job.id);
                                  try {
                                    await onRetryJob(job.id);
                                  } finally {
                                    setBusyJobId((prev) => (prev === job.id ? null : prev));
                                  }
                                }}
                                className="adaptive-accent inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-3 py-1 text-[11px] font-bold transition-transform hover:scale-[1.02] disabled:opacity-50"
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <RotateCcw className="h-3 w-3" />
                                )}
                                <span>{isBusy ? "Retrying..." : "Retry"}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void onDeleteJob(job.id)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>Dismiss</span>
                            </button>
                          </>
                        )}

                        {job.status === "completed" && (
                          <>
                            {job.track_id && (
                              <button
                                type="button"
                                onClick={() => void onPlayTrackById(job.track_id!)}
                                className="adaptive-accent inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-3 py-1 text-[11px] font-bold transition-transform hover:scale-[1.02]"
                              >
                                <Play className="h-3 w-3 fill-current" />
                                <span>Play Track</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void onDeleteJob(job.id)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <span>Dismiss</span>
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Wide Desktop Inline Resizable Panel (>= 1280px) */}
      <aside
        style={{ width: desktopWidth }}
        className={`hidden h-full shrink-0 xl:block ${
          isResizing ? "" : "transition-[width] duration-150"
        }`}
      >
        {panelBody}
      </aside>

      {/* Split-Screen / Tablet / Mobile Slide-Over Overlay (< 1280px) */}
      <div className="fixed inset-y-0 right-0 z-40 flex xl:hidden">
        <div
          className="fixed inset-0 bg-[var(--bg-overlay)] backdrop-blur-xs"
          onClick={onClose}
        />
        <aside className="relative z-10 h-full w-[340px] max-w-[92vw] p-2">
          {panelBody}
        </aside>
      </div>

      {/* Floating drag preview pill while reordering queue */}
      {activeDrag && (() => {
        const dragCover = getCoverUrl(activeDrag.track);
        return (
          <div
            data-queue-drag-ghost="true"
            style={{
              left: activeDrag.left,
              top: activeDrag.clientY - 24,
              width: activeDrag.width,
            }}
            className="pointer-events-none fixed z-[70] flex items-center gap-2 rounded-xl border border-[var(--accent-color)] bg-[var(--bg-card)]/95 p-2 shadow-2xl ring-1 ring-[var(--accent-ring)] backdrop-blur-md"
          >
            <GripVertical className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-elevated)]">
              {dragCover ? (
                <img
                  src={dragCover}
                  alt={activeDrag.track.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music className="h-3.5 w-3.5 text-[var(--text-subdued)]" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                {activeDrag.track.title}
              </p>
              <p className="truncate text-[11px] text-[var(--text-secondary)]">
                {activeDrag.track.artist}
              </p>
            </div>
          </div>
        );
      })()}
    </>
  );
}
