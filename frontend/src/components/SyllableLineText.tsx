"use client";

import React from "react";
import type { AlignedLyricSyllable } from "@/lib/chordLyricAlign";

interface SyllableLineTextProps {
  rawText: string;
  syllables: AlignedLyricSyllable[];
  isActive: boolean;
  liveTimeSec: number;
  isLight: boolean;
}

/**
 * Compute smooth 0..100 fill percentage for a single syllable at `liveTimeSec`.
 * Strictly zero premature rushing: returns 0 whenever `liveTimeSec < syl.startTime`.
 */
export function getSyllableProgressPct(
  syl: { startTime: number; endTime: number },
  liveTimeSec: number
): number {
  if (liveTimeSec < syl.startTime) return 0;
  if (liveTimeSec >= syl.endTime) return 100;
  const span = Math.max(0.04, syl.endTime - syl.startTime);
  return Math.max(0, Math.min(100, ((liveTimeSec - syl.startTime) / span) * 100));
}

/**
 * Renders per-syllable 60fps karaoke highlighting with ZERO artificial intra-word gaps.
 * - Syllables inside the same word sit flush side-by-side (`me`+`lo`+`di` = `melodi`).
 * - Word spacing is inserted strictly via `syl.spaceAfter`.
 * - Falls back smoothly to plain `rawText` when inactive or when no syllables exist.
 */
export function SyllableLineText({
  rawText,
  syllables,
  isActive,
  liveTimeSec,
  isLight,
}: SyllableLineTextProps) {
  if (!isActive || !syllables || syllables.length === 0) {
    return <>{rawText}</>;
  }

  const litColor = isLight ? "#1C1B18" : "#FFFFFF";
  const mutedColor = isLight
    ? "rgba(28, 27, 24, 0.36)"
    : "rgba(255, 255, 255, 0.42)";

  return (
    <span data-syllable-karaoke="true">
      {syllables.map((syl, idx) => {
        const pct = getSyllableProgressPct(syl, liveTimeSec);
        const isLit = pct >= 100;
        const isSweeping = pct > 0 && pct < 100;

        const style: React.CSSProperties = isSweeping
          ? {
              backgroundImage: `linear-gradient(90deg, ${litColor} 0%, ${litColor} ${pct.toFixed(1)}%, ${mutedColor} ${Math.min(100, pct + 4).toFixed(1)}%, ${mutedColor} 100%)`,
              WebkitBackgroundClip: "text",
              backgroundClip: "text",
              color: "transparent",
              WebkitTextFillColor: "transparent",
            }
          : {
              color: isLit ? litColor : mutedColor,
            };

        return (
          <React.Fragment key={`${syl.wordIndex}-${idx}-${syl.startTime}`}>
            <span
              data-syllable-state={
                isLit ? "sung" : isSweeping ? "active" : "upcoming"
              }
              style={style}
            >
              {syl.text}
            </span>
            {syl.spaceAfter ? " " : null}
          </React.Fragment>
        );
      })}
    </span>
  );
}
