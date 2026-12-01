"use client";

import React, { useMemo } from "react";
import { ListMusic, Pencil, Play, Plus, Trash2 } from "lucide-react";
import type { Playlist } from "@/types/studioflow";
import { formatTime } from "@/lib/format";
import { PlaylistMosaicCover } from "@/components/PlaylistMosaicCover";
import { Tooltip } from "@/components/Tooltip";

interface PlaylistsViewProps {
  playlists: Playlist[];
  searchQuery?: string;
  onSelectPlaylist: (playlistId: string) => void;
  onPlayPlaylist: (playlist: Playlist) => void;
  onCreatePlaylist: () => void;
  onEditPlaylist: (playlist: Playlist) => void;
  onDeletePlaylist: (playlistId: string) => void;
}

export function PlaylistsView({
  playlists,
  searchQuery = "",
  onSelectPlaylist,
  onPlayPlaylist,
  onCreatePlaylist,
  onEditPlaylist,
  onDeletePlaylist,
}: PlaylistsViewProps) {
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return playlists;
    return playlists.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.description ?? "").toLowerCase().includes(q)
    );
  }, [playlists, searchQuery]);

  return (
    <div className="px-5 pb-10 pt-6 sm:px-7 sm:pt-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Library
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-[-0.02em] text-[var(--text-primary)] sm:text-4xl">
            Playlists
          </h1>
          <p className="mt-1.5 text-sm tabular-nums text-[var(--text-secondary)]">
            {playlists.length}{" "}
            {playlists.length === 1 ? "playlist" : "playlists"} stored locally
          </p>
        </div>

        <button
          type="button"
          onClick={onCreatePlaylist}
          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 py-2 text-xs font-bold text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90"
        >
          <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
          New Playlist
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-8 text-center backdrop-blur-md">
          <ListMusic className="mb-3 h-10 w-10 text-[var(--text-subdued)]" />
          <h2 className="text-base font-bold text-[var(--text-primary)]">
            {searchQuery.trim() ? "No matching playlists" : "No playlists yet"}
          </h2>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">
            {searchQuery.trim()
              ? "Try a different search term to find your playlist."
              : "Create a custom setlist or paste a YouTube / Spotify playlist link in Import URL to build one automatically."}
          </p>
          {!searchQuery.trim() && (
            <button
              type="button"
              onClick={onCreatePlaylist}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 py-2 text-xs font-bold text-[var(--pill-primary-fg)] hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
              Create Playlist
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {filtered.map((pl) => (
            <div
              key={pl.id}
              onClick={() => onSelectPlaylist(pl.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectPlaylist(pl.id);
                }
              }}
              className="group relative flex cursor-pointer flex-col rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-card)]/70 p-3.5 transition-all hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/80"
            >
              <div className="relative aspect-square w-full overflow-hidden rounded-xl shadow-sm">
                <PlaylistMosaicCover
                  coverUrls={pl.cover_urls ?? []}
                  playlistId={pl.id}
                  name={pl.name}
                  trackCount={pl.track_count}
                  className="h-full w-full rounded-xl"
                  iconClassName="h-10 w-10"
                />
                {pl.track_count > 0 && (
                  <Tooltip content={`Play ${pl.name}`}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlayPlaylist(pl);
                      }}
                      aria-label={`Play ${pl.name}`}
                      className="marble-blue-accent absolute bottom-2.5 right-2.5 flex h-10 w-10 translate-y-1.5 items-center justify-center rounded-full border border-[#7185A8]/45 text-[#F2F4F8] opacity-0 shadow-lg transition-all duration-150 hover:scale-105 group-hover:translate-y-0 group-hover:opacity-100"
                    >
                      <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                    </button>
                  </Tooltip>
                )}
              </div>

              <div className="mt-3 flex min-w-0 items-start justify-between gap-1.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {pl.name}
                  </p>
                  <p className="mt-0.5 truncate text-xs tabular-nums text-[var(--text-secondary)]">
                    {pl.track_count} {pl.track_count === 1 ? "song" : "songs"}
                    {pl.total_duration_sec > 0
                      ? ` • ${formatTime(pl.total_duration_sec)}`
                      : ""}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                  <Tooltip content="Edit playlist">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditPlaylist(pl);
                      }}
                      aria-label={`Edit ${pl.name}`}
                      className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                  <Tooltip content="Delete playlist">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeletePlaylist(pl.id);
                      }}
                      aria-label={`Delete ${pl.name}`}
                      className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-red-500/15 hover:text-red-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                </div>
              </div>

              {pl.description && (
                <p className="mt-1 line-clamp-1 text-[11px] text-[var(--text-subdued)]">
                  {pl.description}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
