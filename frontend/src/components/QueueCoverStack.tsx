"use client";

import React from "react";
import { Music } from "lucide-react";
import type { Track } from "@/types/studioflow";
import type { UpcomingPreviewItem } from "@/context/PlayerContext";
import { getCoverUrl } from "@/lib/api";
import { Tooltip } from "@/components/Tooltip";

interface QueueCoverStackProps {
  currentTrack: Track;
  upcomingItems: UpcomingPreviewItem[];
  isLight: boolean;
  onSelectUpcoming: (item: UpcomingPreviewItem) => void;
}

function CoverImage({
  track,
  iconSize = "lg",
}: {
  track: Track;
  iconSize?: "md" | "lg";
}) {
  const cover = getCoverUrl(track);
  if (cover) {
    return (
      <img
        src={cover}
        alt={track.title}
        className="h-full w-full object-cover"
      />
    );
  }
  return (
    <div className="flex h-full w-full items-center justify-center bg-[var(--bg-elevated)]">
      <Music
        className={`${
          iconSize === "lg" ? "h-14 w-14" : "h-10 w-10"
        } text-[var(--text-subdued)]`}
      />
    </div>
  );
}

/**
 * Fanned 3-cover album artwork stack for the Right Panel.
 *
 * - Center (z-20, 0deg): currently playing track (#1).
 * - Right (z-10, +7deg): next track in queue (#2).
 * - Left (z-10, -7deg): 3rd track in queue (#3).
 * - Strictly capped to the top 3 tracks; degrades cleanly to 2 covers (Center + Right)
 *   or 1 centered square cover when no upcoming tracks exist.
 */
export function QueueCoverStack({
  currentTrack,
  upcomingItems,
  isLight,
  onSelectUpcoming,
}: QueueCoverStackProps) {
  const nextItem = upcomingItems[0] ?? null;
  const thirdItem = upcomingItems[1] ?? null;

  // Empty queue: clean single centered square cover
  if (!nextItem) {
    return (
      <div
        data-testid="queue-cover-single"
        className={`aspect-square w-full overflow-hidden rounded-2xl border bg-[var(--bg-card)] transition-all duration-300 ease-out ${
          isLight
            ? "border-slate-900/[0.08] shadow-[0_14px_34px_rgba(15,23,42,0.16)]"
            : "border-white/[0.08] shadow-[0_16px_38px_rgba(0,0,0,0.42)]"
        }`}
      >
        <CoverImage track={currentTrack} iconSize="lg" />
      </div>
    );
  }

  const sideCardBorderShadow = isLight
    ? "border-slate-900/[0.10] shadow-[0_12px_24px_rgba(15,23,42,0.16)]"
    : "border-white/[0.10] shadow-[0_14px_28px_rgba(0,0,0,0.55)]";

  const centerCardBorderShadow = isLight
    ? "border-slate-900/[0.10] shadow-[0_18px_40px_rgba(15,23,42,0.22),0_4px_12px_rgba(15,23,42,0.12)]"
    : "border-white/[0.14] shadow-[0_20px_48px_rgba(0,0,0,0.68),0_4px_14px_rgba(0,0,0,0.45)]";

  return (
    <div
      data-testid="queue-cover-stack"
      className="relative w-full overflow-hidden px-2 py-3.5"
    >
      <div className="relative mx-auto aspect-square w-[68%] max-w-[232px]">
        {/* Left Side Card (#3 in queue) */}
        {thirdItem && (
          <Tooltip
            content={`#3 in queue: ${thirdItem.track.title} — ${thirdItem.track.artist}`}
            side="top"
          >
            <button
              type="button"
              data-testid="queue-cover-third"
              aria-label={`Play #3 in queue: ${thirdItem.track.title} by ${thirdItem.track.artist}`}
              onClick={() => onSelectUpcoming(thirdItem)}
              className={`absolute inset-0 z-10 origin-center -translate-x-[23%] translate-y-[4%] -rotate-[7deg] scale-[0.82] cursor-pointer overflow-hidden rounded-2xl border bg-[var(--bg-card)] opacity-75 transition-all duration-300 ease-out hover:-translate-x-[28%] hover:-rotate-[9deg] hover:scale-[0.85] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${sideCardBorderShadow}`}
            >
              <CoverImage track={thirdItem.track} iconSize="md" />
            </button>
          </Tooltip>
        )}

        {/* Right Side Card (#2 in queue — immediate next track) */}
        <Tooltip
          content={`Up next: ${nextItem.track.title} — ${nextItem.track.artist}`}
          side="top"
        >
          <button
            type="button"
            data-testid="queue-cover-next"
            aria-label={`Play up next: ${nextItem.track.title} by ${nextItem.track.artist}`}
            onClick={() => onSelectUpcoming(nextItem)}
            className={`absolute inset-0 z-10 origin-center translate-x-[23%] translate-y-[4%] rotate-[7deg] scale-[0.82] cursor-pointer overflow-hidden rounded-2xl border bg-[var(--bg-card)] opacity-75 transition-all duration-300 ease-out hover:translate-x-[28%] hover:rotate-[9deg] hover:scale-[0.85] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${sideCardBorderShadow}`}
          >
            <CoverImage track={nextItem.track} iconSize="md" />
          </button>
        </Tooltip>

        {/* Center Front Card (#1 — currently playing) */}
        <div
          data-testid="queue-cover-current"
          className={`relative z-20 h-full w-full overflow-hidden rounded-2xl border bg-[var(--bg-card)] transition-all duration-300 ease-out ${centerCardBorderShadow}`}
        >
          <CoverImage track={currentTrack} iconSize="lg" />
        </div>
      </div>
    </div>
  );
}
