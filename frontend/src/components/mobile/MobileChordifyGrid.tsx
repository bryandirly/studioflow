"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { LocateFixed, Sparkles } from "lucide-react";
import type { ChordSegment, KeySegment } from "@/types/studioflow";
import {
  EnharmonicPreference,
  parseBeatsPerBar,
  transposeChord,
  transposeKey,
} from "@/lib/chordTranspose";

export interface MobileChordBeatCell {
  index: number;
  bar: number;
  beat: number;
  startTime: number;
  endTime: number;
  rawChord: string;
  isRest: boolean;
  isChange: boolean;
}

export interface MobileChordMeasure {
  bar: number;
  startTime: number;
  endTime: number;
  beats: MobileChordBeatCell[];
  modulationKey: string | null;
}

export function buildMobileChordMeasures(
  chords: ChordSegment[],
  keySegments: KeySegment[]
): MobileChordMeasure[] {
  if (!chords || chords.length === 0) return [];

  const modulationByBar = new Map<number, string>();
  for (let i = 1; i < keySegments.length; i++) {
    const seg = keySegments[i];
    if (seg.key && seg.key !== keySegments[i - 1].key) {
      modulationByBar.set(seg.start_bar, seg.key);
    }
  }

  const byBar = new Map<number, MobileChordMeasure>();
  const order: number[] = [];
  let prevRaw = "";

  chords.forEach((seg, index) => {
    const raw = (seg.chord || "N").trim();
    const isRest = !raw || raw === "N" || raw === "X" || raw === "-";
    const isChange = !isRest && (index === 0 || raw !== prevRaw);
    prevRaw = isRest ? "__REST__" : raw;

    let measure = byBar.get(seg.bar);
    if (!measure) {
      measure = {
        bar: seg.bar,
        startTime: seg.start_time,
        endTime: seg.end_time,
        beats: [],
        modulationKey: modulationByBar.get(seg.bar) ?? null,
      };
      byBar.set(seg.bar, measure);
      order.push(seg.bar);
    }
    measure.endTime = Math.max(measure.endTime, seg.end_time);
    measure.beats.push({
      index,
      bar: seg.bar,
      beat: seg.beat,
      startTime: seg.start_time,
      endTime: seg.end_time,
      rawChord: raw,
      isRest,
      isChange,
    });
  });

  return order.map((b) => byBar.get(b)!);
}

