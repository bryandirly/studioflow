"use client";

import React from "react";
import {
  Heart,
  Library,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Tag,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { ArtistSummary, GenreSummary, Playlist } from "@/types/studioflow";
import { resolveApiUrl } from "@/lib/api";
import { getArtistInitials } from "@/components/ArtistsView";
import { PlaylistMosaicCover } from "@/components/PlaylistMosaicCover";
import { Tooltip } from "@/components/Tooltip";

export type ActiveView =
  | { type: "library" }
  | { type: "liked" }
  | { type: "artists" }
  | { type: "artist"; artistKey: string; artistName: string }
  | { type: "playlists" }
  | { type: "playlist"; playlistId: string }
  | { type: "genres" }
  | { type: "genre"; genreName: string }
  | { type: "settings" };

export type LibraryFilter =
  | "all"
  | "artists"
  | "playlists"
  | "genres"
  | "upload"
  | "youtube"
  | "spotify";

interface SidebarProps {
  activeView: ActiveView;
  libraryFilter: LibraryFilter;
  onSelectView: (view: ActiveView) => void;
  onSelectFilter: (filter: LibraryFilter) => void;
  playlists: Playlist[];
  artists: ArtistSummary[];
  genres: GenreSummary[];
  totalTracks: number;
  likedCount: number;
  collapsed: boolean;
  desktopWidth: number;
  isResizing: boolean;
  mobileOpen: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onOpenCreatePlaylist: () => void;
  onEditPlaylist: (playlist: Playlist) => void;
  onDeletePlaylist: (playlistId: string) => Promise<void>;
}

const FILTER_PILLS: Array<{ id: LibraryFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "artists", label: "Artists" },
  { id: "playlists", label: "Playlists" },
  { id: "genres", label: "Genres" },
  { id: "upload", label: "Local" },
  { id: "youtube", label: "YouTube" },
  { id: "spotify", label: "Spotify" },
];

