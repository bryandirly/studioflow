"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { LocateFixed, Sparkles } from "lucide-react";
import type { ChordSegment, KeySegment } from "@/types/studioflow";
import {
  EnharmonicPreference,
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

/**
 * Smoothly aligns a target element inside a scrollable container to the upper ~22%
 * reading zone (so upcoming lyric lines & chord bars have generous look-ahead room).
 */
export function scrollElementToUpperZone(
  container: HTMLElement | null,
  targetEl: HTMLElement | null,
  ratio = 0.22,
  behavior: ScrollBehavior = "smooth"
): void {
  if (!container || !targetEl) return;
  const containerRect = container.getBoundingClientRect();
  const targetRect = targetEl.getBoundingClientRect();
  const targetTopInContent =
    container.scrollTop + (targetRect.top - containerRect.top);
  const desiredScrollTop = Math.max(
    0,
    Math.round(targetTopInContent - container.clientHeight * ratio)
  );
  container.scrollTo({ top: desiredScrollTop, behavior });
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

function getAdaptiveChordFontClass(label: string, beatCount: number): string {
  const len = label.length;
  if (beatCount >= 6) {
    if (len >= 7) return "text-[10px] font-bold tracking-tight";
    if (len >= 5) return "text-[11px] font-extrabold tracking-tight";
    return "text-xs font-extrabold";
  }
  if (beatCount === 5) {
    if (len >= 7) return "text-[11px] font-bold tracking-tight";
    if (len >= 5) return "text-xs font-extrabold tracking-tight";
    return "text-[13px] font-extrabold";
  }
  if (len >= 8) return "text-[11px] font-bold tracking-tight";
  if (len >= 5) return "text-xs font-extrabold";
  return "text-sm font-extrabold";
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
  liveTimeSec,
  transposeSemitones,
  enharmonicPref,
  isLight,
  variant,
  onSeek,
}: MobileChordifyGridProps) {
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
    }, 950);
  };

  // Auto-scroll smoothly into upper ~22% reading zone when not manually paused
  useEffect(() => {
    if (manualScrollPaused || activeBeatIndex < 0) return;
    const container = containerRef.current;
    if (!container) return;

    if (variant === "strip") {
      const beatNode = beatRefs.current.get(activeBeatIndex);
      if (!beatNode) return;
      const targetLeft = Math.max(
        0,
        beatNode.offsetLeft - container.clientWidth * 0.22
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
    scrollElementToUpperZone(container, barNode, 0.22, "smooth");
  }, [activeBeatIndex, activeBar, manualScrollPaused, variant]);

  const handleManualScroll = () => {
    if (programmaticScrollRef.current) return;
    if (variant === "grid" && !manualScrollPaused) {
      setManualScrollPaused(true);
    }
  };

  const handleResync = () => {
    setManualScrollPaused(false);
    const container = containerRef.current;
    if (activeBar >= 0 && container) {
      const barNode = barRefs.current.get(activeBar);
      if (barNode) {
        markProgrammaticScroll();
        scrollElementToUpperZone(container, barNode, 0.22, "smooth");
      }
    }
  };

  const barBg = isLight
    ? "border-[#1C1B18]/12 bg-[#1C1B18]/[0.04]"
    : "border-white/10 bg-white/[0.04]";
  const barActiveBg = "border-[var(--accent-border)] bg-[var(--accent-soft)]";
  const beatIdleBg = isLight
    ? "bg-[#EFECE6]/85 text-[#1C1B18]"
    : "bg-black/35 text-white/92";
  const mutedText = isLight ? "text-[#5C5851]" : "text-white/50";

  // Compact Horizontal Top Beat Strip (for Combined Lyrics + Chords mode)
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
                    className={`min-w-[36px] whitespace-nowrap rounded-lg px-2 py-1 text-center text-xs font-extrabold transition-all active:scale-95 ${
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

  // Full Beat-Synced Chordify Measure Grid:
  // Portrait phones (<640px) use 1 FULL-WIDTH bar per row with dynamic columns strictly matching
  // each measure's detected beat count — ZERO chord truncation (`...`) and ZERO orphan beat wraps!
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={containerRef}
        data-mobile-chordify-grid="true"
        onScroll={handleManualScroll}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-3.5 pb-[55vh] pt-3"
      >
        <div
          data-mobile-chord-grid-layout="true"
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
        >
          {measures.map((measure) => {
            const isBarActive = measure.bar === activeBar;
            const modKeyLabel = measure.modulationKey
              ? transposeKey(
                  measure.modulationKey,
                  transposeSemitones,
                  enharmonicPref
                )
              : null;
            const beatCount = Math.max(1, measure.beats.length);

            return (
              <div
                key={measure.bar}
                ref={(el) => {
                  barRefs.current.set(measure.bar, el);
                }}
                data-mobile-chord-bar={measure.bar}
                data-mobile-chord-bar-active={isBarActive ? "true" : undefined}
                data-beat-count={beatCount}
                className={`flex flex-col gap-2 rounded-2xl border p-2.5 transition-colors ${
                  isBarActive ? barActiveBg : barBg
                }`}
              >
                <div className="flex items-center justify-between gap-1 px-0.5">
                  <span
                    className={`text-[11px] font-bold tabular-nums ${
                      isBarActive ? "text-[var(--accent-text)]" : mutedText
                    }`}
                  >
                    Bar {measure.bar}
                  </span>
                  {modKeyLabel && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-extrabold text-[var(--accent-text)]">
                      <Sparkles className="h-2.5 w-2.5" />
                      {modKeyLabel}
                    </span>
                  )}
                </div>

                <div
                  data-mobile-bar-beats-row="true"
                  className="grid gap-1.5"
                  style={{
                    gridTemplateColumns: `repeat(${beatCount}, minmax(0, 1fr))`,
                  }}
                >
                  {measure.beats.map((cell) => {
                    const isActive = cell.index === activeBeatIndex;
                    const label = cell.isRest
                      ? "—"
                      : transposeChord(
                          cell.rawChord,
                          transposeSemitones,
                          enharmonicPref
                        );
                    const displayed =
                      cell.isChange || isActive || cell.isRest ? label : "·";
                    const fontClass =
                      displayed === "·"
                        ? "text-sm font-extrabold"
                        : getAdaptiveChordFontClass(displayed, beatCount);

                    return (
                      <button
                        key={cell.index}
                        ref={(el) => {
                          beatRefs.current.set(cell.index, el);
                        }}
                        type="button"
                        data-mobile-chord-cell="true"
                        onClick={() => onSeek(cell.startTime)}
                        className={`flex min-h-[46px] items-center justify-center rounded-xl px-1 text-center leading-tight transition-all active:scale-95 ${fontClass} ${
                          isActive
                            ? "bg-[var(--accent-color)] text-[var(--accent-foreground)] shadow-sm"
                            : cell.isChange
                              ? beatIdleBg
                              : isLight
                                ? "bg-[#1C1B18]/[0.04] text-[#5C5851]/70"
                                : "bg-white/[0.03] text-white/35"
                        }`}
                      >
                        <span className="whitespace-nowrap">{displayed}</span>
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
