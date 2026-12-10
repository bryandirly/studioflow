"use client";

import React, { useMemo } from "react";
import {
  Clock3,
  ListPlus,
  ListStart,
  Music2,
  Play,
  Shuffle,
  WifiOff,
} from "lucide-react";
import type { MobileTrack } from "@/lib/mobile/types";
import { formatCollectionDuration } from "@/lib/format";
import { MobileCoverArt } from "@/components/mobile/MobileCoverArt";

export type MobileCollectionCategory = "ARTIST" | "GENRE" | "PLAYLIST";

interface MobileCollectionHeaderProps {
  category: MobileCollectionCategory;
  title: string;
  description?: string | null;
  tracks: MobileTrack[];
  coverUrls: Record<string, string>;
  accentRgb: string;
  isLight: boolean;
  onPlayAll: () => void;
  onShuffle: () => void;
  onPlayNext: () => void;
  onAddToQueue: () => void;
}

function getFallbackInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function MobileCollectionHeader({
  category,
  title,
  description,
  tracks,
  coverUrls,
  accentRgb,
  isLight,
  onPlayAll,
  onShuffle,
  onPlayNext,
  onAddToQueue,
}: MobileCollectionHeaderProps) {
  const distinctCovers = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const t of tracks) {
      const url = coverUrls[t.id];
      if (url && !seen.has(url)) {
        seen.add(url);
        list.push(url);
        if (list.length >= 4) break;
      }
    }
    return list;
  }, [tracks, coverUrls]);

  const totalDurationSec = useMemo(
    () => tracks.reduce((sum, t) => sum + (Number(t.duration_sec) || 0), 0),
    [tracks]
  );

  const downloadedCount = useMemo(
    () => tracks.filter((t) => Boolean(t.is_downloaded)).length,
    [tracks]
  );

  const isFullyOffline = tracks.length > 0 && downloadedCount === tracks.length;
  const offlineLabel = isFullyOffline
    ? "Offline Ready"
    : `${downloadedCount}/${tracks.length} Offline`;

  const heroSurfaceStyle: React.CSSProperties = {
    backgroundImage: isLight
      ? `linear-gradient(180deg, rgba(${accentRgb}, 0.16) 0%, rgba(${accentRgb}, 0.05) 60%, transparent 100%)`
      : `linear-gradient(180deg, rgba(${accentRgb}, 0.28) 0%, rgba(${accentRgb}, 0.09) 62%, transparent 100%)`,
  };

  const disabled = tracks.length === 0;

  return (
    <section
      data-mobile-collection-header={category.toLowerCase()}
      style={heroSurfaceStyle}
      className="relative overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/90 p-4 shadow-sm"
    >
      {/* Top Hero Row: 2x2 Cover Collage + Category / Title / Metadata Chips */}
      <div className="flex items-center gap-4">
        {/* Elevated 2x2 Collage (or Single Cover / Styled Music-Note Fallback) */}
        <div
          data-mobile-collection-collage={
            distinctCovers.length >= 4
              ? "2x2"
              : distinctCovers.length > 0
                ? "single"
                : "placeholder"
          }
          className="h-[104px] w-[104px] shrink-0 overflow-hidden rounded-2xl border border-[var(--border-strong)]/60 bg-[var(--bg-elevated)] shadow-[0_12px_28px_rgba(0,0,0,0.28)]"
        >
          {distinctCovers.length >= 4 ? (
            <div className="grid h-full w-full grid-cols-2 grid-rows-2">
              {distinctCovers.slice(0, 4).map((src, idx) => (
                <MobileCoverArt
                  key={`${src}-${idx}`}
                  src={src}
                  alt=""
                  className="h-full w-full rounded-none"
                  iconClassName="h-4 w-4"
                />
              ))}
            </div>
          ) : distinctCovers.length > 0 ? (
            <MobileCoverArt
              src={distinctCovers[0]}
              alt={title}
              className="h-full w-full rounded-none"
              iconClassName="h-10 w-10"
            />
          ) : (
            <MobileCoverArt
              src={null}
              alt={title}
              fallbackText={
                category === "ARTIST" ? getFallbackInitials(title) : undefined
              }
              className="h-full w-full rounded-none"
              iconClassName="h-10 w-10"
            />
          )}
        </div>

        {/* Category Label, Bold Title, & Rich Metadata Strip */}
        <div className="min-w-0 flex-1">
          <p
            data-mobile-collection-category="true"
            className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-[var(--text-secondary)]"
          >
            {category}
          </p>
          <h2 className="mt-0.5 line-clamp-2 text-xl font-extrabold leading-tight tracking-[-0.02em] text-[var(--text-primary)]">
            {title}
          </h2>
          {description && description.trim() && (
            <p className="mt-1 line-clamp-2 text-xs leading-snug text-[var(--text-secondary)]">
              {description.trim()}
            </p>
          )}

          {/* Metadata Pill Row: Song Count + Total Duration + Offline Status */}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <span
              data-mobile-collection-count="true"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/85 px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]"
            >
              <Music2 className="h-3 w-3 text-[var(--accent-text)]" />
              {tracks.length} {tracks.length === 1 ? "song" : "songs"}
            </span>

            {totalDurationSec > 0 && (
              <span
                data-mobile-collection-duration="true"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/85 px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-secondary)]"
              >
                <Clock3 className="h-3 w-3" />
                {formatCollectionDuration(totalDurationSec)}
              </span>
            )}

            <span
              data-mobile-collection-offline="true"
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                isFullyOffline
                  ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]/85 text-[var(--text-secondary)]"
              }`}
            >
              <WifiOff className="h-3 w-3" />
              {offlineLabel}
            </span>
          </div>
        </div>
      </div>

      {/* Cover-Adaptive Action Row: Play All, Shuffle, Play Next, Add to Queue */}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={disabled}
          data-mobile-collection-play-all="true"
          onClick={onPlayAll}
          className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-full bg-[var(--accent-color)] px-4 text-xs font-extrabold text-[var(--accent-foreground)] shadow-md transition-transform active:scale-[0.97] disabled:opacity-40"
        >
          <Play className="h-3.5 w-3.5 translate-x-[0.5px] fill-current" />
          <span>Play All</span>
        </button>

        <button
          type="button"
          disabled={disabled}
          data-mobile-collection-shuffle="true"
          onClick={onShuffle}
          className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)]/90 px-4 text-xs font-bold text-[var(--text-primary)] transition-transform active:scale-[0.97] disabled:opacity-40"
        >
          <Shuffle className="h-3.5 w-3.5 text-[var(--accent-text)]" />
          <span>Shuffle</span>
        </button>

        <button
          type="button"
          disabled={disabled}
          data-mobile-collection-play-next="true"
          onClick={onPlayNext}
          className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/75 px-3 text-xs font-semibold text-[var(--text-primary)] transition-transform active:scale-[0.97] disabled:opacity-40"
        >
          <ListStart className="h-3.5 w-3.5 text-[var(--accent-text)]" />
          <span>Play Next</span>
        </button>

        <button
          type="button"
          disabled={disabled}
          data-mobile-collection-add-queue="true"
          onClick={onAddToQueue}
          className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/75 px-3 text-xs font-semibold text-[var(--text-primary)] transition-transform active:scale-[0.97] disabled:opacity-40"
        >
          <ListPlus className="h-3.5 w-3.5 text-[var(--accent-text)]" />
          <span>Add to Queue</span>
        </button>
      </div>
    </section>
  );
}
