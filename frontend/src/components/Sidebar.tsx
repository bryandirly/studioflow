"use client";

import React, { useState } from "react";
import {
  Check,
  Library,
  ListMusic,
  Music2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { ArtistSummary, Playlist } from "@/types/studioflow";
import { resolveApiUrl } from "@/lib/api";
import { getArtistInitials } from "@/components/ArtistsView";
import { Tooltip } from "@/components/Tooltip";

export type ActiveView =
  | { type: "library" }
  | { type: "artists" }
  | { type: "artist"; artistKey: string; artistName: string }
  | { type: "playlist"; playlistId: string }
  | { type: "settings" };

export type LibraryFilter =
  | "all"
  | "artists"
  | "playlists"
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
  totalTracks: number;
  collapsed: boolean;
  desktopWidth: number;
  isResizing: boolean;
  mobileOpen: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onCreatePlaylist: (name: string) => Promise<void>;
  onRenamePlaylist: (playlistId: string, name: string) => Promise<void>;
  onDeletePlaylist: (playlistId: string) => Promise<void>;
}

const PLAYLIST_GRADIENTS = [
  "from-[#28427B] to-[#121212]",
  "from-[#344879] to-[#1A2751]",
  "from-slate-600 to-slate-900",
  "from-[#1A2751] to-[#242424]",
  "from-zinc-700 to-neutral-900",
];

function getPlaylistGradient(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return PLAYLIST_GRADIENTS[Math.abs(hash) % PLAYLIST_GRADIENTS.length];
}

const FILTER_PILLS: Array<{ id: LibraryFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "artists", label: "Artists" },
  { id: "playlists", label: "Playlists" },
  { id: "upload", label: "Local" },
  { id: "youtube", label: "YouTube" },
  { id: "spotify", label: "Spotify" },
];

