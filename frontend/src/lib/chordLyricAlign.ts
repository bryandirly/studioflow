import type {
  ChordSegment,
  KeySegment,
  LyricLine,
  LyricSyllable,
} from "@/types/studioflow";
import { getSeekTimeForLyricLine } from "@/lib/lyrics";

export interface AlignedWordChord {
  chordIndex: number;
  rawChord: string;
  startTime: number;
  endTime: number;
  isSustainedIntro: boolean;
}

export interface AlignedLyricSyllable {
  text: string;
  startTime: number;
  endTime: number;
  wordIndex: number;
  spaceAfter: boolean;
  chords: AlignedWordChord[];
}

export interface AlignedLyricWord {
  text: string;
  chords: AlignedWordChord[];
  syllables?: AlignedLyricSyllable[];
}

export interface CombinedLyricItem {
  type: "lyric";
  lineIndex: number;
  startTime: number;
  endTime: number;
  rawText: string;
  romanized: string | null;
  sectionLabel: string | null;
  words: AlignedLyricWord[];
  syllables: AlignedLyricSyllable[];
  hasSyllables: boolean;
  modulationKey: string | null;
}

export interface CombinedInstrumentalItem {
  type: "instrumental";
  id: string;
  label: string;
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
// Strict zero premature highlighting ("no rushing"): sung lines NEVER activate early.
const KARAOKE_LOOKAHEAD_SEC = 0.0;

/**
 * Compute a realistic vocal end time for a synced lyric line:
 * - If an explicit vocal `end_time` is provided (e.g. from vocal-VAD Whisper) and
 *   ends cleanly before the next item, honor it directly with a subtle 0.18s buffer.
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
  const safeNext = Math.max(startTime + 0.35, nextLineStart);
  const heuristicCap = Math.max(3.5, wordCount * 0.65 + 1.5);

  if (
    explicitEndTime !== null &&
    Number.isFinite(explicitEndTime) &&
    explicitEndTime > startTime + 0.15
  ) {
    // Distinguish genuine vocal end_time from legacy next-line-filled end_time
    const looksFilledFromNext =
      Math.abs(explicitEndTime - safeNext) < 0.12 &&
      explicitEndTime - startTime > Math.max(9.0, wordCount * 1.1 + 3.0);
    if (!looksFilledFromNext) {
      const maxVocalSpan = Math.max(11.0, wordCount * 1.2 + 3.5);
      return Math.max(
        startTime + 0.35,
        Math.min(safeNext, explicitEndTime + 0.18, startTime + maxVocalSpan)
      );
    }
  }

  return Math.max(startTime + 0.35, Math.min(safeNext, startTime + heuristicCap));
}

function cleanInstrumentalLabel(ln: LyricLine): string {
  if (ln.section_label && ln.section_label.trim()) {
    return ln.section_label.trim();
  }
  const stripped = (ln.text || "")
    .replace(/^[♪♫\s]+/, "")
    .replace(/^[\[\(\{]\s*/, "")
    .replace(/\s*[\]\)\}]$/, "")
    .trim();
  return stripped || "Instrumental";
}

