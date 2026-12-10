"use client";

import React, { useEffect, useState } from "react";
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
import type { GenreSummary, Playlist, Track } from "@/types/studioflow";
import { usePlayerCore } from "@/context/PlayerContext";
import { getCoverUrl } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { ArtistLinks } from "@/components/ArtistLinks";
import { Tooltip } from "@/components/Tooltip";
import { WrongGenrePopover } from "@/components/WrongGenrePopover";

interface TrackListProps {
  tracks: Track[];
  playlists: Playlist[];
  genres?: GenreSummary[];
  contextLabel?: string;
  activePlaylistId?: string;
  isGenreView?: boolean;
  stickyHeaderOffsetClass?: string;
  isScrolled?: boolean;
  onSelectArtist?: (artistName: string) => void;
  onSelectGenre?: (genreName: string) => void;
  onMoveTrackGenre?: (track: Track, targetGenre: string) => Promise<void>;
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
  genres: GenreSummary[];
  activePlaylistId?: string;
  isGenreView: boolean;
  gridClass: string;
  plMenuOpen: boolean;
  moreOpen: boolean;
  onPlay: () => void;
  onPlayNext: () => void;
  onAddQueue: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onTogglePlMenu: () => void;
  onClosePlMenu: () => void;
  onToggleMoreMenu: () => void;
  onCloseMoreMenu: () => void;
  onSelectArtist?: (artistName: string) => void;
  onSelectGenre?: (genreName: string) => void;
  onMoveTrackGenre?: (track: Track, targetGenre: string) => Promise<void>;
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
  genres,
  activePlaylistId,
  isGenreView,
  gridClass,
  plMenuOpen,
  moreOpen,
  onPlay,
  onPlayNext,
  onAddQueue,
  onContextMenu,
  onTogglePlMenu,
  onClosePlMenu,
  onToggleMoreMenu,
  onCloseMoreMenu,
  onSelectArtist,
  onSelectGenre,
  onMoveTrackGenre,
  onToggleLike,
  onEditTrack,
  onDeleteTrack,
  onAddToPlaylist,
  onOpenCreatePlaylist,
  onRemoveFromPlaylist,
  onMoveTrack,
}: TrackRowProps) {
  const cover = getCoverUrl(track);
  const [genreMenuOpen, setGenreMenuOpen] = useState(false);

  const sourceLabel =
    track.source_type === "youtube"
      ? "YouTube"
      : track.source_type === "spotify"
        ? "Spotify"
        : null;

  const actionsPinnedOpen = plMenuOpen || genreMenuOpen;

  return (
    <div
      onDoubleClick={onPlay}
      onContextMenu={onContextMenu}
      className={`group relative grid ${gridClass} items-center gap-3 rounded-xl px-2.5 py-2 transition-colors ${
        isCurrent
          ? "bg-[var(--bg-hover)]/80"
          : "hover:bg-[var(--bg-hover)]"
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
            className="flex h-7 w-7 items-center justify-center text-[var(--text-primary)]"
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
                  className={`text-xs tabular-nums group-hover:hidden ${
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

      {/* Cover Art + Dominant Full-Width Title / Restrained Subtitle Row */}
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
          {/* 100% Dedicated Song Title Line — zero pills crowding the title */}
          <p
            title={track.title}
            className={`truncate text-sm leading-snug ${
              isCurrent
                ? "font-semibold text-[var(--accent-text)]"
                : "font-medium text-[var(--text-primary)]"
            }`}
          >
            {track.title}
          </p>

          {/* Secondary Subtitle Row: Artists + restrained muted Genre (non-genre views) + Source */}
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <ArtistLinks
              artist={track.artist}
              onSelectArtist={onSelectArtist}
              className="min-w-0 truncate text-xs text-[var(--text-secondary)]"
            />

            {!isGenreView && track.genre && (
              <>
                <span
                  aria-hidden="true"
                  className="hidden shrink-0 text-[11px] text-[var(--text-subdued)] @[420px]:inline"
                >
                  ·
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectGenre?.(track.genre!);
                  }}
                  className="hidden max-w-[140px] shrink-0 truncate text-[11px] font-medium text-[var(--text-subdued)] transition-colors hover:text-[var(--accent-text)] hover:underline @[420px]:inline"
                >
                  {track.genre}
                </button>
              </>
            )}

            {sourceLabel && (
              <>
                <span
                  aria-hidden="true"
                  className="hidden shrink-0 text-[11px] text-[var(--text-subdued)] @[480px]:inline"
                >
                  ·
                </span>
                <span className="hidden shrink-0 text-[11px] text-[var(--text-subdued)] @[480px]:inline">
                  {sourceLabel}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Album Column (tightened so Title dominates; truncates cleanly first) */}
      <div
        title={track.album}
        className="hidden min-w-0 truncate text-xs text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] @[640px]:block"
      >
        {track.album}
      </div>

      {/* Persistent Liked Heart Slot (zero wasted width at rest) */}
      <div className="hidden items-center justify-center @[480px]:flex">
        {onToggleLike && track.is_liked && (
          <Tooltip content="Remove from Liked Songs">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleLike(track.id);
              }}
              aria-label={`Unlike ${track.title}`}
              className={`rounded-full p-1 text-rose-500 transition-opacity hover:bg-rose-500/10 ${
                actionsPinnedOpen ? "opacity-0" : "group-hover:opacity-0"
              }`}
            >
              <Heart className="h-3.5 w-3.5 fill-current" />
            </button>
          </Tooltip>
        )}
      </div>

      {/* Compact Duration (cleanly gives way to floating hover action bar on desktop hover) */}
      <div
        className={`text-right text-xs tabular-nums text-[var(--text-secondary)] transition-opacity ${
          actionsPinnedOpen ? "@[480px]:opacity-0" : "@[480px]:group-hover:opacity-0"
        }`}
      >
        {formatTime(track.duration_sec)}
      </div>

      {/* Compact Mobile Action Menu (< 480px container width) */}
      <div className="relative flex justify-end @[480px]:hidden">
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
          <div className="absolute right-0 top-9 z-30 w-48 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 shadow-2xl">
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
            {onMoveTrackGenre && (
              <WrongGenrePopover
                track={track}
                genres={genres}
                onMoveTrackGenre={async (t, target) => {
                  onCloseMoreMenu();
                  await onMoveTrackGenre(t, target);
                }}
                variant="menu-item"
              />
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

      {/* Floating Right Hover Action Bar (@[480px]+) — zero horizontal space stolen from song titles */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`pointer-events-none absolute inset-y-1 right-2 hidden items-center gap-0.5 rounded-lg bg-[var(--bg-hover)] pl-3 pr-1 shadow-[-16px_0_16px_var(--bg-hover)] transition-opacity @[480px]:flex ${
          actionsPinnedOpen
            ? "pointer-events-auto opacity-100"
            : "opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
        }`}
      >
        {onMoveTrackGenre && (
          <WrongGenrePopover
            track={track}
            genres={genres}
            onMoveTrackGenre={onMoveTrackGenre}
            variant={isGenreView ? "text-pill" : "icon"}
            onOpenChange={setGenreMenuOpen}
            className={isGenreView ? "mr-1 opacity-100" : "opacity-100"}
          />
        )}

        {onToggleLike && (
          <Tooltip
            content={
              track.is_liked ? "Remove from Liked Songs" : "Save to Liked Songs"
            }
          >
            <button
              type="button"
              onClick={() => onToggleLike(track.id)}
              aria-label={
                track.is_liked
                  ? `Unlike ${track.title}`
                  : `Like ${track.title}`
              }
              className={`rounded-full p-1.5 transition-colors ${
                track.is_liked
                  ? "text-rose-500 hover:bg-rose-500/10"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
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
                className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-25"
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
                className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-25"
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
            className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <ListStart className="h-3.5 w-3.5" />
          </button>
        </Tooltip>

        <Tooltip content="Add to Queue">
          <button
            type="button"
            onClick={onAddQueue}
            aria-label={`Add ${track.title} to queue`}
            className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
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
              className={`rounded-full p-1.5 transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] ${
                plMenuOpen
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </Tooltip>

          {plMenuOpen && (
            <div className="absolute right-0 top-9 z-40 w-56 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 shadow-2xl">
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
            className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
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
              className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-red-500/15 hover:text-red-500"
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
              className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-red-500/15 hover:text-red-500"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
});

export function TrackList({
  tracks,
  playlists,
  genres = [],
  contextLabel = "All Tracks",
  activePlaylistId,
  isGenreView = false,
  stickyHeaderOffsetClass = "top-14",
  isScrolled = false,
  onSelectArtist,
  onSelectGenre,
  onMoveTrackGenre,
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
  const [contextMenu, setContextMenu] = useState<{
    track: Track;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
    };
  }, [contextMenu]);

  // Title gets dominant width (3.8fr) vs tightened Album (minmax(90px, 1fr)), compact # & Duration,
  // and hover actions float cleanly on the right without wasting resting horizontal width.
  const gridClass =
    "grid-cols-[28px_minmax(0,1fr)_44px_32px] @[480px]:grid-cols-[28px_minmax(0,1fr)_30px_44px] @[640px]:grid-cols-[28px_minmax(0,3.8fr)_minmax(90px,1fr)_30px_44px]";

  return (
    <div className="@container min-w-0">
      {/* Sticky Hairline Column Header */}
      <div
        className={`sticky ${stickyHeaderOffsetClass} z-10 -mx-4 mb-2 grid ${gridClass} items-center gap-3 border-b border-[var(--border-subtle)] px-6.5 py-2 text-xs font-semibold text-[var(--text-secondary)] transition-colors duration-200 sm:-mx-6 sm:px-8.5 ${
          isScrolled
            ? "bg-[var(--bg-glass-strong)] backdrop-blur-md"
            : "bg-transparent"
        }`}
      >
        <span className="text-center">#</span>
        <span>Title</span>
        <span className="hidden @[640px]:block">Album</span>
        <span className="hidden @[480px]:block" aria-hidden="true" />
        <span className="flex justify-end">
          <Clock3 className="h-3.5 w-3.5" />
        </span>
        <span className="sr-only @[480px]:hidden">Actions</span>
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
            genres={genres}
            activePlaylistId={activePlaylistId}
            isGenreView={isGenreView}
            gridClass={gridClass}
            plMenuOpen={playlistMenuTrackId === track.id}
            moreOpen={moreMenuTrackId === track.id}
            onPlay={() => playTrack(track, tracks, contextLabel)}
            onPlayNext={() => playNextInQueue(track)}
            onAddQueue={() => addToQueue(track)}
            onContextMenu={(e) => {
              e.preventDefault();
              setPlaylistMenuTrackId(null);
              setMoreMenuTrackId(null);
              const maxW =
                typeof window !== "undefined" ? window.innerWidth - 210 : e.clientX;
              const maxH =
                typeof window !== "undefined" ? window.innerHeight - 190 : e.clientY;
              setContextMenu({
                track,
                x: Math.max(8, Math.min(e.clientX, maxW)),
                y: Math.max(8, Math.min(e.clientY, maxH)),
              });
            }}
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
            onMoveTrackGenre={onMoveTrackGenre}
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

      {/* Right-Click Track Context Menu */}
      {contextMenu && (
        <div
          data-desktop-track-context-menu="true"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-[90] w-48 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] p-1.5 shadow-2xl"
        >
          <p className="truncate px-2.5 py-1 text-[11px] font-bold text-[var(--text-secondary)]">
            {contextMenu.track.title}
          </p>
          <button
            type="button"
            data-desktop-context-action="play-next"
            onClick={() => {
              const target = contextMenu.track;
              setContextMenu(null);
              playNextInQueue(target);
            }}
            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <ListStart className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            Play Next
          </button>
          <button
            type="button"
            data-desktop-context-action="add-to-queue"
            onClick={() => {
              const target = contextMenu.track;
              setContextMenu(null);
              addToQueue(target);
            }}
            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <ListPlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            Add to Queue
          </button>
          {onToggleLike && (
            <button
              type="button"
              onClick={() => {
                const target = contextMenu.track;
                setContextMenu(null);
                onToggleLike(target.id);
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Heart
                className={`h-3.5 w-3.5 ${
                  contextMenu.track.is_liked
                    ? "fill-rose-500 text-rose-500"
                    : "text-[var(--text-secondary)]"
                }`}
              />
              {contextMenu.track.is_liked ? "Remove Like" : "Like Song"}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.track;
              setContextMenu(null);
              onEditTrack(target);
            }}
            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Pencil className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            Edit metadata
          </button>
        </div>
      )}
    </div>
  );
}
