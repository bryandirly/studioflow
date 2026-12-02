"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownCircle, ArrowRightCircle, Sparkles } from "lucide-react";
import type { ChordSegment, KeySegment } from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import {
  EnharmonicPreference,
  parseBeatsPerBar,
  transposeChord,
  transposeKey,
} from "@/lib/chordTranspose";

export type ChordifyLayout = "horizontal" | "vertical";

/** Crisp inline SVG musical quarter rest (𝄽) guaranteed consistent across OS fonts */
export function QuarterRestIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 36"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M10.2 3.2c.6-.5 1.5-.3 1.9.3l4.2 6.3c.4.6.3 1.5-.2 2l-3.6 3.7c-.5.5-.5 1.3 0 1.8l4.1 4.2c.6.6.4 1.6-.3 2-1.8 1-3.3 2.2-3.5 3.6-.2 1.2.4 2.4 1.5 3.3.5.4.5 1.2 0 1.6-.5.4-1.2.4-1.7 0-2.1-1.6-3.2-3.8-2.9-6 .3-2.1 1.7-3.8 3.6-5.1l-3.1-3.1c-1.2-1.2-1.2-3.1 0-4.3l3.1-3.2-3.4-5.1c-.4-.6-.3-1.4.3-1.9z" />
    </svg>
  );
}

export interface ChordifyBeatCell {
  index: number;
  bar: number;
  beat: number;
  startTime: number;
  endTime: number;
  rawChord: string;
  isRest: boolean;
  isChange: boolean;
}

export interface ChordifyMeasure {
  bar: number;
  startTime: number;
  endTime: number;
  beats: ChordifyBeatCell[];
  modulationKey: string | null;
}

