"use client";

import React, { useEffect, useState } from "react";
import { Loader2, Sparkles, X } from "lucide-react";
import type { Track } from "@/types/studioflow";
import { api } from "@/lib/api";
import { useToast } from "@/context/ToastContext";

interface AutoDetectLyricsModalProps {
  open: boolean;
  track: Track;
  onClose: () => void;
  onJobQueued?: () => void;
}

export function AutoDetectLyricsModal({
  open,
  track,
  onClose,
  onJobQueued,
}: AutoDetectLyricsModalProps) {
  const { showToast } = useToast();
  const [referenceText, setReferenceText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Reset textarea cleanly whenever opening for a different track
  useEffect(() => {
    if (open) {
      setReferenceText("");
      setSubmitting(false);
    }
  }, [open, track.id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    const trimmed = referenceText.trim();
    try {
      const res = await api.startLyricsTranscription(track.id, {
        reference_lyrics: trimmed ? trimmed : null,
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
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Auto-Detect Lyrics (AI)"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="marble-panel w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-panel)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="marble-blue-accent flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#7185A8]/45 text-[#F2F4F8]">
                <Sparkles className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                  Auto-Detect Lyrics (AI)
                </h3>
                <p className="truncate text-xs text-[var(--text-secondary)]">
                  {track.title} • {track.artist}
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close Auto-Detect Lyrics modal"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body — Single Optional Textarea + Single Detect & Sync Action */}
        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
            Optional: paste lyrics below (full or partial) to help AI match
            spelling and phrasing accurately, or leave blank to transcribe
            automatically.
          </p>

          <textarea
            value={referenceText}
            onChange={(e) => setReferenceText(e.target.value)}
            rows={9}
            placeholder="Paste lyrics here (optional)..."
            aria-label="Reference lyrics (optional)"
            className="mb-scroll select-text w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-subdued)] focus:border-[var(--accent-text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-ring)]"
          />

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="marble-blue-accent inline-flex items-center gap-1.5 rounded-full border border-[#7185A8]/45 px-5 py-2 text-xs font-bold text-[#F2F4F8] shadow-md transition-transform hover:scale-[1.02] disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>Detect & Sync</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
