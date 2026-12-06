import type { LyricLine } from "@/types/studioflow";

/**
 * Find the currently active timestamped lyric line accounting for user sync offset (ms)
 * with ZERO premature look-ahead ("no rushing"): a sung line NEVER activates before
 * `effectiveTime >= start_time`.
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
    if (effectiveTime >= start) {
      active = i;
    } else {
      break;
    }
  }
  if (active >= 0) {
    const cur = lines[active];
    // Never falsely keep a finished sung line active during an explicit trailing breath pause
    // if an explicit end_time exists and we are clearly past it before the next line begins.
    if (
      !cur.is_instrumental &&
      cur.end_time !== null &&
      cur.end_time > (cur.start_time ?? 0) + 0.15 &&
      effectiveTime > cur.end_time + 0.25
    ) {
      const next = active + 1 < lines.length ? lines[active + 1] : null;
      if (!next || next.start_time === null || effectiveTime < next.start_time) {
        return -1;
      }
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

export interface LyricsPreviewEntry {
  line: LyricLine;
  index: number;
  isActive: boolean;
}

/**
 * Return 2-3 current/upcoming lines for the compact Right Panel Lyrics Preview card,
 * honoring explicit `end_time` windows and instrumental break cues (`♪ Intro`,
 * `♪ Instrumental`, `♪ Outro`) so karaoke highlight never gets stuck on a finished
 * vocal line during an instrumental solo!
 */
export function getLyricsPreviewWindow(
  lines: LyricLine[],
  hasSynced: boolean,
  currentTime: number,
  offsetMs = 0,
  count = 3,
  trackDuration = 0
): LyricsPreviewEntry[] {
  if (lines.length === 0) return [];
  if (!hasSynced) {
    return lines.slice(0, count).map((line, index) => ({
      line,
      index,
      isActive: false,
    }));
  }

  // Build lightweight preview timeline with implicit >= 3.5s instrumental gaps when missing
  const expanded: LyricLine[] = [];
  const shift = offsetMs / 1000;
  const timed = lines.filter((ln) => ln.start_time !== null && (ln.text || "").trim().length > 0);
  if (timed.length === 0) return [];

  const first = timed[0];
  if (!first.is_instrumental && (first.start_time! - shift) >= 3.5) {
    expanded.push({
      start_time: 0,
      end_time: Math.max(0, first.start_time!),
      text: "♪ Intro",
      is_instrumental: true,
      section_label: "Intro",
    });
  }

  for (let i = 0; i < timed.length; i++) {
    const ln = timed[i];
    if (i > 0 && !timed[i - 1].is_instrumental && !ln.is_instrumental) {
      const prev = timed[i - 1];
      const prevWords = prev.text.trim().split(/\s+/).filter(Boolean).length;
      const prevEnd =
        prev.end_time !== null && prev.end_time > prev.start_time! + 0.15
          ? prev.end_time
          : Math.min(ln.start_time!, prev.start_time! + Math.max(3.5, prevWords * 0.65 + 1.5));
      if (ln.start_time! - prevEnd >= 3.5) {
        expanded.push({
          start_time: prevEnd,
          end_time: ln.start_time!,
          text: "♪ Instrumental",
          is_instrumental: true,
          section_label: "Instrumental",
        });
      }
    }
    expanded.push(ln);
  }

  const last = timed[timed.length - 1];
  if (!last.is_instrumental && trackDuration > 0) {
    const lastWords = last.text.trim().split(/\s+/).filter(Boolean).length;
    const lastEnd =
      last.end_time !== null && last.end_time > last.start_time! + 0.15
        ? last.end_time
        : last.start_time! + Math.max(3.5, lastWords * 0.65 + 1.5);
    if (trackDuration - (lastEnd - shift) >= 3.5) {
      expanded.push({
        start_time: lastEnd,
        end_time: trackDuration + shift,
        text: "♪ Outro",
        is_instrumental: true,
        section_label: "Outro",
      });
    }
  }

  const activeIdx = findActiveLyricIndex(expanded, currentTime, offsetMs);
  const startIdx = activeIdx >= 0 ? activeIdx : 0;
  return expanded.slice(startIdx, startIdx + count).map((line, offset) => {
    const idx = startIdx + offset;
    return {
      line,
      index: idx,
      isActive: activeIdx >= 0 && idx === activeIdx,
    };
  });
}
