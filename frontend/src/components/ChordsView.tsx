"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Columns2,
  LayoutGrid,
  Loader2,
  Minus,
  Music,
  Plus,
  RefreshCw,
  Rows3,
  Sparkles,
  X,
} from "lucide-react";
import type { ChordMode, Job } from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import { api, getCoverUrl } from "@/lib/api";
import {
  formatKeyJourney,
  getActiveKeySegment,
  transposeKey,
} from "@/lib/chordTranspose";
import { Tooltip } from "@/components/Tooltip";
import { ChordifyGrid, ChordifyLayout } from "@/components/ChordifyGrid";
import { MetaChip, SegmentedControl, ToolbarButton } from "@/components/ui/controls";

interface ChordsViewProps {
  variant?: "panel" | "fullscreen";
  activeJob?: Job | null;
  onJobQueued?: () => void;
  onClose?: () => void;
}

const LAYOUT_STORAGE_KEY = "studioflow-chordify-layout";

export function ChordsView({
  variant = "panel",
  activeJob,
  onJobQueued,
  onClose,
}: ChordsViewProps) {
  const {
    currentTrack,
    currentTime,
    currentAnalysis,
    analysisLoading,
    transposeSemitones,
    enharmonicPref,
    chordOffsetMs,
    toggleEnharmonicPref,
    stepChordOffset,
    resetChordOffset,
    switchChordMode,
    refreshCurrentAnalysis,
    seekTo,
  } = usePlayer();
  const { resolvedTheme } = useTheme();
  const { showToast } = useToast();

  const [triggering, setTriggering] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [selectedMode, setSelectedMode] = useState<ChordMode>("normal");
  const [layout, setLayout] = useState<ChordifyLayout>("vertical");

  // Restore saved Horizontal/Vertical preference
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (saved === "horizontal" || saved === "vertical") {
        setLayout(saved);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Sync mode selector cleanly to the track's active dual-mode chord view
  useEffect(() => {
    const mode = currentAnalysis?.active_mode ?? currentAnalysis?.chord_mode;
    if (mode === "normal" || mode === "detailed") {
      setSelectedMode(mode);
    }
  }, [currentTrack?.id, currentAnalysis?.active_mode, currentAnalysis?.chord_mode]);

  const handleSelectMode = (nextMode: ChordMode) => {
    setSelectedMode(nextMode);
    switchChordMode(nextMode);
  };

  const hasNormalSaved = Boolean(
    currentAnalysis?.available_modes?.includes("normal") ||
      (currentAnalysis?.analyses?.normal?.analysis_status === "completed" &&
        (currentAnalysis?.analyses?.normal?.chords.length ?? 0) > 0)
  );
  const hasDetailedSaved = Boolean(
    currentAnalysis?.available_modes?.includes("detailed") ||
      (currentAnalysis?.analyses?.detailed?.analysis_status === "completed" &&
        (currentAnalysis?.analyses?.detailed?.chords.length ?? 0) > 0)
  );
  const isSelectedModeSaved =
    selectedMode === "detailed" ? hasDetailedSaved : hasNormalSaved;
  const oppositeMode: ChordMode =
    selectedMode === "detailed" ? "normal" : "detailed";
  const hasOppositeSaved =
    oppositeMode === "detailed" ? hasDetailedSaved : hasNormalSaved;

  const handleSetLayout = (next: ChordifyLayout) => {
    setLayout(next);
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      // Non-blocking
    }
  };

  const hasChords = Boolean(
    currentAnalysis &&
      currentAnalysis.analysis_status === "completed" &&
      currentAnalysis.chords.length > 0
  );

  const keySegments = useMemo(
    () => currentAnalysis?.key_segments ?? [],
    [currentAnalysis?.key_segments]
  );

  const activeKeySeg = useMemo(
    () => getActiveKeySegment(keySegments, currentTime),
    [keySegments, currentTime]
  );

  const activeRawKey = activeKeySeg?.key ?? currentAnalysis?.estimated_key ?? null;
  const displayedKey = activeRawKey
    ? transposeKey(activeRawKey, transposeSemitones, enharmonicPref)
    : null;

  const hasModulations = keySegments.length > 1;
  const keyJourney = useMemo(
    () =>
      hasModulations
        ? formatKeyJourney(keySegments, transposeSemitones, enharmonicPref)
        : "",
    [hasModulations, keySegments, transposeSemitones, enharmonicPref]
  );

  const handleAnalyze = async (modeOverride?: ChordMode) => {
    if (!currentTrack || triggering) return;
    const targetMode = modeOverride ?? selectedMode;
    const targetSaved =
      targetMode === "detailed" ? hasDetailedSaved : hasNormalSaved;
    setSelectedMode(targetMode);
    setTriggering(true);
    try {
      const res = await api.startChordAnalysis(currentTrack.id, {
        mode: targetMode,
        force: targetSaved,
      });
      showToast(res.message, "info");
      onJobQueued?.();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to start chord analysis.",
        "error"
      );
    } finally {
      setTriggering(false);
    }
  };

  const handleCancelAnalysis = async () => {
    if (!currentTrack || canceling) return;
    setCanceling(true);
    try {
      if (activeJob) {
        await api.cancelJob(activeJob.id);
      } else {
        await api.cancelChordAnalysis(currentTrack.id);
        showToast(`Chord analysis canceled for "${currentTrack.title}".`, "info");
      }
      await Promise.all([refreshCurrentAnalysis(), Promise.resolve(onJobQueued?.())]);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to cancel chord analysis.",
        "error"
      );
    } finally {
      setCanceling(false);
    }
  };

  const cover = currentTrack ? getCoverUrl(currentTrack) : null;
  const isFullscreen = variant === "fullscreen";
  const isLightBody = !isFullscreen && resolvedTheme === "light";
  const isAnalyzing = Boolean(
    activeJob ||
      currentAnalysis?.analysis_status === "running" ||
      currentAnalysis?.analysis_status === "queued"
  );

  const engineLabel =
    currentAnalysis?.chord_engine === "hybrid_demucs_btc"
      ? "Detailed Hybrid (Demucs + BTC + Bass)"
      : currentAnalysis?.chord_engine === "hybrid_hpss_btc"
        ? "Detailed Hybrid (HPSS + BTC + Bass)"
        : currentAnalysis?.chord_engine === "btc_large_voca"
          ? "Normal (BTC 170-Class)"
          : "Chroma Viterbi";

  const analyzeButtonLabel = isAnalyzing
    ? `Analyzing${activeJob ? ` ${activeJob.progress}%` : "..."}`
    : isSelectedModeSaved
      ? "Re-analyze"
      : `Analyze ${selectedMode === "detailed" ? "Detailed" : "Normal"}`;

  return (
    <div
      className={`relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden ${
        variant === "panel"
          ? "rounded-2xl"
          : "rounded-2xl border border-white/10 bg-[#121212] text-[#FFFFFF]"
      }`}
    >
      {/* Top Action & Metadata Header (kept as-is with existing header styling) */}
      <div
        className={`flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b px-4 py-3 backdrop-blur-md sm:px-6 ${
          isFullscreen
            ? "border-white/10 bg-[#181818]"
            : "border-[var(--border-panel)] bg-[var(--bg-glass)]"
        }`}
        style={
          variant === "panel"
            ? {
                background:
                  "linear-gradient(180deg, var(--ambient-accent) 0%, var(--bg-glass-strong) 100%)",
              }
            : undefined
        }
      >
        <div className="flex min-w-0 items-center gap-3">
          {variant === "panel" && currentTrack && (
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
            <div className="flex flex-wrap items-center gap-1.5">
              <LayoutGrid
                className="h-4 w-4 shrink-0 text-[var(--accent-text)]"
              />
              <h2
                className={`truncate text-sm font-bold tracking-[-0.01em] sm:text-base ${
                  isFullscreen ? "text-[#FFFFFF]" : "text-[var(--text-primary)]"
                }`}
              >
                {currentTrack ? currentTrack.title : "Chords & Beats"}
              </h2>

              {hasChords && currentAnalysis?.bpm && (
                <MetaChip isLight={isLightBody}>
                  {Math.round(currentAnalysis.bpm)} BPM
                </MetaChip>
              )}

              {hasChords && currentAnalysis?.time_signature && (
                <MetaChip isLight={isLightBody}>
                  {currentAnalysis.time_signature}
                </MetaChip>
              )}

              {hasChords && displayedKey && (
                <Tooltip
                  content={
                    hasModulations
                      ? `Key journey: ${keyJourney}${
                          transposeSemitones !== 0
                            ? ` (${transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} st)`
                            : ""
                        }`
                      : transposeSemitones !== 0
                        ? `Transposed ${transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} st (Original: ${activeRawKey})`
                        : "Detected musical key"
                  }
                >
                  <MetaChip
                    isLight={isLightBody}
                    subtleAccent={transposeSemitones !== 0 || hasModulations}
                  >
                    <span>Key: {displayedKey}</span>
                    {hasModulations && (
                      <span className="inline-flex items-center gap-0.5 opacity-80">
                        <ArrowRight className="h-2.5 w-2.5" />
                        <span>{keySegments.length}</span>
                      </span>
                    )}
                  </MetaChip>
                </Tooltip>
              )}
            </div>
            {currentTrack && (
              <p
                className={`truncate text-xs ${
                  isFullscreen
                    ? "text-[#B3B3B3]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                {currentTrack.artist}
              </p>
            )}
          </div>
        </div>

        {/* Right Controls: Unified Segmented Controls & Calm Matte Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Horizontal vs Vertical Auto-Scroll Toggle */}
          <SegmentedControl<ChordifyLayout>
            ariaLabel="Chord grid layout"
            value={layout}
            onChange={handleSetLayout}
            isLight={isLightBody}
            options={[
              {
                value: "horizontal",
                label: "Horizontal",
                ariaLabel: "Horizontal layout",
                icon: <Columns2 className="h-3 w-3" />,
                tooltip: "Horizontal: Continuous right auto-scroll",
                hideLabelOnMobile: true,
              },
              {
                value: "vertical",
                label: "Vertical",
                ariaLabel: "Vertical layout",
                icon: <Rows3 className="h-3 w-3" />,
                tooltip: "Vertical: Downward auto-scroll beat grid",
                hideLabelOnMobile: true,
              },
            ]}
          />

          {/* Normal vs Detailed Dual-Mode Switcher (instant 0ms when saved) */}
          <SegmentedControl<ChordMode>
            ariaLabel="Chord detection mode"
            value={selectedMode}
            onChange={handleSelectMode}
            isLight={isLightBody}
            options={[
              {
                value: "normal",
                label: "Normal",
                dot: hasNormalSaved,
                tooltip: hasNormalSaved
                  ? "Normal (Saved) — Click to switch instantly"
                  : "Normal (Not analyzed yet) — Fast BTC 170-class detection",
              },
              {
                value: "detailed",
                label: "Detailed",
                dot: hasDetailedSaved,
                tooltip: hasDetailedSaved
                  ? "Detailed (Saved) — Click to switch instantly"
                  : "Detailed (Not analyzed yet) — Hybrid stem + bass & extended chords",
              },
            ]}
          />

          {/* Fine Chord Sync Trim (-1000ms to +1000ms in 50ms steps) */}
          {hasChords && (
            <div
              className={`inline-flex items-center gap-0.5 rounded-full border p-0.5 ${
                isLightBody
                  ? "border-slate-900/[0.08] bg-slate-900/[0.06]"
                  : "border-white/[0.08] bg-white/[0.06]"
              }`}
            >
              <Tooltip content="Fine-tune chord highlight sync (-50ms)">
                <button
                  type="button"
                  disabled={chordOffsetMs <= -1000}
                  onClick={() => stepChordOffset(-50)}
                  aria-label="Shift chords earlier by 50ms"
                  className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors disabled:opacity-35 ${
                    isLightBody
                      ? "text-slate-800 hover:bg-slate-900/[0.08]"
                      : "text-white/85 hover:bg-white/[0.10]"
                  }`}
                >
                  <Minus className="h-3 w-3" />
                </button>
              </Tooltip>
              <Tooltip content="Fine-tune chord highlight sync (click to reset to 0ms)">
                <button
                  type="button"
                  onClick={resetChordOffset}
                  aria-label="Reset chord sync trim"
                  className={`min-w-[44px] rounded-full px-1.5 py-0.5 text-center text-[11px] font-medium tabular-nums transition-colors ${
                    chordOffsetMs !== 0
                      ? isLightBody
                        ? "bg-[var(--bg-card)] text-[var(--text-primary)] shadow-xs"
                        : "bg-white/[0.16] text-white"
                      : isLightBody
                        ? "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        : "text-white/85 hover:bg-white/[0.10]"
                  }`}
                >
                  {chordOffsetMs > 0 ? `+${chordOffsetMs}ms` : `${chordOffsetMs}ms`}
                </button>
              </Tooltip>
              <Tooltip content="Fine-tune chord highlight sync (+50ms)">
                <button
                  type="button"
                  disabled={chordOffsetMs >= 1000}
                  onClick={() => stepChordOffset(50)}
                  aria-label="Shift chords later by 50ms"
                  className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors disabled:opacity-35 ${
                    isLightBody
                      ? "text-slate-800 hover:bg-slate-900/[0.08]"
                      : "text-white/85 hover:bg-white/[0.10]"
                  }`}
                >
                  <Plus className="h-3 w-3" />
                </button>
              </Tooltip>
            </div>
          )}

          {/* Sharp (#) / Flat (b) Enharmonic Toggle */}
          <Tooltip
            content={
              enharmonicPref === "sharps"
                ? "Using Sharps (#) — click for Flats (b)"
                : "Using Flats (b) — click for Sharps (#)"
            }
          >
            <ToolbarButton
              isLight={isLightBody}
              onClick={toggleEnharmonicPref}
              aria-label="Toggle sharps or flats"
            >
              <span
                className={
                  enharmonicPref === "sharps"
                    ? "font-semibold"
                    : "opacity-45"
                }
              >
                ♯
              </span>
              <span className="opacity-35">/</span>
              <span
                className={
                  enharmonicPref === "flats"
                    ? "font-semibold"
                    : "opacity-45"
                }
              >
                ♭
              </span>
            </ToolbarButton>
          </Tooltip>

          {/* Analyze / Re-analyze Trigger */}
          {currentTrack && (
            <Tooltip
              content={
                selectedMode === "detailed"
                  ? "Run Detailed hybrid analysis (Demucs harmonic + bass inversions + modulation)"
                  : "Run Normal fast analysis (beat_this + BTC 170-class + modulation)"
              }
            >
              <ToolbarButton
                isLight={isLightBody}
                variant={isSelectedModeSaved ? "default" : "primary"}
                disabled={triggering || isAnalyzing}
                onClick={() => void handleAnalyze()}
              >
                {isAnalyzing || triggering ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isSelectedModeSaved ? (
                  <RefreshCw className="h-3.5 w-3.5" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>{analyzeButtonLabel}</span>
              </ToolbarButton>
            </Tooltip>
          )}

          {variant === "panel" && onClose && (
            <Tooltip content="Hide Chords">
              <ToolbarButton
                isLight={isLightBody}
                size="icon"
                onClick={onClose}
                aria-label="Hide Chords"
              >
                <X className="h-4 w-4" />
              </ToolbarButton>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Inline Job Progress Banner while Analyzing */}
      {isAnalyzing && (
        <div className="shrink-0 border-b border-[var(--border-panel)] bg-[var(--bg-glass-strong)] px-5 py-2.5 sm:px-7">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-text)]" />
              <span className="truncate">
                {activeJob?.message ||
                  "Running beat tracking, chord recognition & modulation detection..."}
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="text-xs font-medium tabular-nums text-[var(--text-secondary)]">
                {activeJob ? `${activeJob.progress}%` : "..."}
              </span>
              <button
                type="button"
                disabled={canceling}
                onClick={() => void handleCancelAnalysis()}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-500 disabled:opacity-50"
              >
                {canceling ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <X className="h-3 w-3" />
                )}
                <span>{canceling ? "Canceling..." : "Cancel"}</span>
              </button>
            </div>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
            <div
              className="h-full rounded-full bg-[var(--accent-text)] transition-all duration-300"
              style={{
                width: `${Math.max(8, activeJob?.progress ?? 18)}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Solid Neutral Chord Grid Canvas (zero album-art gradient, zero marble texture) */}
      <div
        className={`relative z-10 flex min-h-0 flex-1 flex-col ${
          isLightBody
            ? "bg-[var(--bg-panel)] text-[var(--text-primary)]"
            : "bg-[#121212] text-[#FFFFFF]"
        }`}
      >
        {!currentTrack ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <LayoutGrid className="mb-3 h-12 w-12 text-[var(--text-subdued)]" />
            <p className="text-base font-bold text-[var(--text-primary)]">
              Play a song to view chords
            </p>
            <p className="mt-1 max-w-sm text-xs text-[var(--text-secondary)]">
              Select any track in your library to detect tempo, time signature,
              key modulations, and beat-synced chords offline.
            </p>
          </div>
        ) : analysisLoading && !hasChords ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[var(--text-secondary)]">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--text-primary)]" />
            Loading chord analysis...
          </div>
        ) : !hasChords ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div
              className={`mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border shadow-sm ${
                isLightBody
                  ? "border-slate-900/10 bg-[#F4F5F7] text-[#0F172A]"
                  : "border-white/10 bg-[#1C1C1C] text-[#F4F4F5]"
              }`}
            >
              <LayoutGrid className="h-7 w-7" />
            </div>
            <h3
              className={`text-xl font-bold tracking-[-0.02em] ${
                isLightBody ? "text-[#0F172A]" : "text-[#FFFFFF]"
              }`}
            >
              {hasOppositeSaved
                ? `No ${selectedMode === "detailed" ? "Detailed" : "Normal"} analysis yet`
                : "No chords analyzed yet"}
            </h3>
            <p
              className={`mt-2 max-w-md text-xs leading-relaxed sm:text-sm ${
                isLightBody ? "text-slate-600" : "text-[#A1A1AA]"
              }`}
            >
              {hasOppositeSaved ? (
                <>
                  Your saved{" "}
                  <strong>
                    {oppositeMode === "detailed" ? "Detailed" : "Normal"}
                  </strong>{" "}
                  chords stay preserved. Analyze{" "}
                  <strong>
                    {selectedMode === "detailed" ? "Detailed" : "Normal"}
                  </strong>{" "}
                  to compare both modes side-by-side instantly.
                </>
              ) : (
                <>
                  Choose <strong>Normal</strong> (fast BTC 170-class) or{" "}
                  <strong>Detailed</strong> (Demucs harmonic stems + bass
                  inversions + extended harmonies) to detect BPM, time
                  signature, modulations, and a beat-synced Chordify grid
                  locally on your device.
                </>
              )}
            </p>

            {currentAnalysis?.analysis_status === "failed" &&
              currentAnalysis.analysis_error && (
                <div className="mt-3 inline-flex max-w-md items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs text-red-400">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span className="text-left">
                    {currentAnalysis.analysis_error}
                  </span>
                </div>
              )}

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              {hasOppositeSaved ? (
                <>
                  <button
                    type="button"
                    disabled={triggering || isAnalyzing}
                    onClick={() => void handleAnalyze(selectedMode)}
                    className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold shadow-sm transition-transform hover:scale-[1.02] disabled:opacity-50 ${
                      isLightBody
                        ? "bg-[#0F172A] text-[#FFFFFF] hover:bg-[#1E293B]"
                        : "bg-[#F4F4F5] text-[#09090B] hover:bg-[#FFFFFF]"
                    }`}
                  >
                    {isAnalyzing || triggering ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    Analyze{" "}
                    {selectedMode === "detailed"
                      ? "Detailed (Hybrid)"
                      : "Normal (Fast)"}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectMode(oppositeMode)}
                    className={`inline-flex items-center gap-2 rounded-full border px-5 py-2.5 text-sm font-bold transition-colors ${
                      isLightBody
                        ? "border-slate-900/15 bg-[#F4F5F7] text-[#0F172A] hover:bg-[#E9ECF1]"
                        : "border-white/15 bg-[#1C1C1C] text-[#F4F4F5] hover:bg-[#242424]"
                    }`}
                  >
                    View Saved{" "}
                    {oppositeMode === "detailed" ? "Detailed" : "Normal"}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={triggering || isAnalyzing}
                    onClick={() => void handleAnalyze("normal")}
                    className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold shadow-sm transition-transform hover:scale-[1.02] disabled:opacity-50 ${
                      isLightBody
                        ? "bg-[#0F172A] text-[#FFFFFF] hover:bg-[#1E293B]"
                        : "bg-[#F4F4F5] text-[#09090B] hover:bg-[#FFFFFF]"
                    }`}
                  >
                    {isAnalyzing || triggering ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    Analyze Normal (Fast)
                  </button>
                  <button
                    type="button"
                    disabled={triggering || isAnalyzing}
                    onClick={() => void handleAnalyze("detailed")}
                    className={`inline-flex items-center gap-2 rounded-full border px-5 py-2.5 text-sm font-bold transition-colors disabled:opacity-50 ${
                      isLightBody
                        ? "border-slate-900/15 bg-[#F4F5F7] text-[#0F172A] hover:bg-[#E9ECF1]"
                        : "border-white/15 bg-[#1C1C1C] text-[#F4F4F5] hover:bg-[#242424]"
                    }`}
                  >
                    <Sparkles className="h-4 w-4" />
                    Analyze Detailed (Hybrid)
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <>
            <ChordifyGrid
              chords={currentAnalysis?.chords ?? []}
              keySegments={keySegments}
              timeSignature={currentAnalysis?.time_signature}
              currentTime={currentTime}
              transposeSemitones={transposeSemitones}
              enharmonicPref={enharmonicPref}
              layout={layout}
              variant={variant}
              onSeek={seekTo}
            />

            {/* Subtle Engine Metadata Footer */}
            <div
              className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-5 py-2.5 text-[11px] ${
                isLightBody
                  ? "border-slate-900/10 text-slate-500"
                  : "border-white/10 text-[#71717A]"
              }`}
            >
              <span>
                Click any beat box to seek directly to that beat.
                {hasModulations ? ` • Key journey: ${keyJourney}` : ""}
              </span>
              <span>
                {engineLabel} •{" "}
                {currentAnalysis?.beat_engine === "beat_this"
                  ? "beat_this"
                  : "librosa"}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