export function Sidebar({
  activeView,
  libraryFilter,
  onSelectView,
  onSelectFilter,
  playlists,
  artists,
  totalTracks,
  collapsed,
  desktopWidth,
  isResizing,
  mobileOpen,
  onToggleCollapse,
  onCloseMobile,
  onCreatePlaylist,
  onRenamePlaylist,
  onDeletePlaylist,
}: SidebarProps) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [busy, setBusy] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onCreatePlaylist(trimmed);
      setNewName("");
      setCreating(false);
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (e: React.FormEvent, playlistId: string) => {
    e.preventDefault();
    const trimmed = editName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onRenamePlaylist(playlistId, trimmed);
      setEditingId(null);
      setEditName("");
    } finally {
      setBusy(false);
    }
  };

  const renderPanelContent = (isCompact: boolean, isMobileDrawer: boolean) => {
    const showAllTracksItem =
      libraryFilter !== "playlists" && libraryFilter !== "artists";
    const showArtists = libraryFilter === "all" || libraryFilter === "artists";
    const showPlaylists =
      libraryFilter === "all" || libraryFilter === "playlists";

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
                onClick={() => {
                  onToggleCollapse();
                  setCreating(true);
                }}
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
                onClick={() => {
                  setCreating((prev) => !prev);
                  setNewName("");
                }}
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
                    } else if (
                      pill.id !== "playlists" &&
                      activeView.type !== "library"
                    ) {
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

        {/* Inline Playlist Creator */}
        {!isCompact && creating && (
          <form
            onSubmit={handleCreate}
            className="mx-3 mb-2 flex items-center gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2"
          >
            <input
              type="text"
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Playlist name..."
              className="min-w-0 flex-1 bg-transparent px-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none"
            />
            <Tooltip content="Save playlist">
              <button
                type="submit"
                disabled={busy || !newName.trim()}
                className="rounded-full bg-[var(--pill-primary-bg)] p-1 text-[var(--pill-primary-fg)] hover:opacity-90 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip content="Cancel">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          </form>
        )}

        {/* Scrollable Library Items */}
        <div className="mb-scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
          {/* Pinned All Tracks Item */}
          {showAllTracksItem && (
            <Tooltip
              content={isCompact ? `All Tracks (${totalTracks})` : ""}
              className="block w-full"
            >
              <button
                type="button"
                onClick={() => {
                  onSelectView({ type: "library" });
                  if (isMobileDrawer) onCloseMobile();
                }}
                className={`group flex w-full items-center rounded-xl p-2 text-left transition-colors ${
                  isCompact ? "justify-center" : "gap-3"
                } ${
                  activeView.type === "library"
                    ? "bg-[var(--bg-hover)]"
                    : "hover:bg-[var(--bg-elevated)]"
                }`}
              >
                <div className="marble-blue-accent flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#7185A8]/40 text-[#F2F4F8] shadow">
                  <Library className="h-5 w-5 stroke-[2.2]" />
                </div>
                {!isCompact && (
                  <div className="min-w-0 flex-1">
                    <p
                      className={`truncate text-sm font-semibold ${
                        activeView.type === "library"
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
          )}

          {/* Compact Mode Artists Directory Quick Shortcut */}
          {isCompact && (
            <Tooltip
              content={`Artists (${artists.length})`}
              className="block w-full"
            >
              <button
                type="button"
                onClick={() => onSelectView({ type: "artists" })}
                className={`flex w-full items-center justify-center rounded-xl p-2 transition-colors ${
                  activeView.type === "artists" || activeView.type === "artist"
                    ? "bg-[var(--bg-hover)] text-[var(--accent-text)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                }`}
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                  <Users className="h-5 w-5" />
                </div>
              </button>
            </Tooltip>
          )}

          {/* Artists List (Circular 44x44 Avatars) */}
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
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="marble-blue-accent flex h-full w-full items-center justify-center text-xs font-bold text-[#F2F4F8]">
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

          {/* Playlists */}
          {showPlaylists && (
            <div className="space-y-0.5 pt-1">
              {libraryFilter === "all" && !isCompact && (
                <div className="px-2.5 pb-1 pt-1.5">
                  <span className="text-xs font-medium text-[var(--text-subdued)]">
                    Playlists
                  </span>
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
                    onClick={() => setCreating(true)}
                    className="mt-3 rounded-full bg-[var(--pill-primary-bg)] px-4 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)] transition-transform hover:scale-105 hover:opacity-90"
                  >
                    Create playlist
                  </button>
                </div>
              ) : (
                playlists.map((pl) => {
                  const isActive =
                    activeView.type === "playlist" &&
                    activeView.playlistId === pl.id;
                  const grad = getPlaylistGradient(pl.id);

                  if (!isCompact && editingId === pl.id) {
                    return (
                      <form
                        key={pl.id}
                        onSubmit={(e) => handleRename(e, pl.id)}
                        className="flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] p-2"
                      >
                        <input
                          type="text"
                          autoFocus
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent-text)]"
                        />
                        <button
                          type="submit"
                          disabled={busy || !editName.trim()}
                          className="rounded-full bg-[var(--pill-primary-bg)] p-1 text-[var(--pill-primary-fg)]"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </form>
                    );
                  }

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
                          <div
                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-gradient-to-br ${grad} text-[#FFFFFF] shadow`}
                          >
                            {pl.track_count > 0 ? (
                              <ListMusic className="h-5 w-5" />
                            ) : (
                              <Music2 className="h-5 w-5 opacity-80" />
                            )}
                          </div>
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
                          <Tooltip content="Rename playlist">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(pl.id);
                                setEditName(pl.name);
                              }}
                              aria-label={`Rename ${pl.name}`}
                              className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          </Tooltip>
                          <Tooltip content="Delete playlist">
                            <button
                              type="button"
                              onClick={() => onDeletePlaylist(pl.id)}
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
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop / Tablet Persistent Floating Panel */}
      <aside
        style={{ width: collapsed ? 76 : desktopWidth }}
        className={`hidden h-full shrink-0 md:block ${
          isResizing ? "" : "transition-[width] duration-150"
        }`}
      >
        {renderPanelContent(collapsed, false)}
      </aside>

      {/* Mobile Slide-Out Library Drawer (< 768px) */}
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
}
