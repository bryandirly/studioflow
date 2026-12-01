"use client";

import React, { useMemo } from "react";
import { splitArtistNames } from "@/lib/artistParser";

interface ArtistLinksProps {
  artist: string;
  onSelectArtist?: (artistName: string) => void;
  className?: string;
}

export const ArtistLinks = React.memo(function ArtistLinks({
  artist,
  onSelectArtist,
  className = "text-xs text-[var(--text-secondary)]",
}: ArtistLinksProps) {
  const parts = useMemo(() => splitArtistNames(artist), [artist]);

  if (!onSelectArtist) {
    return <p className={`truncate ${className}`}>{artist}</p>;
  }

  return (
    <div className={`truncate ${className}`}>
      {parts.map((name, idx) => (
        <React.Fragment key={`${name.toLowerCase()}-${idx}`}>
          {idx > 0 && <span className="opacity-65">, </span>}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectArtist(name);
            }}
            className="inline hover:text-[var(--accent-text)] hover:underline"
          >
            {name}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
});
