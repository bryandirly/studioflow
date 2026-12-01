"use client";

import React, { useMemo } from "react";
import { Loader2, Play, RefreshCw, Sparkles, Tag } from "lucide-react";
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
  onAutoClassify: (force?: boolean) => void;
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
  onAutoClassify,
}: GenresViewProps) {
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return genres;
    return genres.filter((g) => g.name.toLowerCase().includes(q));
  }, [genres, searchQuery]);

  const busy = Boolean(activeGenreJob || triggeringClassify);

  return (
    <div className="px-5 pb-10 pt-6 sm:px-7 sm:pt-8">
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
            {genres.length === 1 ? "category" : "categories"} · 100% offline AI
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
          {aiClassifiedCount > 0 && (
            <Tooltip content="Re-evaluate AI-tagged tracks using your manual corrections. Manually edited genres stay locked.">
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

          <Tooltip content="Classify untagged tracks offline using local AI audio & context analysis (preserves manual edits)">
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
              : "No genres assigned yet"}
          </h2>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
            {searchQuery.trim()
              ? "Try a different search keyword."
              : "Run Auto-Classify Genres to organize your library offline across 15 curated categories — from R&B / Soul and Worship / Praise to K-Drama OST and Heartbreak / Sad."}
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
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((genre) => (
            <div
              key={genre.name}
              onClick={() => onSelectGenre(genre.name)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectGenre(genre.name);
                }
              }}
              className="group relative flex cursor-pointer items-center gap-3.5 rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-card)]/75 p-3.5 transition-all hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/80"
            >
              <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                <Tag className="h-5 w-5 transition-opacity group-hover:opacity-0" />
                <Tooltip content={`Play ${genre.name}`}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlayGenre(genre.name);
                    }}
                    aria-label={`Play ${genre.name}`}
                    className="marble-blue-accent absolute inset-0 flex items-center justify-center text-[#F2F4F8] opacity-0 transition-opacity group-hover:opacity-100"
                  >
                    <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                  </button>
                </Tooltip>
              </div>

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                  {genre.name}
                </p>
                <p className="mt-0.5 truncate text-xs tabular-nums text-[var(--text-secondary)]">
                  {genre.track_count}{" "}
                  {genre.track_count === 1 ? "song" : "songs"}
                  {genre.total_duration_sec > 0
                    ? ` • ${formatTime(genre.total_duration_sec)}`
                    : ""}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
