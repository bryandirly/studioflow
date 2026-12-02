import type { ChordSegment, KeySegment, LyricLine } from "@/types/studioflow";
import { getSeekTimeForLyricLine } from "@/lib/lyrics";

export interface AlignedWordChord {
  chordIndex: number;
  rawChord: string;
  startTime: number;
  endTime: number;
  isSustainedIntro: boolean;
}

export interface AlignedLyricWord {
  text: string;
  chords: AlignedWordChord[];
}

export interface CombinedLyricItem {
  type: "lyric";
  lineIndex: number;
  startTime: number;
  endTime: number;
  rawText: string;
  romanized: string | null;
  words: AlignedLyricWord[];
  modulationKey: string | null;
}

export interface CombinedInstrumentalItem {
  type: "instrumental";
  id: string;
  label: "Intro" | "Instrumental" | "Outro";
  startTime: number;
  endTime: number;
  chords: AlignedWordChord[];
  modulationKey: string | null;
}

export type CombinedTimelineItem = CombinedLyricItem | CombinedInstrumentalItem;

export interface ActiveTimelineState {
  activeItemKey: string | null;
  activeItemIndex: number;
}

const INSTRUMENTAL_GAP_MIN_SEC = 3.5;

/**
 * Compute a realistic vocal end time for a synced lyric line:
 * - If an explicit vocal `end_time` is provided (e.g. from Whisper) and ends
 *   clearly before the next line, use `end_time + 0.3s` (clamped at `nextStart`).
 * - If only `start_time` is known (e.g. LRCLIB `.lrc`), cap the vocal window at
 *   `min(nextStart, start + max(3.5, wordCount * 0.65 + 1.5))` so chords from
 *   a long instrumental pause/interlude never pile onto a short phrase.
 */
export function computeVocalWindowEnd(
  startTime: number,
  explicitEndTime: number | null,
  nextLineStart: number,
  wordCount: number
): number {
  const safeNext = Math.max(startTime + 0.4, nextLineStart);
  const heuristicCap = Math.max(3.5, wordCount * 0.65 + 1.5);

  if (
    explicitEndTime !== null &&
    Number.isFinite(explicitEndTime) &&
    explicitEndTime > startTime + 0.15
  ) {
    // Distinguish genuine Whisper segment end_time from legacy next-line-filled end_time
    const looksFilledFromNext = Math.abs(explicitEndTime - safeNext) < 0.15;
    if (!looksFilledFromNext) {
      // Genuine Whisper end_time + small 0.3s tail buffer, sanity-capped for silent tails
      const maxWhisperSpan = Math.max(10.0, wordCount * 1.15 + 3.0);
      return Math.max(
        startTime + 0.4,
        Math.min(safeNext, explicitEndTime + 0.3, startTime + maxWhisperSpan)
      );
    }
  }

  return Math.max(startTime + 0.4, Math.min(safeNext, startTime + heuristicCap));
}

/**
 * Align beat-synced chords & key modulations onto synced lyric lines with
 * vocal duration capping, consecutive chord deduplication, collision-free
 * word-slot alignment, and borderless `>= 4s` instrumental section extraction.
 */
