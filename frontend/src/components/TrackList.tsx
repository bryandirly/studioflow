"use client";

import React, { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ListPlus,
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

interface TrackListProps {
  tracks: Track[];
  playlists: Playlist[];
  activePlaylistId?: string;
  onEditTrack: (track: Track) => void;
  onDeleteTrack: (track: Track) => Promise<void>;
  onAddToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  onRemoveFromPlaylist?: (trackId: string) => Promise<void>;
  onMoveTrack?: (index: number, direction: "up" | "down") => Promise<void>;
}

export function TrackList({
  tracks,
  playlists,
  activePlaylistId,
  onEditTrack,
  onDeleteTrack,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onMoveTrack,
}: TrackListProps) {
  const { currentTrack, isPlaying, playTrack, addToQueue } = usePlayer();
  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(null);

  return (
    <div className="overflow-visible rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/40">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-zinc-200 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            <th className="w-12 py-2.5 pl-4 pr-2">#</th>
            <th className="py-2.5 pr-4">Title</th>
            <th className="hidden py-2.5 pr-4 md:table-cell">Album</th>
            <th className="w-20 py-2.5 pr-4 text-right">Time</th>
            <th className="w-44 py-2.5 pl-2 pr-4 text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
          {tracks.map((track, idx) => {
            const isCurrent = currentTrack?.id === track.id;
            const cover = getCoverUrl(track);
            const menuOpen = playlistMenuTrackId === track.id;

            return (
              <tr
                key={track.id}
                onDoubleClick={() => playTrack(track, tracks)}
                className={`group transition-colors ${
                  isCurrent
                    ? "bg-blue-50/70 dark:bg-blue-950/30"
                    : "hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
                }`}
              >
                <td className="py-2.5 pl-4 pr-2">
                  <button
                    type="button"
                    onClick={() => playTrack(track, tracks)}
                    aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      isCurrent
                        ? "bg-blue-600 text-white dark:bg-blue-500"
                        : "text-zinc-500 hover:bg-zinc-200/80 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                    }`}
                  >
                    {isCurrent && isPlaying ? (
                      <Pause className="h-3.5 w-3.5 fill-current" />
                    ) : (
                      <Play className="h-3.5 w-3.5 translate-x-[0.5px] fill-current" />
                    )}
                  </button>
                </td>

                <td className="py-2.5 pr-4">
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-800">
                      {cover ? (
                        <img
                          src={cover}
                          alt={`${track.title} cover`}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Music className="h-4 w-4 text-zinc-400" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p
                        className={`truncate font-medium ${
                          isCurrent
                            ? "text-blue-700 dark:text-blue-400"
                            : "text-zinc-900 dark:text-zinc-100"
                        }`}
                      >
                        {track.title}
                      </p>
                      <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {track.artist}
                      </p>
                    </div>
                  </div>
                </td>

                <td className="hidden max-w-[200px] truncate py-2.5 pr-4 text-xs text-zinc-500 md:table-cell dark:text-zinc-400">
                  {track.album}
                </td>

                <td className="py-2.5 pr-4 text-right font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                  {formatTime(track.duration_sec)}
                </td>

                <td className="relative py-2.5 pl-2 pr-4">
                  <div className="flex items-center justify-end gap-0.5">
                    {activePlaylistId && onMoveTrack && (
                      <>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => onMoveTrack(idx, "up")}
                          title="Move up"
                          className="rounded p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === tracks.length - 1}
                          onClick={() => onMoveTrack(idx, "down")}
                          title="Move down"
                          className="rounded p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => addToQueue(track)}
                      title="Add to queue"
                      className="rounded p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                    >
                      <ListPlus className="h-3.5 w-3.5" />
                    </button>

                    <div className="relative">
                      <button
                        type="button"
                        onClick={() =>
                          setPlaylistMenuTrackId(menuOpen ? null : track.id)
                        }
                        title="Add to playlist"
                        className="rounded p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>

                      {menuOpen && (
                        <div className="absolute right-0 top-8 z-30 w-48 rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                          <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                            <span>Add to Playlist</span>
                            <button
                              type="button"
                              onClick={() => setPlaylistMenuTrackId(null)}
                              className="rounded p-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                          {playlists.length === 0 ? (
                            <p className="px-2 py-2 text-xs text-zinc-500 dark:text-zinc-400">
                              Create a playlist in the sidebar first.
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
                                className="block w-full truncate rounded-md px-2 py-1.5 text-left text-xs text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                              >
                                {pl.name}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onEditTrack(track)}
                      title="Edit metadata"
                      className="rounded p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>

                    {activePlaylistId && onRemoveFromPlaylist ? (
                      <button
                        type="button"
                        onClick={() => onRemoveFromPlaylist(track.id)}
                        title="Remove from playlist"
                        className="rounded p-1.5 text-zinc-500 hover:bg-red-100 hover:text-red-600 dark:text-zinc-400 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onDeleteTrack(track)}
                        title="Delete track"
                        className="rounded p-1.5 text-zinc-500 hover:bg-red-100 hover:text-red-600 dark:text-zinc-400 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
