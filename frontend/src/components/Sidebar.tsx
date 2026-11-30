"use client";

import React, { useState } from "react";
import {
  Disc3,
  Library,
  ListMusic,
  Moon,
  Pencil,
  Plus,
  Settings,
  Sun,
  Trash2,
  Check,
  X,
} from "lucide-react";
import type { Playlist } from "@/types/studioflow";
import { useTheme } from "@/context/ThemeContext";

export type ActiveView =
  | { type: "library" }
  | { type: "playlist"; playlistId: string }
  | { type: "settings" };

interface SidebarProps {
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  playlists: Playlist[];
  totalTracks: number;
  onCreatePlaylist: (name: string) => Promise<void>;
  onRenamePlaylist: (playlistId: string, name: string) => Promise<void>;
  onDeletePlaylist: (playlistId: string) => Promise<void>;
}

export function Sidebar({
  activeView,
  onSelectView,
  playlists,
  totalTracks,
  onCreatePlaylist,
  onRenamePlaylist,
  onDeletePlaylist,
}: SidebarProps) {
  const { theme, toggleTheme } = useTheme();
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

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-zinc-200 bg-zinc-50/80 dark:border-zinc-800 dark:bg-zinc-950">
      {/* Brand header */}
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
            <Disc3 className="h-4 w-4" />
          </div>
          <div>
            <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              StudioFlow
            </span>
            <p className="text-[11px] leading-none text-zinc-500 dark:text-zinc-400">
              Offline Studio
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
          aria-label="Toggle color theme"
          className="rounded-md p-1.5 text-zinc-600 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </div>

      {/* Primary navigation */}
      <nav className="space-y-0.5 p-2.5">
        <button
          type="button"
          onClick={() => onSelectView({ type: "library" })}
          className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-sm font-medium transition-colors ${
            activeView.type === "library"
              ? "bg-zinc-200/80 text-zinc-950 dark:bg-zinc-800 dark:text-zinc-50"
              : "text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Library className="h-4 w-4" />
            Library
          </span>
          <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
            {totalTracks}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onSelectView({ type: "settings" })}
          className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors ${
            activeView.type === "settings"
              ? "bg-zinc-200/80 text-zinc-950 dark:bg-zinc-800 dark:text-zinc-50"
              : "text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
          }`}
        >
          <Settings className="h-4 w-4" />
          Settings
        </button>
      </nav>

      {/* Playlists section */}
      <div className="flex min-h-0 flex-1 flex-col border-t border-zinc-200 px-2.5 pt-3 dark:border-zinc-800">
        <div className="mb-1.5 flex items-center justify-between px-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Playlists
          </span>
          <button
            type="button"
            onClick={() => {
              setCreating((prev) => !prev);
              setNewName("");
            }}
            title="Create new playlist"
            aria-label="Create new playlist"
            className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {creating && (
          <form onSubmit={handleCreate} className="mb-2 flex items-center gap-1 px-1">
            <input
              type="text"
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Playlist name..."
              className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
            <button
              type="submit"
              disabled={busy || !newName.trim()}
              title="Save playlist"
              className="rounded p-1 text-emerald-600 hover:bg-zinc-200 disabled:opacity-40 dark:text-emerald-400 dark:hover:bg-zinc-800"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setCreating(false)}
              title="Cancel"
              className="rounded p-1 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        )}

        <div className="flex-1 space-y-0.5 overflow-y-auto pb-4">
          {playlists.length === 0 ? (
            <p className="px-2 py-2 text-xs text-zinc-500 dark:text-zinc-500">
              No playlists yet. Click + to create one.
            </p>
          ) : (
            playlists.map((pl) => {
              const isActive =
                activeView.type === "playlist" && activeView.playlistId === pl.id;

              if (editingId === pl.id) {
                return (
                  <form
                    key={pl.id}
                    onSubmit={(e) => handleRename(e, pl.id)}
                    className="flex items-center gap-1 px-1 py-0.5"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full rounded border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                    <button
                      type="submit"
                      disabled={busy || !editName.trim()}
                      className="rounded p-1 text-emerald-600 hover:bg-zinc-200 dark:text-emerald-400 dark:hover:bg-zinc-800"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded p-1 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                );
              }

              return (
                <div
                  key={pl.id}
                  className={`group flex items-center justify-between rounded-md px-2.5 py-1.5 text-sm transition-colors ${
                    isActive
                      ? "bg-zinc-200/80 text-zinc-950 dark:bg-zinc-800 dark:text-zinc-50"
                      : "text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectView({ type: "playlist", playlistId: pl.id })}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <ListMusic className="h-3.5 w-3.5 shrink-0 opacity-75" />
                    <span className="truncate font-medium">{pl.name}</span>
                  </button>

                  <div className="ml-1 flex shrink-0 items-center gap-0.5">
                    <span className="text-xs tabular-nums text-zinc-500 group-hover:hidden dark:text-zinc-400">
                      {pl.track_count}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(pl.id);
                        setEditName(pl.name);
                      }}
                      title="Rename playlist"
                      className="hidden rounded p-1 text-zinc-500 hover:bg-zinc-300/60 hover:text-zinc-900 group-hover:inline-flex dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeletePlaylist(pl.id)}
                      title="Delete playlist"
                      className="hidden rounded p-1 text-zinc-500 hover:bg-red-100 hover:text-red-600 group-hover:inline-flex dark:hover:bg-red-950/60 dark:hover:text-red-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Shortcuts quick reference */}
      <div className="border-t border-zinc-200 px-3.5 py-2.5 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
        <div className="flex items-center justify-between">
          <span>Play / Pause</span>
          <kbd className="rounded border border-zinc-300 px-1.5 py-0.5 font-mono text-[10px] dark:border-zinc-700">
            Space
          </kbd>
        </div>
        <div className="mt-1 flex items-center justify-between">
          <span>Seek ±5s</span>
          <kbd className="rounded border border-zinc-300 px-1.5 py-0.5 font-mono text-[10px] dark:border-zinc-700">
            ← / →
          </kbd>
        </div>
        <div className="mt-1 flex items-center justify-between">
          <span>Toggle A-B Loop</span>
          <kbd className="rounded border border-zinc-300 px-1.5 py-0.5 font-mono text-[10px] dark:border-zinc-700">
            L
          </kbd>
        </div>
      </div>
    </aside>
  );
}
