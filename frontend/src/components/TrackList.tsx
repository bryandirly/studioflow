"use client";

import React, { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Clock3,
  Heart,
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
import { usePlayerCore } from "@/context/PlayerContext";
import { getCoverUrl } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { ArtistLinks } from "@/components/ArtistLinks";
import { Tooltip } from "@/components/Tooltip";

interface TrackListProps {
  tracks: Track[];
  playlists: Playlist[];
  contextLabel?: string;
  activePlaylistId?: string;
  stickyHeaderOffsetClass?: string;
  isScrolled?: boolean;
  onSelectArtist?: (artistName: string) => void;
  onSelectGenre?: (genreName: string) => void;
  onToggleLike?: (trackId: string) => void;
  onEditTrack: (track: Track) => void;
  onDeleteTrack: (track: Track) => Promise<void>;
  onAddToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  onOpenCreatePlaylist?: (initialTrackId?: string) => void;
  onRemoveFromPlaylist?: (trackId: string) => Promise<void>;
  onMoveTrack?: (index: number, direction: "up" | "down") => Promise<void>;
}

interface TrackRowProps {
  track: Track;
  idx: number;
  totalCount: number;
  isCurrent: boolean;
  isPlaying: boolean;
  playlists: Playlist[];
  activePlaylistId?: string;
  plMenuOpen: boolean;
  moreOpen: boolean;
  onPlay: () => void;
  onPlayNext: () => void;
  onAddQueue: () => void;
  onTogglePlMenu: () => void;
  onClosePlMenu: () => void;
  onToggleMoreMenu: () => void;
  onCloseMoreMenu: () => void;
  onSelectArtist?: (artistName: string) => void;
  onSelectGenre?: (genreName: string) => void;
  onToggleLike?: (trackId: string) => void;
  onEditTrack: (track: Track) => void;
  onDeleteTrack: (track: Track) => Promise<void>;
  onAddToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  onOpenCreatePlaylist?: (initialTrackId?: string) => void;
  onRemoveFromPlaylist?: (trackId: string) => Promise<void>;
  onMoveTrack?: (index: number, direction: "up" | "down") => Promise<void>;
}

const TrackRow = React.memo(function TrackRow({
  track,
  idx,
  totalCount,
  isCurrent,
  isPlaying,
  playlists,
  activePlaylistId,
  plMenuOpen,
  moreOpen,
  onPlay,
  onPlayNext,
  onAddQueue,
  onTogglePlMenu,
  onClosePlMenu,
  onToggleMoreMenu,
  onCloseMoreMenu,
  onSelectArtist,
  onSelectGenre,
  onToggleLike,
  onEditTrack,
  onDeleteTrack,
  onAddToPlaylist,
  onOpenCreatePlaylist,
  onRemoveFromPlaylist,
  onMoveTrack,
}: TrackRowProps) {
  const cover = getCoverUrl(track);

  return (
    <div
      onDoubleClick={onPlay}
      className={`group relative grid grid-cols-[32px_minmax(0,1fr)_52px_40px] items-center gap-3 rounded-xl px-3 py-2 transition-colors sm:grid-cols-[32px_minmax(0,1fr)_52px_164px] lg:grid-cols-[32px_minmax(0,2.2fr)_minmax(0,0.85fr)_52px_164px] ${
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
            onClick={onPlay}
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

      {/* Cover Art + Title / Individual Clickable Artists */}
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--border-panel)] bg-[var(--bg-card)]">
          {cover ? (
            <img
              src={cover}
              alt={`${track.title} cover`}
              loading="lazy"
              className="h-full w-full object-cover"
            />
          ) : (
            <Music className="h-4 w-4 text-[var(--text-subdued)]" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p
              className={`truncate text-sm ${
                isCurrent
                  ? "font-semibold text-[var(--accent-text)]"
                  : "font-medium text-[var(--text-primary)]"
              }`}
            >
              {track.title}
            </p>
            {track.genre && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectGenre?.(track.genre!);
                }}
                className="hidden shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] xl:inline"
              >
                {track.genre}
              </button>
            )}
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

          <ArtistLinks
            artist={track.artist}
            onSelectArtist={onSelectArtist}
            className="text-xs text-[var(--text-secondary)]"
          />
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

      {/* Desktop Hover Action Icons + Persistent Liked Heart */}
      <div className="hidden items-center justify-end gap-0.5 sm:flex">
        {onToggleLike && (
          <Tooltip
            content={
              track.is_liked ? "Remove from Liked Songs" : "Save to Liked Songs"
            }
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleLike(track.id);
              }}
              aria-label={
                track.is_liked
                  ? `Unlike ${track.title}`
                  : `Like ${track.title}`
              }
              className={`rounded-full p-1.5 transition-all ${
                track.is_liked
                  ? "text-rose-500 opacity-100 hover:bg-rose-500/10"
                  : "text-[var(--text-secondary)] opacity-0 hover:text-[var(--text-primary)] group-hover:opacity-100"
              }`}
            >
              <Heart
                className={`h-3.5 w-3.5 ${track.is_liked ? "fill-current" : ""}`}
              />
            </button>
          </Tooltip>
        )}

        {activePlaylistId && onMoveTrack && (
          <>
            <Tooltip content="Move up">
              <button
                type="button"
                disabled={idx === 0}
                onClick={() => void onMoveTrack(idx, "up")}
                aria-label="Move track up"
                className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-[var(--text-primary)] disabled:opacity-20 group-hover:opacity-100"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip content="Move down">
              <button
                type="button"
                disabled={idx === totalCount - 1}
                onClick={() => void onMoveTrack(idx, "down")}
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
            onClick={onPlayNext}
            aria-label={`Play ${track.title} next`}
            className="rounded-full p-1.5 text-[var(--text-secondary)] opacity-0 transition-all hover:text-[var(--text-primary)] group-hover:opacity-100"
          >
            <ListStart className="h-3.5 w-3.5" />
          </button>
        </Tooltip>

        <Tooltip content="Add to Queue">
          <button
            type="button"
            onClick={onAddQueue}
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
              onClick={onTogglePlMenu}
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
            <div className="absolute right-0 top-9 z-30 w-56 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 shadow-2xl">
              <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                <span>Add to Playlist</span>
                <button
                  type="button"
                  onClick={onClosePlMenu}
                  className="rounded-full p-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              {onOpenCreatePlaylist && (
                <button
                  type="button"
                  onClick={() => {
                    onClosePlMenu();
                    onOpenCreatePlaylist(track.id);
                  }}
                  className="mb-1 flex w-full items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New Playlist...
                </button>
              )}
              <div className="mb-scroll max-h-48 overflow-y-auto">
                {playlists.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-[var(--text-secondary)]">
                    No playlists yet. Create one above.
                  </p>
                ) : (
                  playlists.map((pl) => (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={async () => {
                        onClosePlMenu();
                        await onAddToPlaylist(pl.id, track.id);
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
              onClick={() => void onRemoveFromPlaylist(track.id)}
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
              onClick={() => void onDeleteTrack(track)}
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
            onClick={onToggleMoreMenu}
            aria-label="Track options"
            className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </Tooltip>

        {moreOpen && (
          <div className="absolute right-0 top-9 z-30 w-44 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 shadow-2xl">
            {onToggleLike && (
              <button
                type="button"
                onClick={() => {
                  onCloseMoreMenu();
                  onToggleLike(track.id);
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Heart
                  className={`h-3.5 w-3.5 ${
                    track.is_liked
                      ? "fill-rose-500 text-rose-500"
                      : "text-[var(--text-secondary)]"
                  }`}
                />
                {track.is_liked ? "Remove Like" : "Like Song"}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onCloseMoreMenu();
                onPlayNext();
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <ListStart className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              Play Next
            </button>
            <button
              type="button"
              onClick={() => {
                onCloseMoreMenu();
                onAddQueue();
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <ListPlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              Add to Queue
            </button>
            <button
              type="button"
              onClick={() => {
                onCloseMoreMenu();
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
                  onCloseMoreMenu();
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
                  onCloseMoreMenu();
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
});

export function TrackList({
  tracks,
  playlists,
  contextLabel = "All Tracks",
  activePlaylistId,
  stickyHeaderOffsetClass = "top-14",
  isScrolled = false,
  onSelectArtist,
  onSelectGenre,
  onToggleLike,
  onEditTrack,
  onDeleteTrack,
  onAddToPlaylist,
  onOpenCreatePlaylist,
  onRemoveFromPlaylist,
  onMoveTrack,
}: TrackListProps) {
  const { currentTrack, isPlaying, playTrack, playNextInQueue, addToQueue } =
    usePlayerCore();
  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(
    null
  );
  const [moreMenuTrackId, setMoreMenuTrackId] = useState<string | null>(null);

  return (
    <div className="min-w-0">
      {/* Sticky Hairline Column Header */}
      <div
        className={`sticky ${stickyHeaderOffsetClass} z-10 -mx-4 mb-2 grid grid-cols-[32px_minmax(0,1fr)_52px_40px] items-center gap-3 border-b border-[var(--border-subtle)] px-7 py-2 text-xs font-semibold text-[var(--text-secondary)] transition-colors duration-200 sm:-mx-6 sm:grid-cols-[32px_minmax(0,1fr)_52px_164px] sm:px-9 lg:grid-cols-[32px_minmax(0,2.2fr)_minmax(0,0.85fr)_52px_164px] ${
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
        {tracks.map((track, idx) => (
          <TrackRow
            key={track.id}
            track={track}
            idx={idx}
            totalCount={tracks.length}
            isCurrent={currentTrack?.id === track.id}
            isPlaying={isPlaying}
            playlists={playlists}
            activePlaylistId={activePlaylistId}
            plMenuOpen={playlistMenuTrackId === track.id}
            moreOpen={moreMenuTrackId === track.id}
            onPlay={() => playTrack(track, tracks, contextLabel)}
            onPlayNext={() => playNextInQueue(track)}
            onAddQueue={() => addToQueue(track)}
            onTogglePlMenu={() =>
              setPlaylistMenuTrackId((prev) =>
                prev === track.id ? null : track.id
              )
            }
            onClosePlMenu={() => setPlaylistMenuTrackId(null)}
            onToggleMoreMenu={() =>
              setMoreMenuTrackId((prev) => (prev === track.id ? null : track.id))
            }
            onCloseMoreMenu={() => setMoreMenuTrackId(null)}
            onSelectArtist={onSelectArtist}
            onSelectGenre={onSelectGenre}
            onToggleLike={onToggleLike}
            onEditTrack={onEditTrack}
            onDeleteTrack={onDeleteTrack}
            onAddToPlaylist={onAddToPlaylist}
            onOpenCreatePlaylist={onOpenCreatePlaylist}
            onRemoveFromPlaylist={onRemoveFromPlaylist}
            onMoveTrack={onMoveTrack}
          />
        ))}
      </div>
    </div>
  );
}
