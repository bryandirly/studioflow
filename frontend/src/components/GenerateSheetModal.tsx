"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircle2,
  FileMusic,
  Guitar,
  Layers,
  Loader2,
  Mic2,
  Piano,
  Sparkles,
  Waves,
  X,
} from "lucide-react";
import type {
  SheetInstrument,
  Track,
  TrackSheetItem,
  TrackStems,
} from "@/types/studioflow";

export const SHEET_INSTRUMENT_OPTIONS: Array<{
  id: SheetInstrument;
  label: string;
  clefNote: string;
  description: string;
  icon: typeof Piano;
}> = [
  {
    id: "piano",
    label: "Piano",
    clefNote: "Grand Staff (Treble + Bass)",
    description: "Splits around Middle C (C4) into right-hand & left-hand staves.",
    icon: Piano,
  },
  {
    id: "vocals",
    label: "Vocals",
    clefNote: "Melodic Treble Clef",
    description: "Clean single-line vocal melody with ghost harmonics filtered out.",
    icon: Mic2,
  },
  {
    id: "guitar",
    label: "Guitar",
    clefNote: "Treble Clef",
    description: "Isolated acoustic or electric guitar lead & chord voicings.",
    icon: Guitar,
  },
  {
    id: "bass",
    label: "Bass",
    clefNote: "Bass Clef",
    description: "Isolated low-register bassline engraved cleanly in Bass Clef.",
    icon: Waves,
  },
  {
    id: "other",
    label: "Other",
    clefNote: "Treble Clef",
    description: "Strings, brass, synths, and orchestral melodic layers.",
    icon: Sparkles,
  },
  {
    id: "full_mix",
    label: "Full Mix",
    clefNote: "Direct Transcription",
    description: "Transcribes the full audio track directly without stem separation.",
    icon: Layers,
  },
];

interface InstrumentPickerGridProps {
  selectedInstrument: SheetInstrument;
  onSelect: (instrument: SheetInstrument) => void;
  existingSheets: TrackSheetItem[];
  currentStems: TrackStems | null;
  isLight: boolean;
}

export function InstrumentPickerGrid({
  selectedInstrument,
  onSelect,
  existingSheets,
  currentStems,
  isLight,
}: InstrumentPickerGridProps) {
  const readyStems = new Set(
    currentStems?.status === "completed"
      ? currentStems.stems.map((s) => s.name)
      : []
  );
  const generatedSet = new Set(existingSheets.map((s) => s.instrument));

  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
      {SHEET_INSTRUMENT_OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const isSelected = selectedInstrument === opt.id;
        const isStemReady = opt.id === "full_mix" || readyStems.has(opt.id);
        const alreadyGenerated = generatedSet.has(opt.id);

        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onSelect(opt.id)}
            aria-pressed={isSelected}
            className={`flex flex-col items-start justify-between gap-2.5 rounded-2xl border p-4 text-left transition-all ${
              isSelected
                ? isLight
                  ? "border-[#0F172A] bg-[#0F172A] text-[#FFFFFF] shadow-md"
                  : "border-[#FFFFFF] bg-[#F4F4F5] text-[#09090B] shadow-md"
                : isLight
                  ? "border-slate-900/10 bg-[#F8FAFC] text-[#0F172A] hover:border-slate-900/25 hover:bg-[#F1F5F9]"
                  : "border-white/10 bg-[#1A1A1A] text-[#FFFFFF] hover:border-white/25 hover:bg-[#222222]"
            }`}
          >
            <div className="flex w-full items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                    isSelected
                      ? isLight
                        ? "bg-white/15 text-[#FFFFFF]"
                        : "bg-black/10 text-[#09090B]"
                      : isLight
                        ? "bg-[#E9ECF1] text-[#0F172A]"
                        : "bg-[#262626] text-[#F4F4F5]"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-sm font-bold leading-tight">{opt.label}</p>
                  <p
                    className={`mt-0.5 text-[11px] font-medium ${
                      isSelected
                        ? "opacity-80"
                        : isLight
                          ? "text-slate-500"
                          : "text-[#A1A1AA]"
                    }`}
                  >
                    {opt.clefNote}
                  </p>
                </div>
              </div>
              {alreadyGenerated && (
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    isSelected
                      ? isLight
                        ? "bg-white/20 text-[#FFFFFF]"
                        : "bg-black/10 text-[#09090B]"
                      : isLight
                        ? "bg-emerald-500/15 text-emerald-700"
                        : "bg-emerald-500/20 text-emerald-300"
                  }`}
                >
                  <CheckCircle2 className="h-2.5 w-2.5" />
                  Saved
                </span>
              )}
            </div>

            <p
              className={`text-[11px] leading-relaxed ${
                isSelected
                  ? "opacity-85"
                  : isLight
                    ? "text-slate-600"
                    : "text-[#8E8E93]"
              }`}
            >
              {opt.description}
            </p>

            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                isSelected
                  ? isLight
                    ? "bg-white/15 text-[#FFFFFF]"
                    : "bg-black/10 text-[#09090B]"
                  : isStemReady
                    ? isLight
                      ? "bg-slate-900/10 text-slate-700"
                      : "bg-white/10 text-[#D4D4D8]"
                    : isLight
                      ? "bg-slate-200/80 text-slate-500"
                      : "bg-white/[0.06] text-[#8E8E93]"
              }`}
            >
              {opt.id === "full_mix"
                ? "Direct Audio"
                : isStemReady
                  ? "Stem Ready"
                  : "Isolates on Demand"}
            </span>
          </button>
        );
      })}
    </div>
  );
}

interface GenerateSheetModalProps {
  open: boolean;
  track: Track;
  initialInstrument?: SheetInstrument;
  existingSheets: TrackSheetItem[];
  currentStems: TrackStems | null;
  submitting: boolean;
  isLight: boolean;
  onClose: () => void;
  onGenerate: (instrument: SheetInstrument, force: boolean) => Promise<void>;
}

export function GenerateSheetModal({
  open,
  track,
  initialInstrument = "piano",
  existingSheets,
  currentStems,
  submitting,
  isLight,
  onClose,
  onGenerate,
}: GenerateSheetModalProps) {
  const [selected, setSelected] = useState<SheetInstrument>(initialInstrument);

  useEffect(() => {
    if (open) {
      setSelected(initialInstrument);
    }
  }, [open, initialInstrument]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, submitting, onClose]);

  if (!open || typeof document === "undefined") return null;

  const existsAlready = existingSheets.some((s) => s.instrument === selected);

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Generate Sheet Music"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileMusic className="h-4 w-4 text-[var(--accent-text)]" />
              <h2 className="text-base font-bold tracking-[-0.01em] text-[var(--text-primary)]">
                Generate Sheet Music
              </h2>
            </div>
            <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
              Choose an instrument to transcribe &amp; engrave offline for{" "}
              <strong className="text-[var(--text-primary)]">
                {track.title}
              </strong>
              .
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close generate sheet modal"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5">
          <InstrumentPickerGrid
            selectedInstrument={selected}
            onSelect={setSelected}
            existingSheets={existingSheets}
            currentStems={currentStems}
            isLight={isLight}
          />
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11px] text-[var(--text-secondary)]">
            Saved locally for offline viewing and PDF, MusicXML, or MIDI export.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void onGenerate(selected, existsAlready)}
              className="marble-blue-accent inline-flex items-center gap-2 rounded-full border border-[#7185A8]/45 px-5 py-2 text-xs font-bold text-[#F2F4F8] shadow-md transition-transform hover:scale-[1.02] disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {existsAlready
                  ? "Re-generate Sheet Music"
                  : "Generate Sheet Music"}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
