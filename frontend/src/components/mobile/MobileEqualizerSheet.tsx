"use client";

import React, { useEffect, useRef, useState } from "react";
import { RotateCcw, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import {
  computeEqAutoPreampDb,
  getEqPresetLabel,
  isEqFlat,
  MOBILE_EQ_BANDS,
  MOBILE_EQ_PRESETS,
  type MobileEqPresetId,
  type MobileEqState,
} from "@/lib/mobile/eqPresets";

interface MobileEqualizerSheetProps {
  open: boolean;
  eqState: MobileEqState;
  onClose: () => void;
  onSelectPreset: (presetId: MobileEqPresetId) => void;
  onChangeBand: (bandIndex: number, gainDb: number) => void;
  onReset: () => void;
}

function formatDb(db: number): string {
  const rounded = Math.round(db * 10) / 10;
  if (Math.abs(rounded) < 0.05) return "0.0 dB";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} dB`;
}

export function MobileEqualizerSheet({
  open,
  eqState,
  onClose,
  onSelectPreset,
  onChangeBand,
  onReset,
}: MobileEqualizerSheetProps) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);
  const [dragY, setDragY] = useState(0);
  const dragStartY = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setRendered(true);
      const raf = window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => setVisible(true));
      });
      return () => window.cancelAnimationFrame(raf);
    }
    setVisible(false);
    setDragY(0);
    const tid = window.setTimeout(() => setRendered(false), 260);
    return () => window.clearTimeout(tid);
  }, [open]);

  if (!rendered) return null;

  const flat = isEqFlat(eqState);
  const autoPreampDb = flat ? 0 : computeEqAutoPreampDb(eqState.gains);
  const activeLabel = getEqPresetLabel(eqState.presetId);

  const handleHeaderTouchStart = (e: React.TouchEvent) => {
    dragStartY.current = e.touches[0]?.clientY ?? null;
  };

  const handleHeaderTouchMove = (e: React.TouchEvent) => {
    if (dragStartY.current === null) return;
    const dy = (e.touches[0]?.clientY ?? 0) - dragStartY.current;
    if (dy > 0) setDragY(Math.min(280, dy));
  };

  const handleHeaderTouchEnd = () => {
    if (dragY > 90) {
      setDragY(0);
      dragStartY.current = null;
      onClose();
      return;
    }
    setDragY(0);
    dragStartY.current = null;
  };

  return (
    <div
      data-mobile-eq-sheet="true"
      className={`fixed inset-0 z-[108] flex flex-col justify-end bg-black/60 backdrop-blur-sm transition-opacity duration-250 ${
        visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
      }`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[86dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl will-change-transform"
        style={{
          paddingBottom: "max(18px, env(safe-area-inset-bottom))",
          transform: visible
            ? `translate3d(0, ${dragY}px, 0)`
            : "translate3d(0, 100%, 0)",
          transition:
            dragY > 0
              ? "none"
              : "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        {/* Drag Handle & Header */}
        <div
          onTouchStart={handleHeaderTouchStart}
          onTouchMove={handleHeaderTouchMove}
          onTouchEnd={handleHeaderTouchEnd}
          className="shrink-0 px-5 pb-3 pt-3"
        >
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)]" />
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
                <SlidersHorizontal className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-extrabold tracking-[-0.02em] text-[var(--text-primary)]">
                  Equalizer
                </h3>
                <p className="truncate text-[11px] font-semibold text-[var(--text-secondary)]">
                  {activeLabel}
                  {flat ? " · True native bypass" : " · Active"}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-mobile-eq-reset="true"
                disabled={flat}
                onClick={onReset}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-[11px] font-bold text-[var(--text-primary)] active:scale-95 disabled:opacity-40"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset (Off)</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Equalizer"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] active:scale-95"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="no-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-3">
          {/* Preset Chips */}
          <div>
            <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--text-subdued)]">
              Presets
            </p>
            <div
              data-mobile-eq-presets="true"
              className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1"
            >
              {MOBILE_EQ_PRESETS.map((preset) => {
                const selected = eqState.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-mobile-eq-preset={preset.id}
                    aria-pressed={selected}
                    onClick={() => onSelectPreset(preset.id)}
                    className={`min-h-[34px] shrink-0 rounded-full border px-3.5 text-xs font-bold transition-all active:scale-95 ${
                      selected
                        ? "border-transparent bg-[var(--accent-color)] text-[var(--accent-foreground)] shadow-sm"
                        : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 5-Band Sliders */}
          <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
            {MOBILE_EQ_BANDS.map((band, idx) => {
              const db = eqState.gains[idx] ?? 0;
              const pct = ((db + 12) / 24) * 100;
              return (
                <div
                  key={band.id}
                  data-mobile-eq-band={band.id}
                  className="flex items-center gap-3"
                >
                  <div className="w-[64px] shrink-0">
                    <p className="text-xs font-extrabold tabular-nums text-[var(--text-primary)]">
                      {band.label}
                    </p>
                    <p className="text-[10px] font-medium text-[var(--text-subdued)]">
                      {band.shortRole}
                    </p>
                  </div>

                  <div
                    className="flex min-h-[34px] flex-1 items-center"
                    onTouchStart={(e) => e.stopPropagation()}
                    onTouchMove={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={db}
                      aria-label={`${band.label} ${band.shortRole} gain`}
                      data-mobile-eq-slider={band.id}
                      onChange={(e) => onChangeBand(idx, Number(e.target.value))}
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full"
                      style={{
                        accentColor: "var(--accent-color)",
                        background: `linear-gradient(90deg, var(--accent-color) ${pct}%, var(--progress-track) ${pct}%)`,
                      }}
                    />
                  </div>

                  <span
                    data-mobile-eq-value={band.id}
                    className={`w-[54px] shrink-0 text-right text-[11px] font-extrabold tabular-nums ${
                      Math.abs(db) >= 0.1
                        ? "text-[var(--accent-text)]"
                        : "text-[var(--text-subdued)]"
                    }`}
                  >
                    {formatDb(db)}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Automatic Headroom / True Bypass Transparency Pill */}
          <div
            data-mobile-eq-headroom="true"
            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 px-3.5 py-2.5 text-[11px]"
          >
            <div className="flex items-center gap-2 text-[var(--text-secondary)]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
              <span>
                {flat
                  ? "Pure native audio path (-1.7 dB peak headroom)"
                  : autoPreampDb < 0
                    ? "Auto headroom + safety peak limiter active"
                    : "Safety peak limiter active (zero clipping)"}
              </span>
            </div>
            {!flat && autoPreampDb < 0 && (
              <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-extrabold tabular-nums text-[var(--accent-text)]">
                {autoPreampDb.toFixed(1)} dB
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