export const Sidebar = React.memo(function Sidebar({
  activeView,
  libraryFilter,
  onSelectView,
  onSelectFilter,
  playlists,
  artists,
  genres,
  totalTracks,
  likedCount,
  collapsed,
  desktopWidth,
  isResizing,
  mobileOpen,
  onToggleCollapse,
  onCloseMobile,
  onOpenCreatePlaylist,
  onEditPlaylist,
  onDeletePlaylist,
}: SidebarProps) {
  const renderPanelContent = (isCompact: boolean, isMobileDrawer: boolean) => {
    const showPinnedItems =
      libraryFilter !== "playlists" &&
      libraryFilter !== "artists" &&
      libraryFilter !== "genres";
    const showArtists = libraryFilter === "all" || libraryFilter === "artists";
    const showPlaylists =
      libraryFilter === "all" || libraryFilter === "playlists";
    const showGenres = libraryFilter === "genres";

    return (
      <div className="marble-panel flex h-full flex-col overflow-hidden rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-panel)] shadow-[var(--panel-shadow)]">
        {/* Header */}
        <div
          className={`flex shrink-0 items-center ${
            isCompact
              ? "flex-col gap-2.5 px-2 py-3.5"
              : "justify-between px-4 pb-2 pt-3.5"
          }`}
        >
          <div className="flex items-center gap-2">
            <Tooltip
              content={
                isMobileDrawer
                  ? "Close Your Library"
                  : isCompact
                    ? "Expand Your Library"
                    : "Collapse Your Library"
              }
              side="bottom"
            >
              <button
                type="button"
                onClick={isMobileDrawer ? onCloseMobile : onToggleCollapse}
                aria-label={
                  isCompact ? "Expand Your Library" : "Collapse Your Library"
                }
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {isMobileDrawer ? (
                  <X className="h-4 w-4" />
                ) : isCompact ? (
                  <PanelLeftOpen className="h-5 w-5" />
                ) : (
                  <PanelLeftClose className="h-5 w-5" />
                )}
              </button>
            </Tooltip>
            {!isCompact && (
              <span className="text-sm font-bold tracking-[-0.02em] text-[var(--text-secondary)]">
                Your Library
              </span>
            )}
          </div>

          {isCompact ? (
            <Tooltip content="Create playlist" side="bottom">
              <button
                type="button"
                onClick={onOpenCreatePlaylist}
                aria-label="Create playlist"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Plus className="h-4 w-4" />
              </button>
            </Tooltip>
          ) : (
            <Tooltip content="Create playlist" side="bottom">
              <button
                type="button"
                onClick={onOpenCreatePlaylist}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-panel)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3.5 w-3.5" />
                Create
              </button>
            </Tooltip>
          )}
        </div>

        {/* Horizontal Filter Pills */}
        {!isCompact && (
          <div className="no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 pb-2.5 pt-1">
            {FILTER_PILLS.map((pill) => {
              const active = libraryFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => {
                    onSelectFilter(pill.id);
                    if (pill.id === "artists") {
                      if (
                        activeView.type !== "artists" &&
                        activeView.type !== "artist"
                      ) {
                        onSelectView({ type: "artists" });
                      }
                    } else if (pill.id === "playlists") {
                      if (
                        activeView.type !== "playlists" &&
                        activeView.type !== "playlist"
                      ) {
                        onSelectView({ type: "playlists" });
                      }
                    } else if (pill.id === "genres") {
                      if (
                        activeView.type !== "genres" &&
                        activeView.type !== "genre"
                      ) {
                        onSelectView({ type: "genres" });
                      }
                    } else if (activeView.type !== "library") {
                      onSelectView({ type: "library" });
                    }
                  }}
                  className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "bg-[var(--pill-primary-bg)] font-bold text-[var(--pill-primary-fg)]"
                      : "bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Scrollable Library Items */}
        <div className="mb-scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
          {/* Pinned All Tracks + Liked Songs */}
          {showPinnedItems && (
            <>
              <Tooltip
                content={isCompact ? `All Tracks (${totalTracks})` : ""}
                className="block w-full"
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectFilter("all");
                    onSelectView({ type: "library" });
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className={`group flex w-full items-center rounded-xl p-2 text-left transition-colors ${
                    isCompact ? "justify-center" : "gap-3"
                  } ${
                    activeView.type === "library" && libraryFilter === "all"
                      ? "bg-[var(--bg-hover)]"
                      : "hover:bg-[var(--bg-elevated)]"
                  }`}
                >
                  <div className="adaptive-accent flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-border)] shadow">
                    <Library className="h-5 w-5 stroke-[2.2]" />
                  </div>
                  {!isCompact && (
                    <div className="min-w-0 flex-1">
                      <p
                        className={`truncate text-sm font-semibold ${
                          activeView.type === "library" && libraryFilter === "all"
                            ? "text-[var(--accent-text)]"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        All Tracks
                      </p>
                      <p className="truncate text-xs tabular-nums text-[var(--text-secondary)]">
                        Library • {totalTracks}{" "}
                        {totalTracks === 1 ? "song" : "songs"}
                      </p>
                    </div>
                  )}
                </button>
              </Tooltip>

              <Tooltip
                content={isCompact ? `Liked Songs (${likedCount})` : ""}
                className="block w-full"
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectView({ type: "liked" });
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className={`group flex w-full items-center rounded-xl p-2 text-left transition-colors ${
                    isCompact ? "justify-center" : "gap-3"
                  } ${
                    activeView.type === "liked"
                      ? "bg-[var(--bg-hover)]"
                      : "hover:bg-[var(--bg-elevated)]"
                  }`}
                >
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rose-400/30 bg-gradient-to-br from-rose-500/85 to-rose-900/90 text-white shadow">
                    <Heart className="h-5 w-5 fill-current" />
                  </div>
                  {!isCompact && (
                    <div className="min-w-0 flex-1">
                      <p
                        className={`truncate text-sm font-semibold ${
                          activeView.type === "liked"
                            ? "text-[var(--accent-text)]"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        Liked Songs
                      </p>
                      <p className="truncate text-xs tabular-nums text-[var(--text-secondary)]">
                        Favorites • {likedCount}{" "}
                        {likedCount === 1 ? "song" : "songs"}
                      </p>
                    </div>
                  )}
                </button>
              </Tooltip>
            </>
          )}

          {/* Compact Mode Quick Shortcuts (Artists & Genres) */}
          {isCompact && (
            <>
              <Tooltip
                content={`Artists (${artists.length})`}
                className="block w-full"
              >
                <button
                  type="button"
                  onClick={() => onSelectView({ type: "artists" })}
                  className={`flex w-full items-center justify-center rounded-xl p-2 transition-colors ${
                    activeView.type === "artists" ||
                    activeView.type === "artist"
                      ? "bg-[var(--bg-hover)] text-[var(--accent-text)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                    <Users className="h-5 w-5" />
                  </div>
                </button>
              </Tooltip>

              <Tooltip
                content={`Genres (${genres.length})`}
                className="block w-full"
              >
                <button
                  type="button"
                  onClick={() => onSelectView({ type: "genres" })}
                  className={`flex w-full items-center justify-center rounded-xl p-2 transition-colors ${
                    activeView.type === "genres" || activeView.type === "genre"
                      ? "bg-[var(--bg-hover)] text-[var(--accent-text)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                    <Tag className="h-4 w-4" />
                  </div>
                </button>
              </Tooltip>
            </>
          )}

          {/* Genres List (when Genres filter pill active) */}
          {showGenres && !isCompact && (
            <div className="space-y-0.5 pt-1">
              <div className="flex items-center justify-between px-2.5 pb-1 pt-1">
                <span className="text-xs font-medium text-[var(--text-subdued)]">
                  Genres &amp; Moods
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onSelectView({ type: "genres" });
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--accent-text)]"
                >
                  View all
                </button>
              </div>
              {genres.length === 0 ? (
                <div className="mt-2 rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-elevated)] p-4 text-center">
                  <Tag className="mx-auto mb-2 h-6 w-6 text-[var(--text-subdued)]" />
                  <p className="text-xs font-bold text-[var(--text-primary)]">
                    No genres yet
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    Open Genres to auto-classify your library offline.
                  </p>
                </div>
              ) : (
                genres.map((genre) => {
                  const isActive =
                    activeView.type === "genre" &&
                    activeView.genreName.toLowerCase() ===
                      genre.name.toLowerCase();
                  return (
                    <button
                      key={genre.name}
                      type="button"
                      onClick={() => {
                        onSelectView({
                          type: "genre",
                          genreName: genre.name,
                        });
                        if (isMobileDrawer) onCloseMobile();
                      }}
                      className={`group flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors ${
                        isActive
                          ? "bg-[var(--bg-hover)]"
                          : "hover:bg-[var(--bg-elevated)]"
                      }`}
                    >
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                        <Tag className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p
                          className={`truncate text-sm font-semibold ${
                            isActive
                              ? "text-[var(--accent-text)]"
                              : "text-[var(--text-primary)]"
                          }`}
                        >
                          {genre.name}
                        </p>
                        <p className="truncate text-xs tabular-nums text-[var(--text-secondary)]">
                          {genre.track_count}{" "}
                          {genre.track_count === 1 ? "song" : "songs"}
                        </p>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* Playlists */}
          {showPlaylists && (
            <div className="space-y-0.5 pt-1">
              {!isCompact && (
                <div className="flex items-center justify-between px-2.5 pb-1 pt-1.5">
                  <span className="text-xs font-medium text-[var(--text-subdued)]">
                    Playlists
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectView({ type: "playlists" });
                      if (isMobileDrawer) onCloseMobile();
                    }}
                    className="text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--accent-text)]"
                  >
                    View all
                  </button>
                </div>
              )}

              {playlists.length === 0 && !isCompact ? (
                <div className="mt-1 rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-elevated)] p-4">
                  <p className="text-sm font-bold text-[var(--text-primary)]">
                    Create your first playlist
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Organize practice sets, songs, and rehearsal tracks offline.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenCreatePlaylist}
                    className="mt-3 rounded-full bg-[var(--pill-primary-bg)] px-4 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90"
                  >
                    Create playlist
                  </button>
                </div>
              ) : (
                playlists.map((pl) => {
                  const isActive =
                    activeView.type === "playlist" &&
                    activeView.playlistId === pl.id;

                  return (
                    <div
                      key={pl.id}
                      className={`group flex items-center rounded-xl p-2 transition-colors ${
                        isCompact ? "justify-center" : "justify-between gap-2"
                      } ${
                        isActive
                          ? "bg-[var(--bg-hover)]"
                          : "hover:bg-[var(--bg-elevated)]"
                      }`}
                    >
                      <Tooltip
                        content={
                          isCompact ? `${pl.name} (${pl.track_count})` : ""
                        }
                        className="flex min-w-0 flex-1"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectView({
                              type: "playlist",
                              playlistId: pl.id,
                            });
                            if (isMobileDrawer) onCloseMobile();
                          }}
                          className={`flex min-w-0 flex-1 items-center text-left ${
                            isCompact ? "justify-center" : "gap-3"
                          }`}
                        >
                          <PlaylistMosaicCover
                            coverUrls={pl.cover_urls ?? []}
                            playlistId={pl.id}
                            name={pl.name}
                            trackCount={pl.track_count}
                            className="h-11 w-11 rounded-xl shadow"
                          />
                          {!isCompact && (
                            <div className="min-w-0 flex-1">
                              <p
                                className={`truncate text-sm font-semibold ${
                                  isActive
                                    ? "text-[var(--accent-text)]"
                                    : "text-[var(--text-primary)]"
                                }`}
                              >
                                {pl.name}
                              </p>
                              <p className="truncate text-xs tabular-nums text-[var(--text-secondary)]">
                                Playlist • {pl.track_count}{" "}
                                {pl.track_count === 1 ? "song" : "songs"}
                              </p>
                            </div>
                          )}
                        </button>
                      </Tooltip>

                      {!isCompact && (
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                          <Tooltip content="Edit playlist">
                            <button
                              type="button"
                              onClick={() => onEditPlaylist(pl)}
                              aria-label={`Edit ${pl.name}`}
                              className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          </Tooltip>
                          <Tooltip content="Delete playlist">
                            <button
                              type="button"
                              onClick={() => void onDeletePlaylist(pl.id)}
                              aria-label={`Delete ${pl.name}`}
                              className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-red-500/15 hover:text-red-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </Tooltip>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Artists List (Individual Split Artists with Circular 44x44 Avatars) */}
          {showArtists && artists.length > 0 && !isCompact && (
            <div className="space-y-0.5 pt-1">
              {libraryFilter === "all" && (
                <div className="flex items-center justify-between px-2.5 pb-1 pt-1.5">
                  <span className="text-xs font-medium text-[var(--text-subdued)]">
                    Artists
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectView({ type: "artists" });
                      if (isMobileDrawer) onCloseMobile();
                    }}
                    className="text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--accent-text)]"
                  >
                    View all
                  </button>
                </div>
              )}

              {artists.map((artist) => {
                const isActive =
                  activeView.type === "artist" &&
                  activeView.artistKey === artist.key;
                const cover = resolveApiUrl(artist.cover_url);
                return (
                  <button
                    key={artist.key}
                    type="button"
                    onClick={() => {
                      onSelectView({
                        type: "artist",
                        artistKey: artist.key,
                        artistName: artist.name,
                      });
                      if (isMobileDrawer) onCloseMobile();
                    }}
                    className={`group flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors ${
                      isActive
                        ? "bg-[var(--bg-hover)]"
                        : "hover:bg-[var(--bg-elevated)]"
                    }`}
                  >
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-xs">
                      {cover ? (
                        <img
                          src={cover}
                          alt={artist.name}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="adaptive-accent flex h-full w-full items-center justify-center text-xs font-bold">
                          {getArtistInitials(artist.name)}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className={`truncate text-sm font-semibold ${
                          isActive
                            ? "text-[var(--accent-text)]"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        {artist.name}
                      </p>
                      <p className="truncate text-xs tabular-nums text-[var(--text-secondary)]">
                        Artist • {artist.track_count}{" "}
                        {artist.track_count === 1 ? "song" : "songs"}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {libraryFilter === "artists" && artists.length === 0 && !isCompact && (
            <div className="mt-2 rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-elevated)] p-4 text-center">
              <Users className="mx-auto mb-2 h-6 w-6 text-[var(--text-subdued)]" />
              <p className="text-xs font-bold text-[var(--text-primary)]">
                No artists yet
              </p>
              <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                Songs you upload or import will appear grouped by artist here.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <aside
        style={{ width: collapsed ? 76 : desktopWidth }}
        className={`hidden h-full shrink-0 md:block ${
          isResizing ? "" : "transition-[width] duration-150"
        }`}
      >
        {renderPanelContent(collapsed, false)}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-[var(--bg-overlay)] backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <aside className="relative z-10 h-full w-[288px] max-w-[85vw] p-2">
            {renderPanelContent(false, true)}
          </aside>
        </div>
      )}
    </>
  );
});