export function buildCombinedSongTimeline(
  lines: LyricLine[],
  hasSynced: boolean,
  offsetMs: number,
  chords: ChordSegment[],
  keySegments: KeySegment[],
  trackDuration: number
): CombinedTimelineItem[] {
  if (!hasSynced || lines.length === 0) return [];

  // 1. Collapse consecutive identical non-rest chord segments into single chord-change spans
  interface ChordSpan {
    chordIndex: number;
    rawChord: string;
    startTime: number;
    endTime: number;
  }
  const chordSpans: ChordSpan[] = [];
  for (let i = 0; i < chords.length; i++) {
    const raw = (chords[i].chord || "N").trim();
    const isRest = !raw || raw === "N" || raw === "X" || raw === "-";
    if (isRest) continue;
    const prev = chordSpans[chordSpans.length - 1];
    if (
      prev &&
      prev.rawChord === raw &&
      chords[i].start_time - prev.endTime < 0.25
    ) {
      prev.endTime = chords[i].end_time;
    } else {
      chordSpans.push({
        chordIndex: i,
        rawChord: raw,
        startTime: chords[i].start_time,
        endTime: chords[i].end_time,
      });
    }
  }

  // 2. Filter timestamped non-empty lyric lines and compute realistic vocal windows
  const rawTimed: Array<{
    lineIndex: number;
    startTime: number;
    explicitEndTime: number | null;
    text: string;
    romanized: string | null;
    rawWords: string[];
  }> = [];

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.start_time === null) continue;
    const text = ln.text.trim();
    if (!text || text === "♪") continue;
    const rawWords = text.split(/\s+/).filter(Boolean);
    if (rawWords.length === 0) continue;

    const startTime = getSeekTimeForLyricLine(ln.start_time, offsetMs);
    const explicitEndTime =
      ln.end_time !== null && ln.end_time > ln.start_time
        ? getSeekTimeForLyricLine(ln.end_time, offsetMs)
        : null;

    rawTimed.push({
      lineIndex: i,
      startTime,
      explicitEndTime,
      text,
      romanized: ln.romanized ?? null,
      rawWords,
    });
  }

  if (rawTimed.length === 0) return [];

  const maxChordEnd =
    chordSpans.length > 0 ? chordSpans[chordSpans.length - 1].endTime : 0;
  const effectiveTrackEnd = Math.max(trackDuration, maxChordEnd);

  const syncedLines = rawTimed.map((entry, idx) => {
    const nextStart =
      idx + 1 < rawTimed.length
        ? rawTimed[idx + 1].startTime
        : Math.max(entry.startTime + 4.0, effectiveTrackEnd);
    const endTime = computeVocalWindowEnd(
      entry.startTime,
      entry.explicitEndTime,
      nextStart,
      entry.rawWords.length
    );
    return {
      ...entry,
      endTime,
    };
  });

  // 3. Track modulation transitions (all key segments after opening key)
  const modulationList = keySegments
    .slice(1)
    .filter((seg, idx) => seg.key !== keySegments[idx].key);
  const usedModulations = new Set<number>();

  const claimModulationInWindow = (
    winStart: number,
    winEnd: number
  ): string | null => {
    for (let mIdx = 0; mIdx < modulationList.length; mIdx++) {
      if (usedModulations.has(mIdx)) continue;
      const mod = modulationList[mIdx];
      if (mod.start_time >= winStart - 0.5 && mod.start_time <= winEnd + 0.15) {
        usedModulations.add(mIdx);
        return mod.key;
      }
    }
    return null;
  };

  // Helper: collect deduplicated chord-change sequence inside a >= 3.5s instrumental gap
  // Always emits the section cue for >= 3.5s gaps (even without analyzed chords) so
  // Intro / Instrumental / Outro highlight cleanly in both Combined & Lyrics-only views.
  const buildInstrumentalItem = (
    id: string,
    label: "Intro" | "Instrumental" | "Outro",
    gapStart: number,
    gapEnd: number
  ): CombinedInstrumentalItem | null => {
    const safeStart = Math.max(0, gapStart);
    const safeEnd = Math.max(safeStart, gapEnd);
    if (safeEnd - safeStart < INSTRUMENTAL_GAP_MIN_SEC) return null;

    const inGap = chordSpans.filter(
      (c) => c.startTime >= safeStart - 0.1 && c.startTime < safeEnd - 0.1
    );

    // Deduplicate consecutive identical chord names cleanly
    const deduped: AlignedWordChord[] = [];
    for (const c of inGap) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.rawChord === c.rawChord) {
        prev.endTime = Math.max(prev.endTime, c.endTime);
        continue;
      }
      deduped.push({
        chordIndex: c.chordIndex,
        rawChord: c.rawChord,
        startTime: c.startTime,
        endTime: Math.min(c.endTime, safeEnd),
        isSustainedIntro: false,
      });
    }

    const modKey = claimModulationInWindow(safeStart, safeEnd);

    return {
      type: "instrumental",
      id,
      label,
      startTime: safeStart,
      endTime: safeEnd,
      chords: deduped,
      modulationKey: modKey,
    };
  };

  const items: CombinedTimelineItem[] = [];

  // 4. Intro instrumental block before the first lyric line (>= 4s)
  const introItem = buildInstrumentalItem(
    "intro-0",
    "Intro",
    0,
    syncedLines[0].startTime
  );
  if (introItem) items.push(introItem);

  // 5. Interleave lyric lines + instrumental interludes (>= 4s)
  for (let idx = 0; idx < syncedLines.length; idx++) {
    const line = syncedLines[idx];

    if (idx > 0) {
      const prevEnd = syncedLines[idx - 1].endTime;
      const interlude = buildInstrumentalItem(
        `inst-${idx}`,
        "Instrumental",
        prevEnd,
        line.startTime
      );
      if (interlude) items.push(interlude);
    }

    // Check if an unclaimed modulation falls into or immediately precedes this lyric line
    const prevBoundary = idx > 0 ? syncedLines[idx - 1].endTime : 0;
    const lineModKey = claimModulationInWindow(prevBoundary, line.endTime);

    const words: AlignedLyricWord[] = line.rawWords.map((w) => ({
      text: w,
      chords: [],
    }));
    const wordCharStarts: number[] = [];
    let cursor = 0;
    for (const w of line.rawWords) {
      wordCharStarts.push(cursor);
      cursor += w.length + 1;
    }
    const totalChars = Math.max(1, cursor - 1);

    // Collect chord attacks falling strictly inside this line's vocal window
    const spanWindow = Math.max(0.4, line.endTime - line.startTime);
    const rawLineChords: AlignedWordChord[] = [];

    const attackingChords = chordSpans.filter(
      (c) => c.startTime >= line.startTime - 0.12 && c.startTime < line.endTime - 0.05
    );

    // If no chord attacks in the first 25% of the line, gently show the sustaining chord at word 0
    const hasEarlyAttack = attackingChords.some(
      (c) => c.startTime <= line.startTime + Math.min(0.85, spanWindow * 0.25)
    );
    if (!hasEarlyAttack) {
      const sustaining = chordSpans.find(
        (c) => c.startTime < line.startTime - 0.12 && c.endTime > line.startTime + 0.15
      );
      if (sustaining) {
        rawLineChords.push({
          chordIndex: sustaining.chordIndex,
          rawChord: sustaining.rawChord,
          startTime: line.startTime,
          endTime: Math.min(sustaining.endTime, line.endTime),
          isSustainedIntro: true,
        });
      }
    }

    for (const c of attackingChords) {
      rawLineChords.push({
        chordIndex: c.chordIndex,
        rawChord: c.rawChord,
        startTime: c.startTime,
        endTime: Math.min(c.endTime, line.endTime),
        isSustainedIntro: false,
      });
    }

    // Deduplicate consecutive identical chord symbols within the line
    const lineChords: AlignedWordChord[] = [];
    for (const c of rawLineChords) {
      const prev = lineChords[lineChords.length - 1];
      if (prev && prev.rawChord === c.rawChord) {
        prev.endTime = Math.max(prev.endTime, c.endTime);
        continue;
      }
      lineChords.push(c);
    }

    // Collision-free word-slot assignment (advances to next available word so chords never stack/overlap)
    let lastUsedWordIdx = -1;
    for (const c of lineChords) {
      const ratio = c.isSustainedIntro
        ? 0
        : Math.max(0, Math.min(0.98, (c.startTime - line.startTime) / spanWindow));
      const targetChar = ratio * totalChars;

      let bestWordIdx = 0;
      let bestDist = Infinity;
      for (let wIdx = 0; wIdx < wordCharStarts.length; wIdx++) {
        const dist = Math.abs(wordCharStarts[wIdx] - targetChar);
        if (dist < bestDist) {
          bestDist = dist;
          bestWordIdx = wIdx;
        }
      }

      if (bestWordIdx <= lastUsedWordIdx) {
        if (lastUsedWordIdx + 1 < words.length) {
          bestWordIdx = lastUsedWordIdx + 1;
        } else {
          bestWordIdx = words.length - 1;
        }
      }

      lastUsedWordIdx = bestWordIdx;
      words[bestWordIdx].chords.push(c);
    }

    items.push({
      type: "lyric",
      lineIndex: line.lineIndex,
      startTime: line.startTime,
      endTime: line.endTime,
      rawText: line.text,
      romanized: line.romanized,
      words,
      modulationKey: lineModKey,
    });
  }

  // 6. Outro instrumental block after the last lyric line (>= 3.5s)
  const lastLineEnd = syncedLines[syncedLines.length - 1].endTime;
  const outroItem = buildInstrumentalItem(
    "outro-end",
    "Outro",
    lastLineEnd,
    effectiveTrackEnd
  );
  if (outroItem) items.push(outroItem);

  return items;
}

