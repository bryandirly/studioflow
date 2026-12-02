"use client";

import React from "react";
import { ListMusic, Music2 } from "lucide-react";
import { resolveApiUrl } from "@/lib/api";

interface PlaylistMosaicCoverProps {
  coverUrls: string[];
  playlistId: string;
  name: string;
  trackCount?: number;
  className?: string;
  iconClassName?: string;
}

const PLAYLIST_GRADIENTS = [
  "from-stone-600 to-stone-900",
  "from-neutral-600 to-neutral-900",
  "from-zinc-600 to-zinc-900",
  "from-amber-900/80 to-stone-900",
  "from-zinc-700 to-neutral-900",
];

function getPlaylistGradient(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return PLAYLIST_GRADIENTS[Math.abs(hash) % PLAYLIST_GRADIENTS.length];
}

export const PlaylistMosaicCover = React.memo(function PlaylistMosaicCover({
  coverUrls,
  playlistId,
  name,
  trackCount = 0,
  className = "h-11 w-11 rounded-xl",
  iconClassName = "h-5 w-5",
}: PlaylistMosaicCoverProps) {
  const resolved = coverUrls
    .map((u) => resolveApiUrl(u))
    .filter((u): u is string => Boolean(u));

  if (resolved.length >= 4) {
    return (
      <div
        className={`grid shrink-0 grid-cols-2 grid-rows-2 overflow-hidden border border-[var(--border-panel)] bg-[var(--bg-card)] ${className}`}
      >
        {resolved.slice(0, 4).map((url, idx) => (
          <img
            key={`${url}-${idx}`}
            src={url}
            alt={`${name} cover ${idx + 1}`}
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ))}
      </div>
    );
  }

  if (resolved.length > 0) {
    return (
      <div
        className={`shrink-0 overflow-hidden border border-[var(--border-panel)] bg-[var(--bg-card)] ${className}`}
      >
        <img
          src={resolved[0]}
          alt={name}
          loading="lazy"
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  const grad = getPlaylistGradient(playlistId);
  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden border border-white/10 bg-gradient-to-br ${grad} text-[#FFFFFF] ${className}`}
    >
      {trackCount > 0 ? (
        <ListMusic className={iconClassName} />
      ) : (
        <Music2 className={`${iconClassName} opacity-80`} />
      )}
    </div>
  );
});
