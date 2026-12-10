"use client";

import React, { useEffect, useState } from "react";
import { ListPlus, ListStart, MoreVertical, Play, Users } from "lucide-react";
import type { ArtistSummary } from "@/types/studioflow";
import { resolveApiUrl } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { Tooltip } from "@/components/Tooltip";

interface ArtistsViewProps {
  artists: ArtistSummary[];
  loading: boolean;
  searchQuery: string;
  onSelectArtist: (artist: ArtistSummary) => void;
  onPlayArtist: (artist: ArtistSummary) => void;
  onPlayNextArtist?: (artist: ArtistSummary) => void;
  onAddArtistToQueue?: (artist: ArtistSummary) => void;
}

export function getArtistInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function ArtistsView({
  artists,
  loading,
  searchQuery,
  onSelectArtist,
  onPlayArtist,
  onPlayNextArtist,
  onAddArtistToQueue,
}: ArtistsViewProps) {
  const [menuKey, setMenuKey] = useState<string | null>(null);

  useEffect(() => {
    if (!menuKey) return;
    const close = () => setMenuKey(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuKey(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuKey]);
  const filtered = searchQuery.trim()
    ? artists.filter((a) =>
        a.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
      )
    : artists;

  return (
    <div className="px-5 pb-10 pt-6 sm:px-7 sm:pt-8">
      {/* Studio Artists Directory Header */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)] backdrop-blur-md">
            <Users className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            Artists Directory
          </span>
          <h1 className="mt-2.5 text-3xl font-bold tracking-[-0.02em] text-[var(--text-primary)] sm:text-4xl">
            Artists
          </h1>
          <p className="mt-1 text-xs font-medium text-[var(--text-secondary)]">
            {filtered.length}{" "}
            {filtered.length === 1 ? "artist" : "artists"} organized from your
            offline library
          </p>
        </div>
      </div>

      {loading ? (
        <div className="flex h-44 items-center justify-center text-sm text-[var(--text-secondary)]">
          Loading artists...
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex h-52 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-6 text-center backdrop-blur-md">
          <Users className="mb-3 h-9 w-9 text-[var(--text-subdued)]" />
          <p className="text-base font-bold text-[var(--text-primary)]">
            {searchQuery.trim()
              ? "No artists match your search"
              : "No artists in your library yet"}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Upload local tracks or import URLs to automatically group songs by
            artist.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {filtered.map((artist) => {
            const cover = resolveApiUrl(artist.cover_url);
            return (
              <div
                key={artist.key}
                onClick={() => onSelectArtist(artist)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectArtist(artist);
                  }
                }}
                className="group relative flex cursor-pointer flex-col items-center rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-glass)] p-4 text-center backdrop-blur-md transition-all hover:border-[var(--accent-ring)] hover:bg-[var(--bg-hover)]/80"
              >
                {(onPlayNextArtist || onAddArtistToQueue) && (
                  <div
                    className="absolute right-2.5 top-2.5 z-20"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      data-desktop-artist-menu-btn={artist.name}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuKey((prev) =>
                          prev === artist.key ? null : artist.key
                        );
                      }}
                      aria-label={`More actions for ${artist.name}`}
                      className={`flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-elevated)]/90 text-[var(--text-secondary)] transition-opacity hover:bg-[var(--bg-card)] hover:text-[var(--text-primary)] ${
                        menuKey === artist.key
                          ? "opacity-100"
                          : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      }`}
                    >
                      <MoreVertical className="h-3.5 w-3.5" />
                    </button>

                    {menuKey === artist.key && (
                      <div
                        data-desktop-artist-menu={artist.name}
                        className="absolute right-0 top-8 z-30 w-44 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] p-1.5 text-left shadow-2xl"
                      >
                        {onPlayNextArtist && (
                          <button
                            type="button"
                            data-desktop-menu-action="play-next"
                            onClick={() => {
                              setMenuKey(null);
                              onPlayNextArtist(artist);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <ListStart className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                            Play Next
                          </button>
                        )}
                        {onAddArtistToQueue && (
                          <button
                            type="button"
                            data-desktop-menu-action="add-to-queue"
                            onClick={() => {
                              setMenuKey(null);
                              onAddArtistToQueue(artist);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <ListPlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                            Add to Queue
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="relative mb-3.5 aspect-square w-full max-w-[148px]">
                  <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[0_12px_28px_rgba(0,0,0,0.22)]">
                    {cover ? (
                      <img
                        src={cover}
                        alt={artist.name}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    ) : (
                      <div className="adaptive-accent flex h-full w-full items-center justify-center text-2xl font-bold tracking-tight">
                        {getArtistInitials(artist.name)}
                      </div>
                    )}
                  </div>

                  <Tooltip content={`Play all by ${artist.name}`}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlayArtist(artist);
                      }}
                      aria-label={`Play all tracks by ${artist.name}`}
                      className="adaptive-accent absolute bottom-1 right-1 flex h-10 w-10 translate-y-1 items-center justify-center rounded-full border border-[var(--accent-border)] opacity-0 shadow-lg transition-all group-hover:translate-y-0 group-hover:opacity-100 hover:scale-105"
                    >
                      <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                    </button>
                  </Tooltip>
                </div>

                <p className="w-full truncate text-sm font-bold tracking-[-0.01em] text-[var(--text-primary)]">
                  {artist.name}
                </p>
                <p className="mt-1 w-full truncate text-xs tabular-nums text-[var(--text-secondary)]">
                  {artist.track_count}{" "}
                  {artist.track_count === 1 ? "song" : "songs"}
                  {artist.total_duration_sec > 0 &&
                    ` • ${formatTime(artist.total_duration_sec)}`}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
