"use client";

import React, { useState } from "react";
import { Music2 } from "lucide-react";

interface MobileCoverArtProps {
  src?: string | null;
  alt?: string;
  className?: string;
  iconClassName?: string;
  fallbackText?: string;
  surfaceClassName?: string;
  iconColorClassName?: string;
}

/**
 * Resilient mobile album artwork renderer.
 * Tracks per-URL load failures via `onError` and smoothly falls back to a clean
 * StudioFlow music-note placeholder (or artist initials) — guaranteeing ZERO raw
 * browser broken-image icons even if a cover file is missing or deleted.
 */
export function MobileCoverArt({
  src,
  alt = "",
  className = "h-12 w-12 rounded-lg",
  iconClassName = "h-5 w-5",
  fallbackText,
  surfaceClassName = "bg-[var(--bg-elevated)]",
  iconColorClassName = "text-[var(--text-subdued)]",
}: MobileCoverArtProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const cleanSrc = src && src.trim().length > 0 ? src : null;
  const showImage = Boolean(cleanSrc && failedSrc !== cleanSrc);

  return (
    <div
      data-mobile-cover-art="true"
      data-cover-fallback={showImage ? "false" : "true"}
      className={`relative shrink-0 overflow-hidden ${surfaceClassName} ${className}`}
    >
      {showImage && cleanSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={cleanSrc}
          alt={alt}
          loading="lazy"
          onError={() => setFailedSrc(cleanSrc)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div
          aria-hidden="true"
          className="flex h-full w-full items-center justify-center bg-gradient-to-br from-white/[0.06] to-black/[0.14]"
        >
          {fallbackText ? (
            <span className="text-xs font-extrabold tracking-tight text-[var(--text-secondary)]">
              {fallbackText}
            </span>
          ) : (
            <Music2 className={`${iconClassName} ${iconColorClassName}`} />
          )}
        </div>
      )}
    </div>
  );
}
