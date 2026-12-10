"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  ListPlus,
  ListStart,
  Loader2,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import type { GenreSummary, Job } from "@/types/studioflow";
import { formatTime } from "@/lib/format";
import { Tooltip } from "@/components/Tooltip";

interface GenresViewProps {
  genres: GenreSummary[];
  loading: boolean;
  searchQuery?: string;
  manualCorrectionCount?: number;
  aiClassifiedCount?: number;
  activeGenreJob?: Job | null;
  triggeringClassify?: boolean;
  onSelectGenre: (genreName: string) => void;
  onPlayGenre: (genreName: string) => void;
  onPlayNextGenre?: (genreName: string) => void;
  onAddGenreToQueue?: (genreName: string) => void;
  onAutoClassify: (force?: boolean) => void;
  onCreateGenre?: (name: string) => Promise<void>;
  onRenameGenre?: (genreId: string, newName: string) => Promise<void>;
  onDeleteGenre?: (genreId: string, genreName: string) => Promise<void>;
}

export function GenresView({
  genres,
  loading,
  searchQuery = "",
  manualCorrectionCount = 0,
  aiClassifiedCount = 0,
  activeGenreJob,
  triggeringClassify = false,
  onSelectGenre,
  onPlayGenre,
  onPlayNextGenre,
  onAddGenreToQueue,
  onAutoClassify,
  onCreateGenre,
  onRenameGenre,
  onDeleteGenre,
}: GenresViewProps) {
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [newGenreName, setNewGenreName] = useState("");
  const [creatingSubmitting, setCreatingSubmitting] = useState(false);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameSubmitting, setRenameSubmitting] = useState(false);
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

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return genres;
    return genres.filter((g) => g.name.toLowerCase().includes(q));
  }, [genres, searchQuery]);

  const busy = Boolean(activeGenreJob || triggeringClassify);
  const populatedCount = useMemo(
    () => genres.filter((g) => g.track_count > 0).length,
    [genres]
  );

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newGenreName.trim();
    if (!cleaned || !onCreateGenre || creatingSubmitting) return;
    setCreatingSubmitting(true);
    try {
      await onCreateGenre(cleaned);
      setNewGenreName("");
      setCreatingOpen(false);
    } finally {
      setCreatingSubmitting(false);
    }
  };

  const handleRenameSubmit = async (
    e: React.FormEvent,
    genreId: string,
    originalName: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const cleaned = renameValue.trim();
    if (!cleaned || !onRenameGenre || renameSubmitting) return;
    if (cleaned === originalName) {
      setRenamingId(null);
      return;
    }
    setRenameSubmitting(true);
    try {
      await onRenameGenre(genreId, cleaned);
      setRenamingId(null);
    } finally {
      setRenameSubmitting(false);
    }
  };

  return (
    <div className="@container px-5 pb-10 pt-6 sm:px-7 sm:pt-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Library
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-[-0.02em] text-[var(--text-primary)] sm:text-4xl">
            Genres &amp; Moods
          </h1>
          <p className="mt-1.5 text-sm tabular-nums text-[var(--text-secondary)]">
            {genres.length}{" "}
            {genres.length === 1 ? "active genre" : "active genres"}
            {populatedCount > 0 ? ` (${populatedCount} with songs)` : ""} · 100%
            offline AI
            {manualCorrectionCount > 0 ? (
              <span className="text-[var(--text-subdued)]">
                {" "}
                · Learning from {manualCorrectionCount} manual{" "}
                {manualCorrectionCount === 1 ? "edit" : "edits"}
              </span>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onCreateGenre && (
            <Tooltip content="Add a custom genre to your active list and offline AI classifier">
              <button
                type="button"
                onClick={() => setCreatingOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Genre</span>
              </button>
            </Tooltip>
          )}

          {aiClassifiedCount > 0 && (
            <Tooltip content="Re-evaluate AI-tagged tracks using your active genre list & manual corrections. Manually edited genres stay locked.">
              <button
                type="button"
                disabled={busy}
                onClick={() => onAutoClassify(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Re-classify AI</span>
              </button>
            </Tooltip>
          )}

          <Tooltip content="Classify untagged tracks offline using your active genre list & local AI (preserves manual edits)">
            <button
              type="button"
              disabled={busy}
              onClick={() => onAutoClassify(false)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 py-2 text-xs font-bold text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {activeGenreJob
                  ? `Classifying (${activeGenreJob.progress}%)...`
                  : "Auto-Classify Genres"}
              </span>
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Inline Custom Genre Creator */}
      {creatingOpen && onCreateGenre && (
        <form
          onSubmit={handleCreateSubmit}
          className="mb-5 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-card)]/90 px-4 py-3"
        >
          <Tag className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
          <input
            type="text"
            autoFocus
            maxLength={100}
            value={newGenreName}
            onChange={(e) => setNewGenreName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setCreatingOpen(false);
                setNewGenreName("");
              }
            }}
            placeholder="New genre name (e.g. J-Pop, 90s Ballad, Piano Solo)..."
            className="min-w-[200px] flex-1 select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-sm text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none focus:border-[var(--accent-text)]"
          />
          <button
            type="submit"
            disabled={!newGenreName.trim() || creatingSubmitting}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {creatingSubmitting ? "Adding..." : "Add Genre"}
          </button>
          <button
            type="button"
            onClick={() => {
              setCreatingOpen(false);
              setNewGenreName("");
            }}
            aria-label="Cancel creating genre"
            className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </form>
      )}

      {activeGenreJob && (
        <div className="mb-5 rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-glass-strong)] px-4 py-3">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-text)]" />
              {activeGenreJob.message || "Classifying library genres offline..."}
            </span>
            <span className="font-semibold tabular-nums text-[var(--text-secondary)]">
              {activeGenreJob.progress}%
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
            <div
              className="h-full rounded-full bg-[var(--accent-text)] transition-all duration-300"
              style={{ width: `${Math.max(4, activeGenreJob.progress)}%` }}
            />
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex h-44 items-center justify-center text-sm text-[var(--text-secondary)]">
          Loading genres...
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-8 text-center backdrop-blur-md">
          <Tag className="mb-3 h-10 w-10 text-[var(--text-subdued)]" />
          <h2 className="text-base font-bold text-[var(--text-primary)]">
            {searchQuery.trim()
              ? "No matching genres"
              : "No genres configured yet"}
          </h2>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
            {searchQuery.trim()
              ? "Try a different search keyword."
              : "Add a custom genre above or run Auto-Classify Genres to organize your library offline."}
          </p>
          {!searchQuery.trim() && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onAutoClassify(false)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 py-2 text-xs font-bold text-[var(--pill-primary-fg)] hover:opacity-90 disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Auto-Classify Library
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 @[520px]:grid-cols-2 @[880px]:grid-cols-3 @[1180px]:grid-cols-4">
          {filtered.map((genre) => {
            const isRenaming = Boolean(genre.id && renamingId === genre.id);
            const isEmpty = genre.track_count === 0;
            return (
              <div
                key={genre.id ?? genre.name}
                onClick={() => {
                  if (!isRenaming) onSelectGenre(genre.name);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (isRenaming) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectGenre(genre.name);
                  }
                }}
                className={`group relative flex cursor-pointer items-center gap-3.5 rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-card)]/75 p-3.5 transition-all hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/80 ${
                  isEmpty ? "opacity-75 hover:opacity-100" : ""
                }`}
              >
                <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <Tag
                    className={`h-5 w-5 transition-opacity ${
                      genre.track_count > 0 ? "group-hover:opacity-0" : ""
                    }`}
                  />
                  {genre.track_count > 0 && (
                    <Tooltip content={`Play ${genre.name}`}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlayGenre(genre.name);
                        }}
                        aria-label={`Play ${genre.name}`}
                        className="adaptive-accent absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100"
                      >
                        <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                      </button>
                    </Tooltip>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  {isRenaming && genre.id ? (
                    <form
                      onSubmit={(e) =>
                        void handleRenameSubmit(e, genre.id!, genre.name)
                      }
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center gap-1"
                    >
                      <input
                        type="text"
                        autoFocus
                        maxLength={100}
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setRenamingId(null);
                          }
                        }}
                        className="min-w-0 flex-1 select-text rounded-lg border border-[var(--accent-text)] bg-[var(--bg-panel)] px-2 py-1 text-xs font-semibold text-[var(--text-primary)] outline-none"
                      />
                      <button
                        type="submit"
                        disabled={!renameValue.trim() || renameSubmitting}
                        aria-label="Save genre name"
                        className="rounded-full p-1 text-[var(--accent-text)] hover:bg-[var(--bg-elevated)] disabled:opacity-40"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenamingId(null);
                        }}
                        aria-label="Cancel rename"
                        className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </form>
                  ) : (
                    <>
                      <p
                        title={genre.name}
                        className="truncate text-sm font-semibold text-[var(--text-primary)]"
                      >
                        {genre.name}
                      </p>
                      <p className="mt-0.5 truncate text-xs tabular-nums text-[var(--text-secondary)]">
                        {genre.track_count}{" "}
                        {genre.track_count === 1 ? "song" : "songs"}
                        {genre.total_duration_sec > 0
                          ? ` • ${formatTime(genre.total_duration_sec)}`
                          : ""}
                      </p>
                    </>
                  )}
                </div>

                {/* Genre Card Action Menu (Play Next, Add to Queue, Rename, Remove) */}
                {!isRenaming &&
                  ((genre.track_count > 0 &&
                    (onPlayNextGenre || onAddGenreToQueue)) ||
                    (genre.id && (onRenameGenre || onDeleteGenre))) && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="relative shrink-0"
                    >
                      <button
                        type="button"
                        data-desktop-genre-menu-btn={genre.name}
                        onClick={(e) => {
                          e.stopPropagation();
                          const k = genre.id ?? genre.name;
                          setMenuKey((prev) => (prev === k ? null : k));
                        }}
                        aria-label={`More actions for ${genre.name}`}
                        className={`rounded-full p-1.5 text-[var(--text-secondary)] transition-opacity hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] ${
                          menuKey === (genre.id ?? genre.name)
                            ? "opacity-100"
                            : "opacity-60 group-hover:opacity-100"
                        }`}
                      >
                        <MoreVertical className="h-3.5 w-3.5" />
                      </button>

                      {menuKey === (genre.id ?? genre.name) && (
                        <div
                          data-desktop-genre-menu={genre.name}
                          className="absolute right-0 top-8 z-30 w-44 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] p-1.5 text-left shadow-2xl"
                        >
                          {genre.track_count > 0 && onPlayNextGenre && (
                            <button
                              type="button"
                              data-desktop-menu-action="play-next"
                              onClick={() => {
                                setMenuKey(null);
                                onPlayNextGenre(genre.name);
                              }}
                              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              <ListStart className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                              Play Next
                            </button>
                          )}
                          {genre.track_count > 0 && onAddGenreToQueue && (
                            <button
                              type="button"
                              data-desktop-menu-action="add-to-queue"
                              onClick={() => {
                                setMenuKey(null);
                                onAddGenreToQueue(genre.name);
                              }}
                              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              <ListPlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                              Add to Queue
                            </button>
                          )}
                          {genre.id && onRenameGenre && (
                            <button
                              type="button"
                              onClick={() => {
                                setMenuKey(null);
                                setRenamingId(genre.id ?? null);
                                setRenameValue(genre.name);
                              }}
                              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              <Pencil className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                              Rename
                            </button>
                          )}
                          {genre.id && onDeleteGenre && genres.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setMenuKey(null);
                                void onDeleteGenre(genre.id!, genre.name);
                              }}
                              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-red-500 hover:bg-red-500/10"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remove
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
