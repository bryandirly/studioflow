"use client";

import React, { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Clock3,
  ListPlus,
  ListStart,
  MoreHorizontal,
  Music,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type { Playlist, Track } from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { getCoverUrl } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { Tooltip } from "@/components/Tooltip";

interface TrackListProps {
  tracks: Track[];
  playlists: Playlist[];
  contextLabel?: string;
  activePlaylistId?: string;
  stickyHeaderOffsetClass?: string;
  isScrolled?: boolean;
  onSelectArtist?: (artistName: string) => void;
  onEditTrack: (track: Track) => void;
  onDeleteTrack: (track: Track) => Promise<void>;
  onAddToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  onRemoveFromPlaylist?: (trackId: string) => Promise<void>;
  onMoveTrack?: (index: number, direction: "up" | "down") => Promise<void>;
}

export function TrackList({
  tracks,
  playlists,
  contextLabel = "All Tracks",
  activePlaylistId,
  stickyHeaderOffsetClass = "top-14",
  isScrolled = false,
  onSelectArtist,
  onEditTrack,
  onDeleteTrack,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onMoveTrack,
}: TrackListProps) {
  const { currentTrack, isPlaying, playTrack, playNextInQueue, addToQueue } =
    usePlayer();
  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(
    null
  );
  const [moreMenuTrackId, setMoreMenuTrackId] = useState<string | null>(null);

  return (
    <div className="min-w-0">
      {/* Sticky Hairline Column Header */}
      <div
        className={`sticky ${stickyHeaderOffsetClass} z-10 -mx-4 mb-2 grid grid-cols-[32px_minmax(0,1fr)_52px_40px] items-center gap-3 border-b border-[var(--border-subtle)] px-7 py-2 text-xs font-semibold text-[var(--text-secondary)] transition-colors duration-200 sm:-mx-6 sm:grid-cols-[32px_minmax(0,1fr)_52px_136px] sm:px-9 lg:grid-cols-[32px_minmax(0,2.2fr)_minmax(0,0.85fr)_52px_136px] ${
          isScrolled
            ? "bg-[var(--bg-glass-strong)] backdrop-blur-md"
            : "bg-transparent"
        }`}
      >
        <span className="text-center">#</span>
        <span>Title</span>
        <span className="hidden lg:block">Album</span>
        <span className="flex justify-end">
          <Clock3 className="h-3.5 w-3.5" />
        </span>
        <span className="sr-only">Actions</span>
      </div>

      {/* Track Rows */}
      <div className="space-y-0.5">
        {tracks.map((track, idx) => {
          const isCurrent = currentTrack?.id === track.id;
          const cover = getCoverUrl(track);
          const plMenuOpen = playlistMenuTrackId === track.id;
          const moreOpen = moreMenuTrackId === track.id;

          return (
            <div
              key={track.id}
              onDoubleClick={() => playTrack(track, tracks, contextLabel)}
              className={`group relative grid grid-cols-[32px_minmax(0,1fr)_52px_40px] items-center gap-3 rounded-xl px-3 py-2 transition-colors sm:grid-cols-[32px_minmax(0,1fr)_52px_136px] lg:grid-cols-[32px_minmax(0,2.2fr)_minmax(0,0.85fr)_52px_136px] ${
                isCurrent
                  ? "bg-[var(--bg-hover)]/80"
                  : "hover:bg-[var(--bg-hover)]/75"
              }`}
            >
              {/* Index / Hover Play / Animated Blue Equalizer */}
              <div className="flex items-center justify-center">
                <Tooltip content={isCurrent && isPlaying ? "Pause" : "Play"}>
                  <button
                    type="button"
                    onClick={() => playTrack(track, tracks, contextLabel)}
                    aria-label={
                      isCurrent && isPlaying
                        ? `Pause ${track.title}`
                        : `Play ${track.title}`
                    }
                    className="flex h-8 w-8 items-center justify-center text-[var(--text-primary)]"
                  >
                    {isCurrent && isPlaying ? (
                      <>
                        <span className="flex h-3.5 items-end gap-[2px] group-hover:hidden">
                          <span className="mb-eq-bar-1 w-[3px] rounded-full bg-[var(--accent-text)]" />
                          <span className="mb-eq-bar-2 w-[3px] rounded-full bg-[var(--accent-text-soft)]" />
                          <span className="mb-eq-bar-3 w-[3px] rounded-full bg-[var(--accent-text)]" />
                        </span>
                        <Pause className="hidden h-4 w-4 fill-current group-hover:block" />
                      </>
                    ) : (
                      <>
                        <span
                          className={`text-sm tabular-nums group-hover:hidden ${
                            isCurrent
                              ? "font-bold text-[var(--accent-text)]"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <Play className="hidden h-4 w-4 translate-x-[1px] fill-current group-hover:block" />
                      </>
                    )}
                  </button>
                </Tooltip>
              </div>

              {/* Cover Art + Title / Clickable Artist */}
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--border-panel)] bg-[var(--bg-card)]">
                  {cover ? (
                    <img
                      src={cover}
                      alt={`${track.title} cover`}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Music className="h-4 w-4 text-[var(--text-subdued)]" />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <p
                      className={`truncate text-sm ${
                        isCurrent
                          ? "font-semibold text-[var(--accent-text)]"
                          : "font-medium text-[var(--text-primary)]"
                      }`}
                    >
                      {track.title}
                    </p>
                    {track.source_type === "youtube" && (
                      <span className="hidden shrink-0 rounded-full bg-[var(--bg-badge-neutral)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)] sm:inline">
                        YouTube
                      </span>
                    )}
                    {track.source_type === "spotify" && (
                      <span className="hidden shrink-0 rounded-full border border-[#7185A8]/35 bg-[#1A2751]/85 px-2 py-0.5 text-[10px] font-semibold text-[#F2F4F8] sm:inline">
                        Spotify
                      </span>
                    )}
                  </div>

                  {onSelectArtist ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectArtist(track.artist);
                      }}
                      className="block max-w-full truncate text-left text-xs text-[var(--text-secondary)] hover:text-[var(--accent-text)] hover:underline"
                    >
                      {track.artist}
                    </button>
                  ) : (
                    <p className="truncate text-xs text-[var(--text-secondary)]">
                      {track.artist}
                    </p>
                  )}
                </div>
              </div>

              {/* Album Column */}
              <div className="hidden min-w-0 truncate text-xs text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] lg:block">
                {track.album}
              </div>

              {/* Duration */}
              <div className="text-right text-xs tabular-nums text-[var(--text-secondary)]">
                {formatTime(track.duration_sec)}
              </div>

              {/* Desktop Hover Action Icons */}
              <div className="hidden items-center justify-end gap-0.5 sm:flex">
                {activePlaylistId && onMoveTrack && (
                  <>
                    <Tooltip content="Move up">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => onMoveTrack(idx, "up")}
                        aria-label="Move track up"
                        className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-[var(--text-primary)] disabled:opacity-20 group-hover:opacity-100"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                    <Tooltip content="Move down">
                      <button
                        type="button"
                        disabled={idx === tracks.length - 1}
                        onClick={() => onMoveTrack(idx, "down")}
                        aria-label="Move track down"
                        className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-[var(--text-primary)] disabled:opacity-20 group-hover:opacity-100"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  </>
                )}

                <Tooltip content="Play Next">
                  <button
                    type="button"
                    onClick={() => playNextInQueue(track)}
                    aria-label={`Play ${track.title} next`}
                    className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-[var(--text-primary)] group-hover:opacity-100"
                  >
                    <ListStart className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>

                <Tooltip content="Add to Queue">
                  <button
                    type="button"
                    onClick={() => addToQueue(track)}
                    aria-label={`Add ${track.title} to queue`}
                    className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-[var(--text-primary)] group-hover:opacity-100"
                  >
                    <ListPlus className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>

                <div className="relative">
                  <Tooltip content="Add to Playlist">
                    <button
                      type="button"
                      onClick={() =>
                        setPlaylistMenuTrackId(plMenuOpen ? null : track.id)
                      }
                      aria-label="Add to Playlist"
                      className={`rounded-full p-1.5 text-[var(--text-secondary)] transition-all hover:text-[var(--text-primary)] ${
                        plMenuOpen
                          ? "text-[var(--text-primary)] opacity-100"
                          : "opacity-0 group-hover:opacity-100"
                      }`}
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>

                  {plMenuOpen && (
                    <div className="absolute right-0 top-9 z-30 w-52 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 shadow-2xl">
                      <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                        <span>Add to Playlist</span>
                        <button
                          type="button"
                          onClick={() => setPlaylistMenuTrackId(null)}
                          className="rounded-full p-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                      {playlists.length === 0 ? (
                        <p className="px-2.5 py-2 text-xs text-[var(--text-secondary)]">
                          Create a playlist in Your Library first.
                        </p>
                      ) : (
                        playlists.map((pl) => (
                          <button
                            key={pl.id}
                            type="button"
                            onClick={async () => {
                              setPlaylistMenuTrackId(null);
                              await onAddToPlaylist(pl.id, track.id);
                            }}
                            className="block w-full truncate rounded-xl px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            {pl.name}
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>

                <Tooltip content="Edit metadata">
                  <button
                    type="button"
                    onClick={() => onEditTrack(track)}
                    aria-label="Edit metadata"
                    className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-[var(--text-primary)] group-hover:opacity-100"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>

                {activePlaylistId && onRemoveFromPlaylist ? (
                  <Tooltip content="Remove from playlist">
                    <button
                      type="button"
                      onClick={() => onRemoveFromPlaylist(track.id)}
                      aria-label="Remove from playlist"
                      className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-red-500 group-hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                ) : (
                  <Tooltip content="Delete track">
                    <button
                      type="button"
                      onClick={() => onDeleteTrack(track)}
                      aria-label={`Delete ${track.title}`}
                      className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-red-500 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                )}
              </div>

              {/* Compact Mobile Action Menu (< 640px) */}
              <div className="relative flex justify-end sm:hidden">
                <Tooltip content="Track actions">
                  <button
                    type="button"
                    onClick={() => setMoreMenuTrackId(moreOpen ? null : track.id)}
                    aria-label="Track options"
                    className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </Tooltip>

                {moreOpen && (
                  <div className="absolute right-0 top-9 z-30 w-44 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 shadow-2xl">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuTrackId(null);
                        playNextInQueue(track);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <ListStart className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      Play Next
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuTrackId(null);
                        addToQueue(track);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <ListPlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      Add to Queue
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuTrackId(null);
                        onEditTrack(track);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Pencil className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      Edit metadata
                    </button>
                    {activePlaylistId && onRemoveFromPlaylist ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuTrackId(null);
                          void onRemoveFromPlaylist(track.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-red-500 hover:bg-[var(--bg-hover)]"
                      >
                        <X className="h-3.5 w-3.5" />
                        Remove
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuTrackId(null);
                          void onDeleteTrack(track);
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-red-500 hover:bg-[var(--bg-hover)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete track
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
