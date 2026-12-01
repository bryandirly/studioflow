import type { LyricLine } from "@/types/studioflow";

/**
 * Find the currently active timestamped lyric line accounting for user sync offset (ms).
 * Positive offset shifts lyrics earlier (effectiveTime = currentTime + offsetMs / 1000).
 */
export function findActiveLyricIndex(
  lines: LyricLine[],
  currentTime: number,
  offsetMs = 0
): number {
  if (lines.length === 0) return -1;
  const effectiveTime = currentTime + offsetMs / 1000;
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i].start_time;
    if (start === null) continue;
    if (effectiveTime + 0.08 >= start) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

/**
 * Convert a line's start timestamp back into audio seek time taking sync offset into account.
 */
export function getSeekTimeForLyricLine(
  startTime: number,
  offsetMs = 0
): number {
  return Math.max(0, startTime - offsetMs / 1000);
}

/**
 * Format millisecond sync offset cleanly (e.g., "-0.5s", "0.0s", "+1.0s").
 */
export function formatLyricsOffset(offsetMs: number): string {
  const sec = offsetMs / 1000;
  if (Math.abs(sec) < 0.001) return "0.0s";
  const sign = sec > 0 ? "+" : "";
  return `${sign}${sec.toFixed(1)}s`;
}

/**
 * Return 2-3 current/upcoming lines for the compact Right Panel Lyrics Preview card.
 */
export function getLyricsPreviewWindow(
  lines: LyricLine[],
  hasSynced: boolean,
  currentTime: number,
  offsetMs = 0,
  count = 3
): Array<{ line: LyricLine; index: number; isActive: boolean }> {
  if (lines.length === 0) return [];
  if (!hasSynced) {
    return lines.slice(0, count).map((line, index) => ({
      line,
      index,
      isActive: false,
    }));
  }

  const activeIdx = findActiveLyricIndex(lines, currentTime, offsetMs);
  const startIdx = activeIdx >= 0 ? activeIdx : 0;
  return lines.slice(startIdx, startIdx + count).map((line, offset) => {
    const idx = startIdx + offset;
    return {
      line,
      index: idx,
      isActive: activeIdx >= 0 && idx === activeIdx,
    };
  });
}