export function findMobileActiveBeatIndex(
  chords: ChordSegment[],
  timeSec: number
): number {
  const n = chords.length;
  if (n === 0) return -1;
  if (timeSec < chords[0].start_time) return -1;
  if (timeSec >= chords[n - 1].start_time) {
    return timeSec <= chords[n - 1].end_time + 0.5 ? n - 1 : -1;
  }

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const seg = chords[mid];
    if (timeSec < seg.start_time) {
      hi = mid - 1;
    } else if (timeSec >= seg.end_time) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

interface MobileChordifyGridProps {
  trackId: string;
  chords: ChordSegment[];
  keySegments: KeySegment[];
  timeSignature: string | null | undefined;
  liveTimeSec: number;
  transposeSemitones: number;
  enharmonicPref: EnharmonicPreference;
  isLight: boolean;
  variant: "grid" | "strip";
  onSeek: (timeSec: number) => void;
}

export function MobileChordifyGrid({
  trackId,
  chords,
  keySegments,
  timeSignature,
  liveTimeSec,
  transposeSemitones,
  enharmonicPref,
  isLight,
  variant,
  onSeek,
}: MobileChordifyGridProps) {
  const beatsPerBar = parseBeatsPerBar(timeSignature);
  const measures = useMemo(
    () => buildMobileChordMeasures(chords, keySegments),
    [chords, keySegments]
  );

  const activeBeatIndex = useMemo(
    () => findMobileActiveBeatIndex(chords, liveTimeSec),
    [chords, liveTimeSec]
  );
  const activeBar =
    activeBeatIndex >= 0 ? chords[activeBeatIndex]?.bar ?? -1 : -1;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const barRefs = useRef<Map<number, HTMLDivElement | null>>(new Map());
  const beatRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map());
  const programmaticScrollRef = useRef(false);
  const progTimerRef = useRef<number | null>(null);

  const [manualScrollPaused, setManualScrollPaused] = useState(false);

  // Reset auto-sync when switching songs or variant
  useEffect(() => {
    setManualScrollPaused(false);
  }, [trackId, variant]);

  useEffect(() => {
    return () => {
      if (progTimerRef.current) window.clearTimeout(progTimerRef.current);
    };
  }, []);

  const markProgrammaticScroll = () => {
    programmaticScrollRef.current = true;
    if (progTimerRef.current) window.clearTimeout(progTimerRef.current);
    progTimerRef.current = window.setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 450);
  };

  // Auto-scroll smoothly when not manually paused
  useEffect(() => {
    if (manualScrollPaused || activeBeatIndex < 0) return;
    const container = containerRef.current;
    if (!container) return;

    if (variant === "strip") {
      const beatNode = beatRefs.current.get(activeBeatIndex);
      if (!beatNode) return;
      const targetLeft = Math.max(
        0,
        beatNode.offsetLeft - container.clientWidth * 0.25
      );
      if (Math.abs(container.scrollLeft - targetLeft) < 8) return;
      markProgrammaticScroll();
      container.scrollTo({ left: targetLeft, behavior: "smooth" });
      return;
    }

    if (activeBar < 0) return;
    const barNode = barRefs.current.get(activeBar);
    if (!barNode) return;
    markProgrammaticScroll();
    barNode.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [activeBeatIndex, activeBar, manualScrollPaused, variant]);

  const handleManualScroll = () => {
    if (programmaticScrollRef.current) return;
    if (variant === "grid" && !manualScrollPaused) {
      setManualScrollPaused(true);
    }
  };

  const handleResync = () => {
    setManualScrollPaused(false);
    if (activeBar >= 0) {
      const barNode = barRefs.current.get(activeBar);
      if (barNode) {
        markProgrammaticScroll();
        barNode.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  };

  const barBg = isLight
    ? "border-[#1C1B18]/12 bg-[#1C1B18]/[0.04]"
    : "border-white/10 bg-white/[0.04]";
  const barActiveBg = isLight
    ? "border-[var(--accent-border)] bg-[var(--accent-soft)]"
    : "border-[var(--accent-border)] bg-[var(--accent-soft)]";
  const beatIdleBg = isLight
    ? "bg-[#EFECE6]/75 text-[#1C1B18]"
    : "bg-black/30 text-white/90";
  const mutedText = isLight ? "text-[#5C5851]" : "text-white/50";

  // Compact Horizontal Top Beat Strip (for `Both` mode)
  if (variant === "strip") {
    return (
      <div
        ref={containerRef}
        data-mobile-chord-strip="true"
        className={`no-scrollbar flex shrink-0 items-center gap-2 overflow-x-auto border-b px-4 py-2 ${
          isLight
            ? "border-[#1C1B18]/10 bg-[#1C1B18]/[0.03]"
            : "border-white/10 bg-black/25"
        }`}
      >
        {measures.map((measure) => {
          const isBarActive = measure.bar === activeBar;
          return (
            <div
              key={measure.bar}
              className={`flex shrink-0 items-center gap-1 rounded-xl border px-2 py-1.5 transition-colors ${
                isBarActive ? barActiveBg : barBg
              }`}
            >
              <span
                className={`mr-0.5 text-[10px] font-bold tabular-nums ${mutedText}`}
              >
                {measure.bar}
              </span>
              {measure.beats.map((cell) => {
                const isActive = cell.index === activeBeatIndex;
                const label = cell.isRest
                  ? "—"
                  : transposeChord(
                      cell.rawChord,
                      transposeSemitones,
                      enharmonicPref
                    );
                return (
                  <button
                    key={cell.index}
                    ref={(el) => {
                      beatRefs.current.set(cell.index, el);
                    }}
                    type="button"
                    onClick={() => onSeek(cell.startTime)}
                    className={`min-w-[34px] rounded-lg px-1.5 py-1 text-center text-xs font-extrabold transition-all active:scale-95 ${
                      isActive
                        ? "bg-[var(--accent-color)] text-[var(--accent-foreground)] shadow-sm"
                        : cell.isChange
                          ? beatIdleBg
                          : `${mutedText} bg-transparent`
                    }`}
                  >
                    {cell.isChange || isActive || cell.isRest ? label : "·"}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    );
  }

  // Full Beat-Synced Chordify Measure Grid (for `Chords` only mode — 2 bars per row on portrait phone)
  const beatColsClass =
    beatsPerBar === 3
      ? "grid-cols-3"
      : beatsPerBar >= 6
        ? "grid-cols-3"
        : beatsPerBar === 2
          ? "grid-cols-2"
          : "grid-cols-4";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={containerRef}
        data-mobile-chordify-grid="true"
        onScroll={handleManualScroll}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-3.5 pb-20 pt-3"
      >
        <div className="grid grid-cols-2 gap-2">
          {measures.map((measure) => {
            const isBarActive = measure.bar === activeBar;
            const modKeyLabel = measure.modulationKey
              ? transposeKey(
                  measure.modulationKey,
                  transposeSemitones,
                  enharmonicPref
                )
              : null;

            return (
              <div
                key={measure.bar}
                ref={(el) => {
                  barRefs.current.set(measure.bar, el);
                }}
                data-mobile-chord-bar={measure.bar}
                className={`flex flex-col gap-1.5 rounded-2xl border p-2 transition-colors ${
                  isBarActive ? barActiveBg : barBg
                }`}
              >
                <div className="flex items-center justify-between gap-1 px-0.5">
                  <span
                    className={`text-[10px] font-bold tabular-nums ${
                      isBarActive ? "text-[var(--accent-text)]" : mutedText
                    }`}
                  >
                    Bar {measure.bar}
                  </span>
                  {modKeyLabel && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9px] font-extrabold text-[var(--accent-text)]">
                      <Sparkles className="h-2.5 w-2.5" />
                      {modKeyLabel}
                    </span>
                  )}
                </div>

                <div className={`grid ${beatColsClass} gap-1`}>
                  {measure.beats.map((cell) => {
                    const isActive = cell.index === activeBeatIndex;
                    const label = cell.isRest
                      ? "—"
                      : transposeChord(
                          cell.rawChord,
                          transposeSemitones,
                          enharmonicPref
                        );
                    return (
                      <button
                        key={cell.index}
                        ref={(el) => {
                          beatRefs.current.set(cell.index, el);
                        }}
                        type="button"
                        onClick={() => onSeek(cell.startTime)}
                        className={`flex min-h-[42px] items-center justify-center rounded-xl px-1 text-center text-[11px] font-extrabold leading-tight transition-all active:scale-95 ${
                          isActive
                            ? "bg-[var(--accent-color)] text-[var(--accent-foreground)] shadow-sm"
                            : cell.isChange
                              ? beatIdleBg
                              : isLight
                                ? "bg-[#1C1B18]/[0.04] text-[#5C5851]/70"
                                : "bg-white/[0.03] text-white/35"
                        }`}
                      >
                        <span className="truncate">
                          {cell.isChange || isActive || cell.isRest ? label : "·"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Floating Sync to Playback Pill */}
      <div
        className={`pointer-events-none absolute bottom-3 left-0 right-0 flex justify-center transition-all duration-200 ${
          manualScrollPaused
            ? "translate-y-0 opacity-100"
            : "translate-y-3 opacity-0"
        }`}
      >
        <button
          type="button"
          data-mobile-sync-playback="true"
          onClick={handleResync}
          tabIndex={manualScrollPaused ? 0 : -1}
          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[var(--accent-color)] px-4 text-xs font-extrabold text-[var(--accent-foreground)] shadow-xl active:scale-95 ${
            manualScrollPaused ? "pointer-events-auto" : "pointer-events-none"
          }`}
        >
          <LocateFixed className="h-3.5 w-3.5" />
          <span>Sync to playback</span>
        </button>
      </div>
    </div>
  );
}