/**
 * Align beat-synced chords & key modulations (strictly read-only overlay!) onto
 * synced lyric lines and explicit/inferred instrumental breaks (`Intro`, `Instrumental`,
 * `Interlude`, `Guitar Solo`, `Outro`) with non-highlighted structural section labels.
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

  // 2. Collect timestamped entries (both sung lyrics AND explicit backend instrumental cues)
  interface RawTimedEntry {
    lineIndex: number;
    isInstrumental: boolean;
    startTime: number;
    explicitEndTime: number | null;
    text: string;
    label: string;
    romanized: string | null;
    sectionLabel: string | null;
    rawWords: string[];
    rawSyllables: LyricSyllable[] | null;
  }

  const rawTimed: RawTimedEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.start_time === null) continue;
    const text = (ln.text || "").trim();
    if (!text) continue;

    const isExplicitInst = Boolean(ln.is_instrumental);
    if (!isExplicitInst && text === "♪") continue;

    const startTime = getSeekTimeForLyricLine(ln.start_time, offsetMs);
    const explicitEndTime =
      ln.end_time !== null && ln.end_time > ln.start_time
        ? getSeekTimeForLyricLine(ln.end_time, offsetMs)
        : null;

    const rawWords = isExplicitInst ? [] : text.split(/\s+/).filter(Boolean);
    if (!isExplicitInst && rawWords.length === 0) continue;

    rawTimed.push({
      lineIndex: i,
      isInstrumental: isExplicitInst,
      startTime,
      explicitEndTime,
      text,
      label: isExplicitInst ? cleanInstrumentalLabel(ln) : "",
      romanized: isExplicitInst ? null : (ln.romanized ?? null),
      sectionLabel: isExplicitInst ? null : (ln.section_label ?? null),
      rawWords,
      rawSyllables:
        !isExplicitInst && Array.isArray(ln.syllables) && ln.syllables.length > 0
          ? ln.syllables
          : null,
    });
  }

  if (rawTimed.length === 0) return [];

  const maxChordEnd =
    chordSpans.length > 0 ? chordSpans[chordSpans.length - 1].endTime : 0;
  const effectiveTrackEnd = Math.max(trackDuration, maxChordEnd);

  const syncedEntries = rawTimed.map((entry, idx) => {
    const nextStart =
      idx + 1 < rawTimed.length
        ? rawTimed[idx + 1].startTime
        : Math.max(entry.startTime + 4.0, effectiveTrackEnd);

    if (entry.isInstrumental) {
      const endTime =
        entry.explicitEndTime !== null && entry.explicitEndTime > entry.startTime + 0.2
          ? Math.min(nextStart, entry.explicitEndTime)
          : nextStart;
      return {
        ...entry,
        endTime: Math.max(entry.startTime + 0.4, endTime),
      };
    }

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

  // Helper: collect deduplicated chord-change sequence inside an instrumental span
  const buildInstrumentalItem = (
    id: string,
    label: string,
    gapStart: number,
    gapEnd: number,
    forceEmit = false
  ): CombinedInstrumentalItem | null => {
    const safeStart = Math.max(0, gapStart);
    const safeEnd = Math.max(safeStart, gapEnd);
    if (!forceEmit && safeEnd - safeStart < INSTRUMENTAL_GAP_MIN_SEC) return null;
    if (safeEnd - safeStart < 0.25) return null;

    const inGap = chordSpans.filter(
      (c) => c.startTime >= safeStart - 0.1 && c.startTime < safeEnd - 0.1
    );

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

  // 4. Intro instrumental block before first entry (only if first entry is NOT already explicit Intro)
  const firstEntry = syncedEntries[0];
  if (!firstEntry.isInstrumental) {
    const introItem = buildInstrumentalItem(
      "intro-0",
      "Intro",
      0,
      firstEntry.startTime,
      false
    );
    if (introItem) items.push(introItem);
  }

  // 5. Interleave lyric lines + explicit/inferred instrumental breaks
  for (let idx = 0; idx < syncedEntries.length; idx++) {
    const entry = syncedEntries[idx];

    if (entry.isInstrumental) {
      const explicitInst = buildInstrumentalItem(
        `explicit-inst-${entry.lineIndex}`,
        entry.label,
        entry.startTime,
        entry.endTime,
        true
      );
      if (explicitInst) items.push(explicitInst);
      continue;
    }

    // Auto-insert instrumental interlude between two consecutive sung lines if >= 3.5s gap
    if (idx > 0 && !syncedEntries[idx - 1].isInstrumental) {
      const prevEnd = syncedEntries[idx - 1].endTime;
      const interlude = buildInstrumentalItem(
        `inst-${idx}`,
        "Instrumental",
        prevEnd,
        entry.startTime,
        false
      );
      if (interlude) items.push(interlude);
    }

    const prevBoundary = idx > 0 ? syncedEntries[idx - 1].endTime : 0;
    const lineModKey = claimModulationInWindow(prevBoundary, entry.endTime);

    // Build syllable timeline if Studio Syllable timestamps exist for this line
    const alignedSyllables: AlignedLyricSyllable[] = [];
    if (entry.rawSyllables && entry.rawSyllables.length > 0) {
      for (const s of entry.rawSyllables) {
        const sStart = getSeekTimeForLyricLine(s.start, offsetMs);
        const sEnd = Math.max(sStart + 0.02, getSeekTimeForLyricLine(s.end, offsetMs));
        alignedSyllables.push({
          text: s.text,
          startTime: sStart,
          endTime: sEnd,
          wordIndex: Math.max(0, Number(s.word_index) || 0),
          spaceAfter: Boolean(s.space_after),
          chords: [],
        });
      }
    }
    const hasSyllables = alignedSyllables.length > 0;

    let words: AlignedLyricWord[];
    if (hasSyllables) {
      // Group syllables strictly by word_index so zero artificial spaces appear inside words
      const wordGroups = new Map<number, AlignedLyricSyllable[]>();
      for (const syl of alignedSyllables) {
        const grp = wordGroups.get(syl.wordIndex) ?? [];
        grp.push(syl);
        wordGroups.set(syl.wordIndex, grp);
      }
      const sortedIndices = Array.from(wordGroups.keys()).sort((a, b) => a - b);
      words = sortedIndices.map((wIdx) => {
        const grp = wordGroups.get(wIdx)!;
        return {
          text: grp.map((s) => s.text).join(""),
          chords: [],
          syllables: grp,
        };
      });
    } else {
      words = entry.rawWords.map((w) => ({
        text: w,
        chords: [],
      }));
    }

    const wordCharStarts: number[] = [];
    let cursor = 0;
    for (const w of words) {
      wordCharStarts.push(cursor);
      cursor += w.text.length + 1;
    }
    const totalChars = Math.max(1, cursor - 1);

    const spanWindow = Math.max(0.4, entry.endTime - entry.startTime);
    const rawLineChords: AlignedWordChord[] = [];

    const attackingChords = chordSpans.filter(
      (c) => c.startTime >= entry.startTime - 0.12 && c.startTime < entry.endTime - 0.05
    );

    const hasEarlyAttack = attackingChords.some(
      (c) => c.startTime <= entry.startTime + Math.min(0.85, spanWindow * 0.25)
    );
    if (!hasEarlyAttack) {
      const sustaining = chordSpans.find(
        (c) => c.startTime < entry.startTime - 0.12 && c.endTime > entry.startTime + 0.15
      );
      if (sustaining) {
        rawLineChords.push({
          chordIndex: sustaining.chordIndex,
          rawChord: sustaining.rawChord,
          startTime: entry.startTime,
          endTime: Math.min(sustaining.endTime, entry.endTime),
          isSustainedIntro: true,
        });
      }
    }

    for (const c of attackingChords) {
      rawLineChords.push({
        chordIndex: c.chordIndex,
        rawChord: c.rawChord,
        startTime: c.startTime,
        endTime: Math.min(c.endTime, entry.endTime),
        isSustainedIntro: false,
      });
    }

    const lineChords: AlignedWordChord[] = [];
    for (const c of rawLineChords) {
      const prev = lineChords[lineChords.length - 1];
      if (prev && prev.rawChord === c.rawChord) {
        prev.endTime = Math.max(prev.endTime, c.endTime);
        continue;
      }
      lineChords.push(c);
    }

    if (hasSyllables) {
      // Decoupled Syllable-Exact Chord Projection:
      // Project each read-only chord event directly onto the exact syllable singing at `c.startTime`.
      let minAllowedSylIdx = 0;
      for (const c of lineChords) {
        let targetSylIdx = minAllowedSylIdx;
        if (c.isSustainedIntro) {
          targetSylIdx = 0;
        } else {
          // 1. Prefer exact syllable containing `c.startTime`
          let containingIdx = -1;
          for (let sIdx = minAllowedSylIdx; sIdx < alignedSyllables.length; sIdx++) {
            const syl = alignedSyllables[sIdx];
            if (c.startTime >= syl.startTime - 0.04 && c.startTime < syl.endTime) {
              containingIdx = sIdx;
              break;
            }
          }
          if (containingIdx >= 0) {
            targetSylIdx = containingIdx;
          } else {
            // 2. Fallback: nearest syllable onset at or after `minAllowedSylIdx`
            let bestIdx = minAllowedSylIdx;
            let bestDist = Infinity;
            for (let sIdx = minAllowedSylIdx; sIdx < alignedSyllables.length; sIdx++) {
              const dist = Math.abs(alignedSyllables[sIdx].startTime - c.startTime);
              if (dist < bestDist) {
                bestDist = dist;
                bestIdx = sIdx;
              }
            }
            targetSylIdx = bestIdx;
          }
        }
        const targetSyl = alignedSyllables[targetSylIdx];
        targetSyl.chords.push(c);
        // Also mirror onto parent word's chord list for summary checks
        const parentWord = words.find((w) => w.syllables?.includes(targetSyl));
        if (parentWord) {
          parentWord.chords.push(c);
        }
        minAllowedSylIdx = targetSylIdx;
      }
    } else {
      let lastUsedWordIdx = -1;
      for (const c of lineChords) {
        const ratio = c.isSustainedIntro
          ? 0
          : Math.max(0, Math.min(0.98, (c.startTime - entry.startTime) / spanWindow));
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
    }

    items.push({
      type: "lyric",
      lineIndex: entry.lineIndex,
      startTime: entry.startTime,
      endTime: entry.endTime,
      rawText: entry.text,
      romanized: entry.romanized,
      sectionLabel: entry.sectionLabel,
      words,
      syllables: alignedSyllables,
      hasSyllables,
      modulationKey: lineModKey,
    });
  }

  // 6. Outro instrumental block after last entry (only if last entry is NOT already explicit Outro)
  const lastEntry = syncedEntries[syncedEntries.length - 1];
  if (!lastEntry.isInstrumental) {
    const outroItem = buildInstrumentalItem(
      "outro-end",
      "Outro",
      lastEntry.endTime,
      effectiveTrackEnd,
      false
    );
    if (outroItem) items.push(outroItem);
  }

  return items;
}

export function getTimelineItemKey(item: CombinedTimelineItem): string {
  return item.type === "lyric" ? `lyric-${item.lineIndex}` : item.id;
}

/**
 * Exclusively determine which single timeline item (either one sung lyric line OR
 * one Intro/Instrumental/Interlude/Solo/Outro break) is active at `timeSec`.
 *
 * STRICT ZERO PREMATURE HIGHLIGHTING ("No Rushing"):
 * - A sung lyric line NEVER activates before `timeSec >= item.startTime`.
 * - During a brief breath pause (e.g. 0.4s–3.4s) after `item.endTime` and before
 *   `nextItem.startTime`, the next line NEVER jumps early!
 * - Instrumental breaks (`>= 3.5s`) activate cleanly and stay exclusive until the
 *   exact moment vocals re-enter.
 */