export function getTimelineItemKey(item: CombinedTimelineItem): string {
  return item.type === "lyric" ? `lyric-${item.lineIndex}` : item.id;
}

/**
 * Exclusively determine which single timeline item (either one lyric line OR
 * one Intro/Instrumental/Outro section) is active at `timeSec`.
 *
 * When playback enters an Intro / Instrumental / Outro window, the preceding
 * lyric line immediately yields focus so only the instrumental cue illuminates.
 */
export function findExclusiveActiveTimelineItem(
  timeline: CombinedTimelineItem[],
  timeSec: number
): ActiveTimelineState {
  const n = timeline.length;
  if (n === 0) return { activeItemKey: null, activeItemIndex: -1 };

  for (let i = 0; i < n; i++) {
    const item = timeline[i];
    const nextItem = i + 1 < n ? timeline[i + 1] : null;
    const isLast = i === n - 1;

    if (item.type === "instrumental") {
      // Instrumental spans strictly up to the next lyric's start (or track end for Outro)
      const windowEnd = nextItem ? nextItem.startTime - 0.05 : item.endTime + 1.0;
      if (timeSec >= item.startTime && (isLast || timeSec < windowEnd)) {
        return { activeItemKey: item.id, activeItemIndex: i };
      }
      continue;
    }

    // Lyric item:
    // - If followed by an Instrumental/Outro section, yield focus immediately at that section's startTime!
    // - If followed directly by another Lyric (< 3.5s gap), hold smoothly until the next lyric starts.
    const vocalStart = Math.max(0, item.startTime - 0.05);
    const windowEnd = nextItem
      ? nextItem.type === "instrumental"
        ? nextItem.startTime
        : nextItem.startTime - 0.05
      : Number.POSITIVE_INFINITY;

    if (timeSec >= vocalStart && timeSec < windowEnd) {
      return { activeItemKey: `lyric-${item.lineIndex}`, activeItemIndex: i };
    }
  }

  return { activeItemKey: null, activeItemIndex: -1 };
}
