"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Clock, Eraser, Loader2, Pencil, Sparkles, X } from "lucide-react";
import type { LyricsEngine, Track, TrackLyrics } from "@/types/studioflow";
import { api } from "@/lib/api";
import { usePlayer } from "@/context/PlayerContext";
import { useToast } from "@/context/ToastContext";

interface AutoDetectLyricsModalProps {
  open: boolean;
  track: Track;
  existingLyrics?: TrackLyrics | null;
  onClose: () => void;
  onJobQueued?: () => void;
  onLyricsSaved?: () => Promise<void> | void;
}

const LYRICS_ENGINE_STORAGE_KEY = "studioflow-lyrics-engine";

function readSavedLyricsEngine(): LyricsEngine {
  if (typeof window === "undefined") return "studio_syllable";
  try {
    const saved = window.localStorage.getItem(LYRICS_ENGINE_STORAGE_KEY);
    return saved === "classic" ? "classic" : "studio_syllable";
  } catch {
    return "studio_syllable";
  }
}

const LRC_TAG_RE = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g;
const LEADING_PIN_RE = /^\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*/;

const QUICK_MARKER_CHIPS: Array<{ label: string; tag: string }> = [
  { label: "+ [Intro]", tag: "[Intro]" },
  { label: "+ [Instrumen]", tag: "[Instrumen]" },
  { label: "+ [Interlude]", tag: "[Interlude]" },
  { label: "+ [Outro]", tag: "[Outro]" },
];

function formatPinTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `[${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}]`;
}

function formatLineForEditor(ln: {
  text: string;
  is_instrumental?: boolean;
  section_label?: string | null;
}): string[] {
  const out: string[] = [];
  if (ln.is_instrumental) {
    const lbl =
      (ln.section_label || "").trim() ||
      (ln.text || "")
        .replace(/^[♪♫\s]+/, "")
        .replace(/^[\[\(\{]\s*/, "")
        .replace(/\s*[\]\)\}]$/, "")
        .trim() ||
      "Instrumental";
    out.push(`[${lbl}]`);
    return out;
  }
  if (ln.section_label && ln.section_label.trim()) {
    out.push(`[${ln.section_label.trim()}]`);
  }
  const clean = (ln.text || "").replace(LRC_TAG_RE, "").trim();
  if (clean) out.push(clean);
  return out;
}

function extractEditableLines(lyrics?: TrackLyrics | null): string[] {
  if (!lyrics) return [];
  if (lyrics.lines && lyrics.lines.length > 0) {
    const out: string[] = [];
    for (const ln of lyrics.lines) {
      out.push(...formatLineForEditor(ln));
    }
    return out;
  }
  const source = lyrics.plain_lyrics || lyrics.synced_lyrics || "";
  if (!source.trim()) return [];
  return source
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((ln) => ln.replace(LRC_TAG_RE, "").trim())
    .filter(Boolean);
}

function parseUserEditedLines(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((ln) => ln.replace(LRC_TAG_RE, "").trim())
    .filter(Boolean);
}

function countTimePins(text: string): number {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((ln) => LEADING_PIN_RE.test(ln)).length;
}