export function buildChordifyMeasures(
  chords: ChordSegment[],
  keySegments: KeySegment[]
): ChordifyMeasure[] {
  if (!chords || chords.length === 0) return [];

  // Map modulation bar starts (all segments after opening key)
  const modulationByBar = new Map<number, string>();
  for (let i = 1; i < keySegments.length; i++) {
    const seg = keySegments[i];
    if (seg.key && seg.key !== keySegments[i - 1].key) {
      modulationByBar.set(seg.start_bar, seg.key);
    }
  }

  const byBar = new Map<number, ChordifyMeasure>();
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

interface ChordifyGridProps {
  chords: ChordSegment[];
  keySegments: KeySegment[];
  timeSignature: string | null | undefined;
  currentTime: number;
  transposeSemitones: number;
  enharmonicPref: EnharmonicPreference;
  layout: ChordifyLayout;
  variant?: "panel" | "fullscreen";
  compact?: boolean;
  onSeek: (timeSec: number) => void;
}

/** Fast O(log N) lookup for the active beat slot at `timeSec` (strictly contiguous [start_time, end_time)) */
export function findActiveChordBeatIndex(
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

export function ChordifyGrid({
  chords,
  keySegments,
  timeSignature,
  currentTime,
  transposeSemitones,
  enharmonicPref,
  layout,
  variant = "panel",
  compact = false,
  onSeek,
}: ChordifyGridProps) {
  const { isPlaying, getPreciseAudioTime, chordOffsetMs } = usePlayer();
  const { resolvedTheme } = useTheme();
  const isFullscreen = variant === "fullscreen";
  const isLight = !isFullscreen && resolvedTheme === "light";
  const beatsPerBar = parseBeatsPerBar(timeSignature);

  const measures = useMemo(
    () => buildChordifyMeasures(chords, keySegments),
    [chords, keySegments]
  );

  // Zero-lag 60fps audio clock while playing; updates React state ONLY when integer beat index changes
  const [activeBeatIndex, setActiveBeatIndex] = useState<number>(() =>
    findActiveChordBeatIndex(chords, currentTime + chordOffsetMs / 1000)
  );

  useEffect(() => {
    const offsetSec = chordOffsetMs / 1000;
    if (!isPlaying) {
      const idx = findActiveChordBeatIndex(chords, currentTime + offsetSec);
      setActiveBeatIndex((prev) => (prev === idx ? prev : idx));
      return;
    }

    let rafId = 0;
    const tick = () => {
      const idx = findActiveChordBeatIndex(
        chords,
        getPreciseAudioTime() + offsetSec
      );
      setActiveBeatIndex((prev) => (prev === idx ? prev : idx));
      rafId = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(rafId);
  }, [chords, currentTime, chordOffsetMs, isPlaying, getPreciseAudioTime]);

  const activeBar =
    activeBeatIndex >= 0 ? chords[activeBeatIndex]?.bar ?? -1 : -1;

  // Measure vertical container width so bars/row adapts cleanly to resizable columns (4 -> 2 -> 1)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [colsPerRow, setColsPerRow] = useState<number>(4);
  const [manualScrollPaused, setManualScrollPaused] = useState(false);

  const beatRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map());
  const barRefs = useRef<Map<number, HTMLDivElement | null>>(new Map());
  const programmaticScrollRef = useRef(false);
  const resumeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || layout !== "vertical") return;

    const computeCols = (width: number) => {
      // Slightly wider minimum bar width when time signature has 5+ beats per bar (e.g. 6/8)
      const wideBar = beatsPerBar >= 5;
      if (width >= (wideBar ? 1120 : 940)) return 4;
      if (width >= (wideBar ? 620 : 500)) return 2;
      return 1;
    };

    setColsPerRow(computeCols(el.clientWidth));
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.clientWidth;
      setColsPerRow(computeCols(w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [layout, beatsPerBar]);

  // Reset scroll pause when track/layout switches
  useEffect(() => {
    setManualScrollPaused(false);
  }, [layout, chords.length]);

  // Auto-scroll smoothly in Horizontal (rightward playhead focus) OR Vertical (downward)
  useEffect(() => {
    if (manualScrollPaused || activeBeatIndex < 0) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    if (layout === "horizontal") {
      const beatNode = beatRefs.current.get(activeBeatIndex);
      if (!beatNode) return;
      const targetLeft = Math.max(
        0,
        beatNode.offsetLeft - container.clientWidth * 0.28
      );
      if (Math.abs(container.scrollLeft - targetLeft) < 6) return;
      programmaticScrollRef.current = true;
      container.scrollTo({ left: targetLeft, behavior: "smooth" });
      const tid = window.setTimeout(() => {
        programmaticScrollRef.current = false;
      }, 420);
      return () => window.clearTimeout(tid);
    }

    if (activeBar < 0) return;
    const barNode = barRefs.current.get(activeBar);
    if (!barNode) return;
    programmaticScrollRef.current = true;
    barNode.scrollIntoView({ behavior: "smooth", block: "center" });
    const tid = window.setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 420);
    return () => window.clearTimeout(tid);
  }, [activeBeatIndex, activeBar, layout, manualScrollPaused]);

  const markManualScroll = () => {
    if (programmaticScrollRef.current) return;
    setManualScrollPaused(true);
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
    }
    resumeTimerRef.current = window.setTimeout(() => {
      setManualScrollPaused(false);
    }, 6500);
  };

  // Convenient vertical-wheel -> horizontal-scroll translation in Horizontal mode
  const handleHorizontalWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (layout !== "horizontal") return;
    const el = scrollContainerRef.current;
    if (!el) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      el.scrollLeft += e.deltaY;
      markManualScroll();
    }
  };

  const renderBeatBox = (
    beat: ChordifyBeatCell,
    measure: ChordifyMeasure,
    isRowStartBeat: boolean
  ) => {
    const isBeatActive = beat.index === activeBeatIndex;
    const showChordText =
      !beat.isRest &&
      (beat.isChange ||
        isRowStartBeat ||
        (measure.modulationKey !== null && beat.beat === 1));

    const label = !beat.isRest
      ? transposeChord(beat.rawChord, transposeSemitones, enharmonicPref)
      : "";

    // Dynamic typography sizing so complex extensions/slash chords (Am7b5, F#m9/C#, D#sus2) stay legible
    const labelSizeClass = compact
      ? label.length >= 6
        ? "text-[11px]"
        : "text-xs"
      : label.length >= 7
        ? "text-[11px] sm:text-xs"
        : label.length >= 5
          ? "text-xs sm:text-[13px]"
          : "text-sm sm:text-[15px]";

    const boxHeightClass = compact
      ? "h-10 min-w-[48px] px-1.5"
      : layout === "horizontal"
        ? "h-14 min-w-[66px] sm:min-w-[74px] px-1.5"
        : "h-12 sm:h-14 w-full px-1";

    let surfaceClass = "";
    if (isBeatActive) {
      // Crisp neutral monochrome active beat highlight (zero blue tint, zero marble texture)
      surfaceClass = isLight
        ? "border-[#0F172A] bg-[#0F172A] text-[#FFFFFF] shadow-sm"
        : "border-[#FFFFFF] bg-[#F4F4F5] text-[#09090B] shadow-sm";
    } else if (beat.isRest) {
      surfaceClass = isLight
        ? "border-slate-900/[0.08] bg-[#E9ECF1]/85 text-slate-400 hover:border-slate-900/20 hover:text-slate-600"
        : "border-white/[0.06] bg-[#0F0F0F] text-[#52525B] hover:border-white/15 hover:text-[#71717A]";
    } else if (showChordText) {
      surfaceClass = isLight
        ? "border-slate-900/10 bg-[#F4F5F7] text-[#1E293B] hover:border-slate-900/25 hover:bg-[#E9ECF1]"
        : "border-white/10 bg-[#1C1C1C] text-[#D4D4D8] hover:border-white/25 hover:bg-[#242424] hover:text-[#FFFFFF]";
    } else {
      // Sustaining beat box (clean matte empty slot showing rhythmic duration)
      surfaceClass = isLight
        ? "border-slate-900/[0.07] bg-[#F8FAFC] text-slate-400 hover:border-slate-900/20 hover:bg-[#EEF2F6]"
        : "border-white/[0.07] bg-[#161616] text-[#71717A] hover:border-white/20 hover:bg-[#1E1E1E]";
    }

    return (
      <button
        key={`${measure.bar}-${beat.beat}-${beat.index}`}
        ref={(el) => {
          beatRefs.current.set(beat.index, el);
        }}
        type="button"
        onClick={() => {
          setManualScrollPaused(false);
          onSeek(beat.startTime);
        }}
        aria-label={
          beat.isRest
            ? `Bar ${measure.bar} Beat ${beat.beat}: Rest`
            : `Bar ${measure.bar} Beat ${beat.beat}: ${label}`
        }
        className={`group/beat relative flex select-none items-center justify-center rounded-lg border font-bold tracking-[-0.02em] transition-all duration-150 ${boxHeightClass} ${surfaceClass}`}
      >
        {beat.isRest ? (
          <QuarterRestIcon
            className={compact ? "h-3.5 w-3.5 opacity-80" : "h-4 w-4 opacity-80"}
          />
        ) : showChordText ? (
          <span
            className={`whitespace-nowrap leading-none ${labelSizeClass} ${
              !beat.isChange && !isBeatActive ? "opacity-65" : ""
            }`}
          >
            {label}
          </span>
        ) : (
          <span
            className={`h-1.5 w-1.5 rounded-full transition-opacity ${
              isBeatActive
                ? isLight
                  ? "bg-[#FFFFFF] opacity-100"
                  : "bg-[#09090B] opacity-100"
                : "bg-current opacity-20 group-hover/beat:opacity-55"
            }`}
          />
        )}
      </button>
    );
  };

  if (layout === "horizontal") {
    return (
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div
          ref={scrollContainerRef}
          onScroll={markManualScroll}
          onWheel={handleHorizontalWheel}
          className={`mb-scroll overflow-x-auto overflow-y-hidden ${
            compact ? "px-4 py-2.5 sm:px-6" : "flex flex-1 items-center px-5 py-6 sm:px-7"
          }`}
        >
          <div className="inline-flex items-end gap-1.5 pr-24">
            {measures.map((measure) => {
              const isBarActive = measure.bar === activeBar;
              const transposedMod = measure.modulationKey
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
                  className={`flex shrink-0 flex-col border-l-[2.5px] pl-1.5 transition-colors ${
                    isBarActive
                      ? isLight
                        ? "border-[#0F172A]/90"
                        : "border-[#FFFFFF]/90"
                      : isLight
                        ? "border-slate-900/25"
                        : "border-white/25"
                  }`}
                >
                  {/* Tiny Bar Number + Optional Monochrome Inline Modulation Pill */}
                  <div className="mb-1 flex min-h-[16px] items-center gap-1.5 px-0.5">
                    <span
                      className={`text-[10px] font-semibold tabular-nums leading-none ${
                        isBarActive
                          ? isLight
                            ? "text-[#0F172A]"
                            : "text-[#FFFFFF]"
                          : isLight
                            ? "text-slate-400"
                            : "text-[#71717A]"
                      }`}
                    >
                      {measure.bar}
                    </span>
                    {transposedMod && (
                      <span
                        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[9px] font-bold leading-none ${
                          isLight
                            ? "border-slate-900/20 bg-[#0F172A] text-[#FFFFFF]"
                            : "border-white/20 bg-[#27272A] text-[#F4F4F5]"
                        }`}
                      >
                        <Sparkles className="h-2.5 w-2.5 shrink-0" />
                        Mod → {transposedMod}
                      </span>
                    )}
                  </div>

                  {/* Beat Boxes inside Measure */}
                  <div className="flex items-center gap-1">
                    {measure.beats.map((beat) =>
                      renderBeatBox(beat, measure, false)
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {!compact && manualScrollPaused && activeBeatIndex >= 0 && (
          <button
            type="button"
            onClick={() => setManualScrollPaused(false)}
            className={`absolute bottom-4 right-4 inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[11px] font-semibold shadow-xl backdrop-blur-md transition-transform hover:scale-105 ${
              isLight
                ? "border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                : "border-white/15 bg-[#242424] text-[#F4F4F5] hover:bg-[#2E2E2E]"
            }`}
          >
            <ArrowRightCircle className="h-3.5 w-3.5" />
            Sync to playback
          </button>
        )}
      </div>
    );
  }

  // VERTICAL MODE: Wrapping downward Chordify beat-box bars (4 / 2 / 1 bars per row)
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollContainerRef}
        onScroll={markManualScroll}
        className="mb-scroll min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6"
      >
        <div
          className="mx-auto grid max-w-6xl gap-x-2 gap-y-4"
          style={{
            gridTemplateColumns: `repeat(${colsPerRow}, minmax(0, 1fr))`,
          }}
        >
          {measures.map((measure, mIdx) => {
            const isBarActive = measure.bar === activeBar;
            const isStartOfWrappedRow = mIdx % colsPerRow === 0;
            const transposedMod = measure.modulationKey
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
                className={`flex min-w-0 flex-col border-l-[2.5px] pl-1.5 transition-colors ${
                  isBarActive
                    ? isLight
                      ? "border-[#0F172A]/90"
                      : "border-[#FFFFFF]/90"
                    : isLight
                      ? "border-slate-900/25"
                      : "border-white/25"
                }`}
              >
                {/* Tiny Bar Number + Monochrome Inline Modulation Marker Pill */}
                <div className="mb-1 flex min-h-[18px] items-center justify-between gap-1.5 px-0.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`text-[10px] font-semibold tabular-nums leading-none ${
                        isBarActive
                          ? isLight
                            ? "text-[#0F172A]"
                            : "text-[#FFFFFF]"
                          : isLight
                            ? "text-slate-400"
                            : "text-[#71717A]"
                      }`}
                    >
                      {measure.bar}
                    </span>
                    {transposedMod && (
                      <span
                        className={`inline-flex items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[9px] font-bold leading-none ${
                          isLight
                            ? "border-slate-900/20 bg-[#0F172A] text-[#FFFFFF]"
                            : "border-white/20 bg-[#27272A] text-[#F4F4F5]"
                        }`}
                      >
                        <Sparkles className="h-2.5 w-2.5 shrink-0" />
                        Modulation → {transposedMod}
                      </span>
                    )}
                  </div>
                </div>

                {/* Equal-Width Beat Boxes Matching Detected Time Signature */}
                <div
                  className="grid gap-1"
                  style={{
                    gridTemplateColumns: `repeat(${Math.max(1, measure.beats.length)}, minmax(0, 1fr))`,
                  }}
                >
                  {measure.beats.map((beat, bIdx) =>
                    renderBeatBox(
                      beat,
                      measure,
                      isStartOfWrappedRow && bIdx === 0
                    )
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {manualScrollPaused && activeBar >= 0 && (
        <button
          type="button"
          onClick={() => setManualScrollPaused(false)}
          className={`absolute bottom-5 right-6 inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold shadow-xl backdrop-blur-md transition-transform hover:scale-105 ${
            isLight
              ? "border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              : "border-white/15 bg-[#242424] text-[#F4F4F5] hover:bg-[#2E2E2E]"
          }`}
        >
          <ArrowDownCircle className="h-3.5 w-3.5" />
          Sync to playback
        </button>
      )}
    </div>
  );
}
