"use client";

import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  Download,
  Drum,
  FileMusic,
  Guitar,
  Headphones,
  Loader2,
  Mic2,
  Music,
  Piano,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  Waves,
  X,
} from "lucide-react";
import type {
  Job,
  SheetInstrument,
  StemName,
  StemSeparationQuality,
} from "@/types/studioflow";
import { StemPresetName, usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import { api, getCoverUrl } from "@/lib/api";
import { STEM_ORDER } from "@/lib/stemAudioEngine";
import { FluentSlider } from "@/components/FluentSlider";
import { StemDownloadModal } from "@/components/StemDownloadModal";
import { Tooltip } from "@/components/Tooltip";
import { SegmentedControl, ToolbarButton } from "@/components/ui/controls";

interface StemsViewProps {
  activeJob?: Job | null;
  onJobQueued?: () => void;
  onClose?: () => void;
  onOpenSheetForInstrument?: (instrument: SheetInstrument) => void;
}

const STEM_META: Record<
  StemName,
  { label: string; subtitle: string; icon: typeof Mic2; sheetable: boolean }
> = {
  vocals: {
    label: "Vocals",
    subtitle: "Lead & backing voice",
    icon: Mic2,
    sheetable: true,
  },
  drums: {
    label: "Drums",
    subtitle: "Kit & percussion",
    icon: Drum,
    sheetable: false,
  },
  bass: {
    label: "Bass",
    subtitle: "Bass guitar & sub",
    icon: Waves,
    sheetable: true,
  },
  piano: {
    label: "Piano",
    subtitle: "Keys & acoustic piano",
    icon: Piano,
    sheetable: true,
  },
  guitar: {
    label: "Guitar",
    subtitle: "Acoustic & electric",
    icon: Guitar,
    sheetable: true,
  },
  other: {
    label: "Other",
    subtitle: "Strings, synths & brass",
    icon: Sparkles,
    sheetable: true,
  },
};

const QUICK_PRESETS: Array<{ id: StemPresetName; label: string }> = [
  { id: "all", label: "All" },
  { id: "no_vocals", label: "No Vocals" },
  { id: "no_piano", label: "No Piano" },
  { id: "no_guitar", label: "No Guitar" },
  { id: "no_drums", label: "No Drums" },
  { id: "instrumental", label: "Instrumental" },
  { id: "reset", label: "Reset" },
];

export function StemsView({
  activeJob,
  onJobQueued,
  onClose,
  onOpenSheetForInstrument,
}: StemsViewProps) {
  const {
    currentTrack,
    currentStems,
    stemsLoading,
    stemMixerEnabled,
    stemMixerState,
    activeStemMixerPlayback,
    transposeSemitones,
    setStemMixerEnabled,
    prepareStemReseparation,
    setStemVolume,
    toggleStemMute,
    toggleStemSolo,
    applyStemPreset,
    resetTranspose,
    refreshCurrentStems,
  } = usePlayer();
  const { resolvedTheme } = useTheme();
  const { showToast } = useToast();

  const [triggering, setTriggering] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [selectedQuality, setSelectedQuality] =
    useState<StemSeparationQuality>("clean");

  const isLight = resolvedTheme === "light";
  const cover = currentTrack ? getCoverUrl(currentTrack) : null;

  const hasStems = Boolean(
    currentStems &&
      currentStems.status === "completed" &&
      currentStems.stems.length > 0
  );
  const isSeparating = Boolean(
    activeJob ||
      currentStems?.status === "running" ||
      currentStems?.status === "queued"
  );

  // Sync quality selector to the active track's persisted quality (defaulting to Clean)
  useEffect(() => {
    if (hasStems && currentStems?.separation_quality === "fast") {
      setSelectedQuality("fast");
    } else {
      setSelectedQuality("clean");
    }
  }, [currentTrack?.id, hasStems, currentStems?.separation_quality]);

  const anySolo = STEM_ORDER.some((name) => stemMixerState.soloed[name]);

  const cleanTooltip = currentStems && currentStems.separation_quality === "clean"
    ? `${currentStems.pipeline_label || "3-Stage Clean"} • ${currentStems.total_mb.toFixed(1)} MB`
    : "3-Stage Clean: Isolates vocals, then drums & bass, then piano, guitar & other for minimal bleed";

  const fastTooltip = currentStems && currentStems.separation_quality === "fast"
    ? `${currentStems.pipeline_label || "Fast Single-Pass"} • ${currentStems.total_mb.toFixed(1)} MB`
    : "Fast: Single-pass 6-stem separation for quicker preview";

  const handleSeparate = async (force = false) => {
    if (!currentTrack || triggering || isSeparating) return;
    setTriggering(true);
    // Immediately disengage multi-stem Web Audio & release stem sockets so playback stays 100% fluid
    if (force || stemMixerEnabled) {
      prepareStemReseparation();
    }
    try {
      const res = await api.startStemSeparation(currentTrack.id, {
        quality: selectedQuality,
        force,
      });
      showToast(res.message, "info");
      onJobQueued?.();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to start stem separation.",
        "error"
      );
    } finally {
      setTriggering(false);
    }
  };

  const handleDeleteStems = async () => {
    if (!currentTrack || deleting) return;
    const confirmed = window.confirm(
      `Delete the 6 saved mixer stems for "${currentTrack.title}" (${currentStems?.total_mb.toFixed(1) ?? "0.0"} MB)? Your original audio track and saved sheet music will remain untouched.`
    );
    if (!confirmed) return;
    setDeleting(true);
    try {
      setStemMixerEnabled(false);
      const res = await api.deleteTrackStems(currentTrack.id);
      await refreshCurrentStems();
      showToast(
        `Deleted mixer stems (freed ${res.freed_mb.toFixed(1)} MB).`,
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to delete stems.",
        "error"
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl">
      {/* Top Studio Header Bar — Clean 2-Row Layout */}
      <div
        className="flex shrink-0 flex-col gap-3 border-b border-[var(--border-panel)] bg-[var(--bg-glass)] px-4 py-3.5 backdrop-blur-md sm:px-6"
        style={{
          background:
            "linear-gradient(180deg, var(--ambient-accent) 0%, var(--bg-glass-strong) 100%)",
        }}
      >
        {/* Row 1: Clean Song Title + Artist (no "- Stem Mixer" or quality pill clutter) + Close X */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {currentTrack && (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                {cover ? (
                  <img
                    src={cover}
                    alt={currentTrack.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Music className="h-4 w-4 text-[var(--text-subdued)]" />
                )}
              </div>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold tracking-[-0.01em] text-[var(--text-primary)] sm:text-base">
                {currentTrack ? currentTrack.title : "Stem Mixer"}
              </h2>
              {currentTrack && (
                <p className="truncate text-xs text-[var(--text-secondary)]">
                  {currentTrack.artist}
                </p>
              )}
            </div>
          </div>

          {onClose && (
            <Tooltip content="Hide Stem Mixer">
              <ToolbarButton
                isLight={isLight}
                size="icon"
                onClick={onClose}
                aria-label="Hide Stem Mixer"
              >
                <X className="h-4 w-4" />
              </ToolbarButton>
            </Tooltip>
          )}
        </div>

        {/* Row 2: Unified Calm Controls */}
        {hasStems && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <SegmentedControl<StemSeparationQuality>
                ariaLabel="Stem separation quality"
                value={selectedQuality}
                onChange={setSelectedQuality}
                isLight={isLight}
                disabled={isSeparating}
                options={[
                  { value: "clean", label: "Clean", tooltip: cleanTooltip },
                  { value: "fast", label: "Fast", tooltip: fastTooltip },
                ]}
              />

              <Tooltip
                content={`Re-separate stems using ${
                  selectedQuality === "clean" ? "Clean (3-Stage)" : "Fast"
                } mode`}
              >
                <ToolbarButton
                  isLight={isLight}
                  active={Boolean(
                    currentStems &&
                      selectedQuality !== currentStems.separation_quality
                  )}
                  disabled={triggering || isSeparating}
                  onClick={() => void handleSeparate(true)}
                >
                  {triggering || isSeparating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>Re-separate</span>
                </ToolbarButton>
              </Tooltip>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Tooltip
                content={
                  stemMixerEnabled
                    ? "Switch back to original single-track mix"
                    : "Activate 6-stem synchronized mixer playback"
                }
              >
                <ToolbarButton
                  isLight={isLight}
                  active={activeStemMixerPlayback}
                  disabled={isSeparating}
                  onClick={() => setStemMixerEnabled((prev) => !prev)}
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>
                    {stemMixerEnabled ? "Mixer Active" : "Original Mix"}
                  </span>
                </ToolbarButton>
              </Tooltip>

              <Tooltip content="Export selected stems (MP3 / WAV / ZIP / Custom Mix)">
                <ToolbarButton
                  isLight={isLight}
                  variant="primary"
                  onClick={() => setDownloadModalOpen(true)}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download Stems</span>
                </ToolbarButton>
              </Tooltip>

              <Tooltip content="Delete saved mixer stems for this track">
                <ToolbarButton
                  isLight={isLight}
                  variant="danger"
                  size="icon"
                  disabled={deleting || isSeparating}
                  onClick={() => void handleDeleteStems()}
                  aria-label="Delete Stems"
                >
                  {deleting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                </ToolbarButton>
              </Tooltip>
            </div>
          </div>
        )}
      </div>

      {/* Inline Job Progress Banner (playback stays completely responsive during Re-separate) */}
      {isSeparating && (
        <div className="shrink-0 border-b border-[var(--border-panel)] bg-[var(--bg-glass-strong)] px-5 py-2.5 sm:px-7">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-text)]" />
              <span className="truncate">
                {activeJob?.message ||
                  "Separating 6 lossless stems in background..."}
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="text-xs font-medium tabular-nums text-[var(--text-secondary)]">
                {activeJob ? `${activeJob.progress}%` : "..."}
              </span>
              {activeJob && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.cancelJob(activeJob.id);
                      await Promise.all([
                        refreshCurrentStems(),
                        Promise.resolve(onJobQueued?.()),
                      ]);
                    } catch (err) {
                      showToast(
                        err instanceof Error ? err.message : "Failed to cancel stem separation.",
                        "error"
                      );
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-500"
                >
                  <X className="h-3 w-3" />
                  <span>Cancel</span>
                </button>
              )}
            </div>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
            <div
              className="h-full rounded-full bg-[var(--accent-text)] transition-all duration-300"
              style={{ width: `${Math.max(8, activeJob?.progress ?? 15)}%` }}
            />
          </div>
        </div>
      )}

      {/* Pitch Transpose Interop Notice when Transpose ≠ 0 while Mixer is open */}
      {hasStems && transposeSemitones !== 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-panel)] bg-[var(--bg-elevated)] px-5 py-2 text-xs">
          <span className="text-[var(--text-secondary)]">
            Pitch Transpose (
            <strong className="font-semibold tabular-nums text-[var(--text-primary)]">
              {transposeSemitones > 0
                ? `+${transposeSemitones}`
                : transposeSemitones}{" "}
              st
            </strong>
            ) is active on single-track playback. Reset pitch to 0 st to hear
            the 6-Stem Mixer.
          </span>
          <ToolbarButton isLight={isLight} onClick={resetTranspose}>
            <RotateCcw className="h-3 w-3" />
            <span>Reset Pitch (0 st)</span>
          </ToolbarButton>
        </div>
      )}

      {/* Solid Neutral Studio Mixer Canvas */}
      <div
        className={`mb-scroll min-h-0 flex-1 overflow-y-auto ${
          isLight ? "bg-[var(--bg-panel)] text-[var(--text-primary)]" : "bg-[#121212] text-[#FFFFFF]"
        }`}
      >
        {!currentTrack ? (
          <div className="flex h-full min-h-[320px] flex-col items-center justify-center p-8 text-center">
            <SlidersHorizontal className="mb-3 h-12 w-12 text-[var(--text-subdued)]" />
            <p className="text-base font-bold">
              Play a track to use the Stem Mixer
            </p>
            <p className="mt-1 max-w-sm text-xs text-[var(--text-secondary)]">
              Select any song in your library to separate Vocals, Drums, Bass,
              Piano, Guitar, and Other offline.
            </p>
          </div>
        ) : stemsLoading && !hasStems ? (
          <div className="flex h-full min-h-[280px] items-center justify-center gap-2 text-sm text-[var(--text-secondary)]">
            <Loader2 className="h-5 w-5 animate-spin" />
            Checking saved stems...
          </div>
        ) : !hasStems ? (
          /* Empty State: 6-Stem Preview, Quality Toggle & Primary CTA */
          <div className="mx-auto flex max-w-3xl flex-col items-center justify-center px-6 py-10 text-center sm:py-14">
            <div
              className={`mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border ${
                isLight
                  ? "border-slate-900/[0.08] bg-slate-900/[0.04] text-slate-800"
                  : "border-white/[0.08] bg-white/[0.06] text-white/90"
              }`}
            >
              <SlidersHorizontal className="h-7 w-7" />
            </div>
            <h3 className="text-xl font-bold tracking-[-0.02em]">
              Separate into 6 Interactive Stems
            </h3>
            <p
              className={`mt-2 max-w-lg text-xs leading-relaxed sm:text-sm ${
                isLight ? "text-slate-600" : "text-[#A1A1AA]"
              }`}
            >
              Isolate Vocals, Drums, Bass, Piano, Guitar, and Other locally so
              you can mute vocals, solo individual instruments, balance levels
              in real time, and export custom backing tracks.
            </p>

            {/* 6 Separable Instrument Preview Grid */}
            <div className="mt-6 grid w-full grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2.5">
              {STEM_ORDER.map((stemName) => {
                const meta = STEM_META[stemName];
                const Icon = meta.icon;
                return (
                  <div
                    key={stemName}
                    className={`flex items-center gap-3 rounded-xl border p-3 text-left ${
                      isLight
                        ? "border-slate-900/[0.08] bg-[#F8FAFC]"
                        : "border-white/[0.08] bg-[#18181A]"
                    }`}
                  >
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                        isLight
                          ? "bg-slate-900/[0.06] text-slate-800"
                          : "bg-white/[0.06] text-white/85"
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold">
                        {meta.label}
                      </p>
                      <p
                        className={`truncate text-[11px] ${
                          isLight ? "text-slate-500" : "text-[#8E8E93]"
                        }`}
                      >
                        {meta.subtitle}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>

            {currentStems?.status === "failed" && currentStems.error && (
              <div className="mt-4 inline-flex max-w-md items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs text-red-400">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span className="text-left">{currentStems.error}</span>
              </div>
            )}

            {/* Separation Quality Selector */}
            <div className="mt-6 flex flex-col items-center gap-2">
              <SegmentedControl<StemSeparationQuality>
                ariaLabel="Stem separation quality"
                value={selectedQuality}
                onChange={setSelectedQuality}
                isLight={isLight}
                disabled={isSeparating}
                size="md"
                options={[
                  { value: "clean", label: "Clean", tooltip: cleanTooltip },
                  { value: "fast", label: "Fast", tooltip: fastTooltip },
                ]}
              />
              <p
                className={`text-xs ${
                  isLight ? "text-slate-500" : "text-[#8E8E93]"
                }`}
              >
                {selectedQuality === "clean"
                  ? "3-stage cascade — isolates vocals, drums & bass, and piano/guitar cleanly."
                  : "Single-pass separation for faster preview."}
              </p>
            </div>

            <button
              type="button"
              disabled={triggering || isSeparating}
              onClick={() => void handleSeparate(false)}
              className="adaptive-accent mt-4 inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {triggering || isSeparating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {isSeparating
                  ? `Separating${activeJob ? ` ${activeJob.progress}%` : "..."}`
                  : "Separate Stems"}
              </span>
            </button>
          </div>
        ) : (
          /* Active 6-Channel Native Studio Mixer Console */
          <div className="mx-auto max-w-5xl space-y-5 p-5 sm:p-6">
            {/* Clean Quick Studio Presets */}
            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyStemPreset(preset.id)}
                  className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors ${
                    isLight
                      ? "border-slate-900/[0.08] bg-slate-900/[0.05] text-slate-700 hover:bg-slate-900/[0.09] hover:text-slate-950"
                      : "border-white/[0.08] bg-white/[0.06] text-white/75 hover:bg-white/[0.11] hover:text-white"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {/* 6 Native Desktop Studio Channel Cards */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(285px,1fr))] gap-3.5">
              {STEM_ORDER.map((stemName) => {
                const info = currentStems?.stems.find(
                  (s) => s.name === stemName
                );
                if (!info) return null;
                const meta = STEM_META[stemName];
                const Icon = meta.icon;
                const vol = stemMixerState.volumes[stemName] ?? 1;
                const isExplicitMuted = stemMixerState.muted[stemName];
                const isEffectivelyMuted = isExplicitMuted || vol <= 0.001;
                const isSolo = stemMixerState.soloed[stemName];
                const isAudible = anySolo
                  ? isSolo && !isEffectivelyMuted
                  : !isEffectivelyMuted;
                const pct = Math.round(vol * 100);
                const SpeakerIcon = isEffectivelyMuted
                  ? VolumeX
                  : vol < 0.5
                    ? Volume1
                    : Volume2;

                return (
                  <div
                    key={stemName}
                    data-testid={`stem-card-${stemName}`}
                    className={`flex flex-col justify-between gap-5 rounded-2xl border px-4 py-4 transition-colors ${
                      isSolo
                        ? isLight
                          ? "border-[var(--accent-border)] bg-[var(--bg-card)] shadow-xs"
                          : "border-white/[0.18] bg-[#1C1C1F]"
                        : isAudible
                          ? isLight
                            ? "border-[var(--border-panel)] bg-[var(--bg-card)] hover:border-[var(--border-strong)]"
                            : "border-white/[0.08] bg-[#18181A] hover:border-white/[0.13]"
                          : isLight
                            ? "border-[var(--border-panel)] bg-[var(--bg-elevated)]"
                            : "border-white/[0.05] bg-[#141416]"
                    }`}
                  >
                    {/* Top Row: Soft Neutral Instrument Icon + Name on Left, Sheet + Subtle Headphones Solo on Right */}
                    <div className="flex items-center justify-between gap-2">
                      <div
                        className={`flex min-w-0 items-center gap-3 transition-opacity ${
                          isAudible ? "opacity-100" : "opacity-40"
                        }`}
                      >
                        <div
                          data-testid={`stem-icon-${stemName}`}
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors ${
                            isLight
                              ? "bg-slate-900/[0.06] text-slate-800"
                              : "bg-white/[0.06] text-white/85"
                          }`}
                        >
                          <Icon className="h-[18px] w-[18px]" />
                        </div>
                        <span className="truncate text-[15px] font-semibold tracking-[-0.01em]">
                          {meta.label}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {meta.sheetable && onOpenSheetForInstrument && (
                          <Tooltip
                            content={`Open Sheet Music for ${meta.label}`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                onOpenSheetForInstrument(
                                  stemName as SheetInstrument
                                )
                              }
                              aria-label={`Open Sheet Music for ${meta.label}`}
                              className={`inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors ${
                                isLight
                                  ? "text-slate-500 hover:bg-slate-900/[0.06] hover:text-slate-900"
                                  : "text-white/45 hover:bg-white/[0.07] hover:text-white/90"
                              }`}
                            >
                              <FileMusic className="h-3.5 w-3.5" />
                              <span>Sheet</span>
                            </button>
                          </Tooltip>
                        )}

                        {/* Headphones Solo Icon: ONLY highlighted when explicitly soloed */}
                        <Tooltip
                          content={isSolo ? "Exit Solo" : `Solo ${meta.label}`}
                        >
                          <button
                            type="button"
                            onClick={() => toggleStemSolo(stemName)}
                            aria-pressed={isSolo}
                            aria-label={
                              isSolo
                                ? `Exit Solo ${meta.label}`
                                : `Solo ${meta.label}`
                            }
                            data-testid={`stem-solo-${stemName}`}
                            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                              isSolo
                                ? isLight
                                  ? "bg-slate-900/[0.10] text-slate-950 ring-1 ring-slate-900/30"
                                  : "bg-white/[0.12] text-white ring-1 ring-white/30"
                                : isLight
                                  ? "bg-transparent text-slate-500 hover:bg-slate-900/[0.06] hover:text-slate-900"
                                  : "bg-transparent text-white/40 hover:bg-white/[0.07] hover:text-white/85"
                            }`}
                          >
                            <Headphones className="h-4 w-4" />
                          </button>
                        </Tooltip>
                      </div>
                    </div>

                    {/* Bottom Row: Speaker Mute + Fluent Circular-Thumb Slider + Tabular % */}
                    <div className="flex items-center gap-3">
                      <Tooltip
                        content={
                          isEffectivelyMuted
                            ? `Unmute ${meta.label}`
                            : `Mute ${meta.label}`
                        }
                      >
                        <button
                          type="button"
                          onClick={() => toggleStemMute(stemName)}
                          aria-pressed={isEffectivelyMuted}
                          aria-label={
                            isEffectivelyMuted
                              ? `Unmute ${meta.label}`
                              : `Mute ${meta.label}`
                          }
                          data-testid={`stem-mute-${stemName}`}
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                            isEffectivelyMuted
                              ? "bg-[#EF4444]/12 text-[#EF4444] hover:bg-[#EF4444]/20"
                              : isLight
                                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-950"
                                : "text-white/80 hover:bg-white/[0.08] hover:text-white"
                          }`}
                        >
                          <SpeakerIcon className="h-[18px] w-[18px]" />
                        </button>
                      </Tooltip>

                      <FluentSlider
                        value={vol}
                        muted={isEffectivelyMuted}
                        dimmed={!isAudible}
                        isLight={isLight}
                        ariaLabel={`${meta.label} volume`}
                        onChange={(nextVol) =>
                          setStemVolume(stemName, nextVol, false)
                        }
                        onCommit={(finalVol) =>
                          setStemVolume(stemName, finalVol, true)
                        }
                        className="min-w-0 flex-1"
                      />

                      <span
                        data-testid={`stem-pct-${stemName}`}
                        className={`w-10 shrink-0 text-right text-[13px] font-medium tabular-nums transition-colors ${
                          isAudible
                            ? isLight
                              ? "text-slate-800"
                              : "text-[#E4E4E7]"
                            : isLight
                              ? "text-slate-400"
                              : "text-[#71717A]"
                        }`}
                      >
                        {pct}%
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {currentTrack && hasStems && currentStems && (
        <StemDownloadModal
          open={downloadModalOpen}
          track={currentTrack}
          availableStems={currentStems.stems}
          onClose={() => setDownloadModalOpen(false)}
        />
      )}
    </div>
  );
}
