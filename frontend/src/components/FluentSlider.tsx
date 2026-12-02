"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

interface FluentSliderProps {
  /** Normalized level between 0 and 1. */
  value: number;
  /** True when the channel is muted (explicitly or at 0%). */
  muted?: boolean;
  /** True when another channel is soloed so this channel is inactive. */
  dimmed?: boolean;
  /** True when Light Mode is active. */
  isLight: boolean;
  /** Accessible label for screen readers & keyboard navigation. */
  ariaLabel: string;
  /** Called continuously while sliding or adjusting with normalized value in [0, 1]. */
  onChange: (value: number) => void;
  /** Called once a drag, click, key, or wheel gesture completes with final value in [0, 1]. */
  onCommit?: (value: number) => void;
  className?: string;
}

const THUMB_SIZE_PX = 18;
const THUMB_HALF_PX = THUMB_SIZE_PX / 2;

/**
 * Windows 11 Fluent-inspired tactile circular-thumb slider.
 *
 * Features:
 * - Slim 5px rounded rail with crisp active progress fill.
 * - Always-visible 18px elevated circular outer ring with a concentric inner dot
 *   that expands smoothly on hover and compresses subtly while dragging.
 * - Supports pointer drag (with pointer capture), click-to-jump, wheel fine-tuning,
 *   and keyboard arrow stepping with zero text selection.
 */
export function FluentSlider({
  value,
  muted = false,
  dimmed = false,
  isLight,
  ariaLabel,
  onChange,
  onCommit,
  className = "",
}: FluentSliderProps) {
  const sliderRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef<number>(value);
  const onChangeRef = useRef(onChange);
  const onCommitRef = useRef(onCommit);

  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  valueRef.current = clamped;
  onChangeRef.current = onChange;
  onCommitRef.current = onCommit;

  const pct = Math.round(clamped * 100);
  const isInactive = muted || dimmed;

  const computeValueFromClientX = useCallback((clientX: number): number => {
    const el = sliderRef.current;
    if (!el) return valueRef.current;
    const rect = el.getBoundingClientRect();
    const usableWidth = Math.max(1, rect.width - THUMB_SIZE_PX);
    const ratio = (clientX - (rect.left + THUMB_HALF_PX)) / usableWidth;
    const clampedRatio = Math.max(0, Math.min(1, ratio));
    return Math.round(clampedRatio * 100) / 100;
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    e.currentTarget.focus();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Non-blocking on synthetic pointer events
    }
    setIsDragging(true);
    const next = computeValueFromClientX(e.clientX);
    valueRef.current = next;
    onChange(next);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    e.preventDefault();
    const next = computeValueFromClientX(e.clientX);
    if (Math.abs(next - valueRef.current) >= 0.005 || next === 0 || next === 1) {
      valueRef.current = next;
      onChange(next);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setIsDragging(false);
    const finalVal = computeValueFromClientX(e.clientX);
    valueRef.current = finalVal;
    onChange(finalVal);
    onCommit?.(finalVal);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Non-blocking
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.05;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      next = Math.min(1, Math.round((clamped + step) * 100) / 100);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      next = Math.max(0, Math.round((clamped - step) * 100) / 100);
    } else if (e.key === "Home") {
      next = 0;
    } else if (e.key === "End") {
      next = 1;
    }
    if (next !== null) {
      e.preventDefault();
      valueRef.current = next;
      onChange(next);
      onCommit?.(next);
    }
  };

  // Non-passive wheel listener for smooth ±5% fine adjustment with zero browser warnings
  useEffect(() => {
    const el = sliderRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 1 && Math.abs(e.deltaX) < 1) return;
      e.preventDefault();
      const delta = e.deltaY < 0 || e.deltaX > 0 ? 0.05 : -0.05;
      const next = Math.max(
        0,
        Math.min(1, Math.round((valueRef.current + delta) * 100) / 100)
      );
      valueRef.current = next;
      onChangeRef.current(next);
      onCommitRef.current?.(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Rail + fill colors (clean studio monochrome; dimmed subtly when muted/non-soloed)
  const railClass = isLight ? "bg-[var(--progress-track)]" : "bg-white/[0.14]";
  const fillClass = isInactive
    ? isLight
      ? "bg-[var(--text-subdued)]/45"
      : "bg-white/25"
    : "bg-[var(--accent-color)]";

  // Outer thumb ring & concentric inner dot styling
  const outerThumbClass = isLight
    ? "bg-[var(--bg-card)] ring-1 ring-[var(--border-strong)] shadow-[0_1px_4px_rgba(28,26,23,0.18)]"
    : isInactive
      ? "bg-[#2A2A2D] ring-1 ring-white/[0.12] shadow-[0_1px_4px_rgba(0,0,0,0.55)]"
      : "bg-[#353538] ring-1 ring-white/[0.18] shadow-[0_1px_5px_rgba(0,0,0,0.72)]";

  const innerDotClass = isInactive
    ? isLight
      ? "bg-slate-400"
      : "bg-[#71717A]"
    : isLight
      ? "bg-[#0F172A]"
      : "bg-[#FFFFFF]";

  const innerDotScale = isDragging
    ? "scale-[0.76]"
    : isHovered
      ? "scale-[1.22]"
      : "scale-100";

  const fillWidth =
    clamped <= 0.001
      ? "0px"
      : `calc(${THUMB_HALF_PX}px + ${clamped} * (100% - ${THUMB_SIZE_PX}px))`;
  const thumbLeft = `calc(${clamped} * (100% - ${THUMB_SIZE_PX}px))`;

  return (
    <div
      ref={sliderRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={`${pct}%`}
      data-testid="fluent-slider"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerEnter={() => setIsHovered(true)}
      onPointerLeave={() => setIsHovered(false)}
      onKeyDown={handleKeyDown}
      className={`relative flex h-7 w-full cursor-pointer touch-none select-none items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${className}`}
    >
      {/* Slim 5px Track Rail */}
      <div
        className={`relative h-[5px] w-full overflow-hidden rounded-full ${railClass}`}
      >
        <div
          className={`h-full rounded-full ${fillClass} ${
            isDragging ? "" : "transition-[width] duration-75"
          }`}
          style={{ width: fillWidth }}
        />
      </div>

      {/* Always-Visible Windows 11 Fluent Circular Thumb with Concentric Inner Dot */}
      <span
        aria-hidden="true"
        data-testid="fluent-slider-thumb"
        className={`pointer-events-none absolute top-1/2 flex h-[18px] w-[18px] -translate-y-1/2 items-center justify-center rounded-full ${outerThumbClass} ${
          isDragging ? "" : "transition-[left] duration-75"
        }`}
        style={{ left: thumbLeft }}
      >
        <span
          className={`h-[9px] w-[9px] rounded-full transition-transform duration-150 ease-out ${innerDotClass} ${innerDotScale}`}
        />
      </span>
    </div>
  );
}
