"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  AudioWaveform,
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
  onPlayTrackById: (trackId: string) => Promise<void>;
}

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
    reorderUserQueue,
    clearUserQueue,
    playFromContextQueue,
    removeFromContextQueue,
  } = usePlayer();
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === "light";

  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [playlistPopoverOpen, setPlaylistPopoverOpen] = useState(false);

  const lyricsPreview = useMemo(() => {
    if (!currentLyrics || currentLyrics.lines.length === 0) return [];
    return getLyricsPreviewWindow(
      currentLyrics.lines,
      currentLyrics.has_synced,
      currentTime,
      currentLyrics.lyrics_offset_ms,
      3
    );
  }, [currentLyrics, currentTime]);

  if (!open) return null;

  const hasFinishedJobs = jobs.some(
    (j) => j.status === "completed" || j.status === "failed"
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
      {/* Tab Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2.5 pt-3">
        <div className="flex min-w-0 items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-1 backdrop-blur-md">
          <button
            type="button"
            onClick={() => onSelectTab("now_playing")}
            className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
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
            className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              activeTab === "queue"
                ? "bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            Queue
            {totalUpcomingCount > 0 && (
              <span className="ml-1 tabular-nums opacity-75">
                ({totalUpcomingCount})
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onSelectTab("downloads")}
            className={`relative whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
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

        <Tooltip content="Close panel" side="bottom">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close right panel"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-glass)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </Tooltip>
      </div>

      {/* Tab Body */}
      <div className="mb-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-1">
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
                            className={`block w-full text-left transition-colors ${
                              isActive
                                ? "font-bold text-[var(--text-primary)]"
                                : "font-medium text-[var(--text-secondary)] opacity-75 hover:opacity-100"
                            }`}
                          >
                            <span className="block truncate text-xs leading-relaxed">
                              {line.text}
                            </span>
                            {showRomanization && line.romanized && (
                              <span
                                data-romanized-line="true"
                                className="block truncate text-[10px] font-normal leading-tight opacity-65"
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
                                className="truncate text-[10px] font-normal leading-tight text-[var(--text-subdued)]"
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
            <div>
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
                <p className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3.5 py-3 text-xs text-[var(--text-secondary)] backdrop-blur-md">
                  Use &ldquo;Play Next&rdquo; or &ldquo;Add to Queue&rdquo; on
                  any track to build your custom queue.
                </p>
              ) : (
                <ul className="space-y-1">
                  {userQueue.map((track, idx) => {
                    const art = getCoverUrl(track);
                    return (
                      <li
                        key={`${track.id}-uq-${idx}`}
                        draggable
                        onDragStart={() => setDragIdx(idx)}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragOverIdx(idx);
                        }}
                        onDrop={() => {
                          if (dragIdx !== null && dragIdx !== idx) {
                            reorderUserQueue(dragIdx, idx);
                          }
                          setDragIdx(null);
                          setDragOverIdx(null);
                        }}
                        onDragEnd={() => {
                          setDragIdx(null);
                          setDragOverIdx(null);
                        }}
                        className={`group flex items-center gap-2 rounded-xl bg-[var(--bg-glass)] p-2 backdrop-blur-xs transition-colors hover:bg-[var(--bg-hover)] ${
                          dragOverIdx === idx
                            ? "ring-1 ring-[var(--accent-text)]"
                            : ""
                        }`}
                      >
                        <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-[var(--text-subdued)] group-hover:text-[var(--text-secondary)]" />
                        <button
                          type="button"
                          onClick={() => playFromUserQueue(idx)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-card)]">
                            {art ? (
                              <img
                                src={art}
                                alt={track.title}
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

                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                          <Tooltip content="Move up">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => reorderUserQueue(idx, idx - 1)}
                              aria-label="Move up"
                              className="rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-25"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                          </Tooltip>
                          <Tooltip content="Move down">
                            <button
                              type="button"
                              disabled={idx === userQueue.length - 1}
                              onClick={() => reorderUserQueue(idx, idx + 1)}
                              aria-label="Move down"
                              className="rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-25"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                          </Tooltip>
                          <Tooltip content="Remove from Queue">
                            <button
                              type="button"
                              onClick={() => removeFromUserQueue(idx)}
                              aria-label="Remove from Queue"
                              className="rounded-full p-1 text-[var(--text-secondary)] hover:text-red-500"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </Tooltip>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Section C: Next Up */}
            <div>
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
                <p className="text-xs text-[var(--text-subdued)]">
                  No upcoming tracks in {contextSourceLabel}.
                </p>
              ) : (
                <ul className="space-y-1">
                  {upcomingContextTracks.map(({ track, absoluteIndex, wrapped }) => {
                    const art = getCoverUrl(track);
                    return (
                      <li
                        key={`${track.id}-ctx-${absoluteIndex}-${wrapped ? "w" : "n"}`}
                        className="group flex items-center gap-2 rounded-xl bg-[var(--bg-glass)]/80 p-2 transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <button
                          type="button"
                          onClick={() => playFromContextQueue(absoluteIndex)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-card)]">
                            {art ? (
                              <img
                                src={art}
                                alt={track.title}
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
                        <span className="text-[11px] tabular-nums text-[var(--text-secondary)] group-hover:hidden">
                          {formatTime(track.duration_sec)}
                        </span>
                        <Tooltip
                          content="Remove from Queue"
                          className="hidden group-hover:inline-flex"
                        >
                          <button
                            type="button"
                            onClick={() => removeFromContextQueue(absoluteIndex)}
                            aria-label="Remove from Queue"
                            className="rounded-full p-1 text-[var(--text-secondary)] hover:text-red-500"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip>
                      </li>
                    );
                  })}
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
                  return (
                    <li
                      key={job.id}
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-3.5 backdrop-blur-md"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
                        >
                          {job.status === "completed" ? (
                            <CheckCircle2 className="h-3 w-3 text-[var(--accent-text)]" />
                          ) : job.status === "failed" ? (
                            <AlertCircle className="h-3 w-3" />
                          ) : job.status === "queued" ? (
                            <Clock className="h-3 w-3" />
                          ) : (
                            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-text)]" />
                          )}
                          {meta.label}
                        </span>

                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-medium tabular-nums text-[var(--text-secondary)]">
                            {job.progress}%
                          </span>
                          {!meta.active && (
                            <Tooltip content="Dismiss job">
                              <button
                                type="button"
                                onClick={() => void onDeleteJob(job.id)}
                                aria-label="Dismiss job"
                                className="rounded-full p-1 text-[var(--text-subdued)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </Tooltip>
                          )}
                        </div>
                      </div>

                      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            job.status === "failed"
                              ? "bg-red-500"
                              : "bg-[var(--accent-color)]"
                          }`}
                          style={{
                            width: `${Math.max(meta.active ? 6 : 0, job.progress)}%`,
                          }}
                        />
                      </div>

                      <p
                        className={`mt-2 break-words text-xs ${
                          job.status === "failed"
                            ? "text-red-500 dark:text-red-400"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {job.message || "Working..."}
                      </p>

                      {job.status === "completed" && job.track_id && (
                        <button
                          type="button"
                          onClick={() => void onPlayTrackById(job.track_id!)}
                          className="adaptive-accent mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-3 py-1 text-[11px] font-bold hover:scale-105"
                        >
                          <Play className="h-3 w-3 fill-current" />
                          Play Track
                        </button>
                      )}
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
    </>
  );
}