export function findExclusiveActiveTimelineItem(
  timeline: CombinedTimelineItem[],
  timeSec: number
): ActiveTimelineState {
  const n = timeline.length;
  if (n === 0) return { activeItemKey: null, activeItemIndex: -1 };

  let lastPassedIndex = -1;

  for (let i = 0; i < n; i++) {
    const item = timeline[i];
    const nextItem = i + 1 < n ? timeline[i + 1] : null;
    const isLast = i === n - 1;

    if (item.type === "instrumental") {
      const windowEnd = nextItem
        ? Math.max(item.startTime + 0.1, nextItem.startTime - KARAOKE_LOOKAHEAD_SEC)
        : item.endTime + 1.5;
      if (timeSec >= item.startTime && (isLast || timeSec < windowEnd)) {
        return { activeItemKey: item.id, activeItemIndex: i };
      }
      if (timeSec >= item.startTime) {
        lastPassedIndex = i;
      }
      continue;
    }

    // Sung lyric item: NEVER activates before `item.startTime` (zero premature look-ahead!)
    const vocalStart = item.startTime;
    if (timeSec < vocalStart) {
      break;
    }
    lastPassedIndex = i;

    const lineEndLimit = nextItem
      ? nextItem.type === "instrumental"
        ? Math.max(vocalStart + 0.15, Math.min(nextItem.startTime, item.endTime + 0.15))
        : Math.max(vocalStart + 0.15, Math.min(nextItem.startTime, item.endTime + 0.22))
      : Math.max(vocalStart + 0.15, item.endTime + 0.25);

    if (timeSec >= vocalStart && timeSec < lineEndLimit) {
      return { activeItemKey: `lyric-${item.lineIndex}`, activeItemIndex: i };
    }
  }

  // Inside a brief inter-line breath pause or before the very first line:
  // keep `activeItemIndex` at `lastPassedIndex` (for past/upcoming styling) while
  // `activeItemKey` stays null so the upcoming line NEVER rushes early!
  return { activeItemKey: null, activeItemIndex: lastPassedIndex };
}
