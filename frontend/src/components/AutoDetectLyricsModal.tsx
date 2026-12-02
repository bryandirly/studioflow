"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Eraser, Loader2, Pencil, Sparkles, X } from "lucide-react";
import type { Track, TrackLyrics } from "@/types/studioflow";
import { api } from "@/lib/api";
import { useToast } from "@/context/ToastContext";

interface AutoDetectLyricsModalProps {
  open: boolean;
  track: Track;
  existingLyrics?: TrackLyrics | null;
  onClose: () => void;
  onJobQueued?: () => void;
  onLyricsSaved?: () => Promise<void> | void;
}

const LRC_TAG_RE = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g;

function extractEditableLines(lyrics?: TrackLyrics | null): string[] {
  if (!lyrics) return [];
  if (lyrics.lines && lyrics.lines.length > 0) {
    return lyrics.lines
      .map((ln) => (ln.text || "").replace(LRC_TAG_RE, "").trim())
      .filter(Boolean);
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

export function AutoDetectLyricsModal({
  open,
  track,
  existingLyrics,
  onClose,
  onJobQueued,
  onLyricsSaved,
}: AutoDetectLyricsModalProps) {
  const { showToast } = useToast();
  const [referenceText, setReferenceText] = useState("");
  const [submittingAi, setSubmittingAi] = useState(false);
  const [savingTextOnly, setSavingTextOnly] = useState(false);
  const [hadInitialLyrics, setHadInitialLyrics] = useState(false);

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

  const syncedExistingLineCount = useMemo(() => {
    if (!existingLyrics || existingLyrics.track_id !== track.id || !existingLyrics.has_synced) {
      return 0;
    }
    return existingLyrics.lines.length;
  }, [existingLyrics, track.id]);

  const canSaveTextOnly =
    hadInitialLyrics &&
    syncedExistingLineCount > 0 &&
    editedLines.length === syncedExistingLineCount;

  if (!open) return null;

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
        <form onSubmit={handleSubmit} className="space-y-3.5 p-5">
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {hadInitialLyrics
                ? "Edit any misheard words below, then re-sync so AI aligns timestamps to your corrected lyrics."
                : "Optional: paste lyrics below (full or partial) to help AI match spelling and phrasing accurately, or leave blank to transcribe automatically."}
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

          <textarea
            value={referenceText}
            onChange={(e) => setReferenceText(e.target.value)}
            rows={11}
            placeholder="Paste lyrics here (optional)..."
            aria-label="Editable lyrics text"
            className="mb-scroll select-text w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-subdued)] focus:border-[var(--accent-text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-ring)]"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] tabular-nums text-[var(--text-subdued)]">
              {editedLines.length > 0
                ? canSaveTextOnly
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