export function AutoDetectLyricsModal({
  open,
  track,
  existingLyrics,
  onClose,
  onJobQueued,
  onLyricsSaved,
}: AutoDetectLyricsModalProps) {
  const { showToast } = useToast();
  const { currentTrack, getPreciseAudioTime } = usePlayer();
  const [referenceText, setReferenceText] = useState("");
  const [submittingAi, setSubmittingAi] = useState(false);
  const [savingTextOnly, setSavingTextOnly] = useState(false);
  const [hadInitialLyrics, setHadInitialLyrics] = useState(false);
  const [livePinLabel, setLivePinLabel] = useState<string>("[00:00]");
  const [lyricsEngine, setLyricsEngine] = useState<LyricsEngine>(readSavedLyricsEngine);

  const selectLyricsEngine = (next: LyricsEngine) => {
    setLyricsEngine(next);
    try {
      window.localStorage.setItem(LYRICS_ENGINE_STORAGE_KEY, next);
    } catch {
      // Non-blocking storage write
    }
  };

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Read latest existingLyrics via ref so playback ticks / polling NEVER reset user typing
  const existingLyricsRef = useRef<TrackLyrics | null | undefined>(existingLyrics);
  existingLyricsRef.current = existingLyrics;

  useEffect(() => {
    if (!open) return;
    const saved = existingLyricsRef.current;
    const initialLines =
      saved && saved.track_id === track.id ? extractEditableLines(saved) : [];
    setReferenceText(initialLines.join("\n"));
    setHadInitialLyrics(initialLines.length > 0);
    setSubmittingAi(false);
    setSavingTextOnly(false);
  }, [open, track.id]);

  // Lightweight live timestamp preview on the `+ Pin Time [mm:ss]` chip ONLY while modal is open
  // (strictly updates chip label state; NEVER touches `referenceText`)
  useEffect(() => {
    if (!open) return;
    const updatePinClock = () => {
      const sec = currentTrack?.id === track.id ? getPreciseAudioTime() : 0;
      setLivePinLabel(formatPinTimestamp(sec));
    };
    updatePinClock();
    const id = window.setInterval(updatePinClock, 250);
    return () => window.clearInterval(id);
  }, [open, currentTrack?.id, track.id, getPreciseAudioTime]);

  const busy = submittingAi || savingTextOnly;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, busy, onClose]);

  const editedLines = useMemo(
    () => parseUserEditedLines(referenceText),
    [referenceText]
  );

  const pinnedLineCount = useMemo(
    () => countTimePins(referenceText),
    [referenceText]
  );

  const syncedExistingLineCount = useMemo(() => {
    if (!existingLyrics || existingLyrics.track_id !== track.id || !existingLyrics.has_synced) {
      return 0;
    }
    return existingLyrics.lines.length;
  }, [existingLyrics, track.id]);

  // Save Text Only is safe only when line count matches existing synced lines AND no new
  // `[mm:ss]` pins or structural changes require AI re-alignment
  const canSaveTextOnly =
    hadInitialLyrics &&
    syncedExistingLineCount > 0 &&
    pinnedLineCount === 0 &&
    editedLines.length === syncedExistingLineCount;

  if (!open) return null;

  const insertMarkerAtCursor = (markerTag: string) => {
    const el = textareaRef.current;
    const text = referenceText;
    if (!el) {
      const next = text.trim() ? `${text.trimEnd()}\n${markerTag}\n` : `${markerTag}\n`;
      setReferenceText(next);
      return;
    }
    const selStart = el.selectionStart ?? text.length;
    const selEnd = el.selectionEnd ?? selStart;
    const before = text.slice(0, selStart);
    const after = text.slice(selEnd);
    const needLeadingNl = before.length > 0 && !before.endsWith("\n");
    const needTrailingNl = after.length > 0 && !after.startsWith("\n");
    const insertion = `${needLeadingNl ? "\n" : ""}${markerTag}${needTrailingNl ? "\n" : "\n"}`;
    const next = `${before}${insertion}${after}`;
    const caretPos = before.length + insertion.length;
    setReferenceText(next);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caretPos, caretPos);
    });
  };

  const insertLiveTimePinAtCursorLine = () => {
    const sec = currentTrack?.id === track.id ? getPreciseAudioTime() : 0;
    const pinPrefix = `${formatPinTimestamp(sec)} `;
    const el = textareaRef.current;
    const text = referenceText;
    if (!el) {
      setReferenceText(`${pinPrefix}${text}`);
      return;
    }
    const selStart = el.selectionStart ?? 0;
    const lineStart = text.lastIndexOf("\n", Math.max(0, selStart - 1)) + 1;
    const lineEndRaw = text.indexOf("\n", selStart);
    const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw;
    const currentLine = text.slice(lineStart, lineEnd);
    const strippedLine = currentLine.replace(LEADING_PIN_RE, "");
    const updatedLine = `${pinPrefix}${strippedLine}`;
    const next = `${text.slice(0, lineStart)}${updatedLine}${text.slice(lineEnd)}`;
    const caretPos = lineStart + pinPrefix.length;
    setReferenceText(next);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caretPos, caretPos);
    });
  };

  const handleSaveTextOnly = async () => {
    if (busy || !canSaveTextOnly) return;
    setSavingTextOnly(true);
    try {
      await api.updateLyricsTextOnly(track.id, { lines: editedLines });
      await onLyricsSaved?.();
      showToast("Lyrics updated (timestamps preserved & romanization refreshed).", "success");
      onClose();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to save edited lyrics.",
        "error"
      );
      setSavingTextOnly(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setSubmittingAi(true);
    const trimmed = referenceText.trim();
    try {
      const res = await api.startLyricsTranscription(track.id, {
        reference_lyrics: trimmed ? trimmed : null,
        strict_reference: Boolean(trimmed),
        engine: lyricsEngine,
      });
      showToast(res.message, "info");
      onJobQueued?.();
      onClose();
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : "Failed to start AI lyrics detection.",
        "error"
      );
      setSubmittingAi(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={hadInitialLyrics ? "Edit & Re-sync Lyrics" : "Auto-Detect Lyrics (AI)"}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="marble-panel w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-panel)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="adaptive-accent flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-border)]">
                {hadInitialLyrics ? (
                  <Pencil className="h-4 w-4" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                  {hadInitialLyrics ? "Edit & Re-sync Lyrics" : "Auto-Detect Lyrics (AI)"}
                </h3>
                <p className="truncate text-xs text-[var(--text-secondary)]">
                  {track.title} • {track.artist}
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close Auto-Detect Lyrics modal"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="space-y-3 p-5">
          {/* Dual-Mode AI Lyrics Engine Selector */}
          <div
            data-lyrics-engine-selector="true"
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 p-2.5"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                Sync Engine
              </span>
              <span className="text-[11px] text-[var(--text-subdued)]">
                {lyricsEngine === "studio_syllable"
                  ? "Singing pitch + per-syllable karaoke & chord snap"
                  : "Fast line-level Whisper + vocal VAD (v1.0.5)"}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={busy}
                aria-pressed={lyricsEngine === "studio_syllable"}
                data-engine-option="studio_syllable"
                onClick={() => selectLyricsEngine("studio_syllable")}
                className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-all disabled:opacity-50 ${
                  lyricsEngine === "studio_syllable"
                    ? "adaptive-accent-soft border-[var(--accent-border)] shadow-xs"
                    : "border-transparent bg-[var(--bg-card)]/60 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <div className="flex w-full items-center justify-between gap-1.5">
                  <span className="text-xs font-bold text-[var(--text-primary)]">
                    Studio Syllable
                  </span>
                  <span className="rounded-full bg-[var(--accent-color)]/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-[var(--accent-text)]">
                    Recommended
                  </span>
                </div>
                <span className="mt-0.5 text-[10px] leading-snug text-[var(--text-secondary)]">
                  Syllable-exact sync, held notes & local recovery
                </span>
              </button>

              <button
                type="button"
                disabled={busy}
                aria-pressed={lyricsEngine === "classic"}
                data-engine-option="classic"
                onClick={() => selectLyricsEngine("classic")}
                className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-all disabled:opacity-50 ${
                  lyricsEngine === "classic"
                    ? "adaptive-accent-soft border-[var(--accent-border)] shadow-xs"
                    : "border-transparent bg-[var(--bg-card)]/60 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <div className="flex w-full items-center justify-between gap-1.5">
                  <span className="text-xs font-bold text-[var(--text-primary)]">
                    Classic Sync
                  </span>
                  <span className="rounded-full bg-[var(--bg-hover)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--text-subdued)]">
                    v1.0.5
                  </span>
                </div>
                <span className="mt-0.5 text-[10px] leading-snug text-[var(--text-secondary)]">
                  Fast line-level vocal alignment
                </span>
              </button>
            </div>
          </div>

          <div className="flex items-start justify-between gap-3">
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              Add <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 text-[11px] text-[var(--text-primary)]">[Intro]</code>,{" "}
              <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 text-[11px] text-[var(--text-primary)]">[Instrumen]</code>,{" "}
              <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 text-[11px] text-[var(--text-primary)]">[Interlude]</code>, or{" "}
              <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 text-[11px] text-[var(--text-primary)]">[Outro]</code> on its own line to mark breaks. Optional: prefix a line with{" "}
              <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 text-[11px] text-[var(--text-primary)]">[mm:ss]</code> to pin exact timing.
            </p>
            {referenceText.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setReferenceText("")}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                <Eraser className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>

          {/* Compact Quick-Insert Chip Bar */}
          <div
            data-lyrics-chip-bar="true"
            className="flex flex-wrap items-center gap-1.5"
          >
            {QUICK_MARKER_CHIPS.map((chip) => (
              <button
                key={chip.tag}
                type="button"
                disabled={busy}
                onClick={() => insertMarkerAtCursor(chip.tag)}
                className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-border)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                {chip.label}
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={insertLiveTimePinAtCursorLine}
              title="Insert current playback time [mm:ss] at the start of the active line"
              className="adaptive-accent-soft inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold tabular-nums transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              <Clock className="h-3 w-3" />
              <span>+ Pin Time {livePinLabel}</span>
            </button>
          </div>

          <textarea
            ref={textareaRef}
            value={referenceText}
            onChange={(e) => setReferenceText(e.target.value)}
            rows={11}
            placeholder="Paste lyrics here (optional), or leave blank for full AI detection..."
            aria-label="Editable lyrics text"
            className="mb-scroll select-text w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-subdued)] focus:border-[var(--accent-text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-ring)]"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] tabular-nums text-[var(--text-subdued)]">
              {editedLines.length > 0
                ? pinnedLineCount > 0
                  ? `${editedLines.length} lines · ${pinnedLineCount} time ${pinnedLineCount === 1 ? "pin" : "pins"} · use Re-sync with AI`
                  : canSaveTextOnly
                    ? `${editedLines.length} ${editedLines.length === 1 ? "line" : "lines"} · matches synced timing`
                    : hadInitialLyrics && syncedExistingLineCount > 0
                      ? `Line count changed (${syncedExistingLineCount} → ${editedLines.length}) · use Re-sync with AI`
                      : `${editedLines.length} ${editedLines.length === 1 ? "line" : "lines"}`
                : "Blank — AI will transcribe from scratch"}
            </span>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
              >
                Cancel
              </button>

              {canSaveTextOnly && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveTextOnly()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  {savingTextOnly ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                  )}
                  <span>Save Text Only</span>
                </button>
              )}

              <button
                type="submit"
                disabled={busy}
                className="adaptive-accent inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-5 py-2 text-xs font-bold shadow-md transition-transform hover:scale-[1.02] disabled:opacity-50"
              >
                {submittingAi ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>
                  {referenceText.trim() && hadInitialLyrics
                    ? "Re-sync with AI"
                    : "Detect & Sync"}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
