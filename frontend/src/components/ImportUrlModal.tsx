"use client";

import React, { useMemo, useState } from "react";
import { Download, Link2, X } from "lucide-react";
import { Tooltip } from "@/components/Tooltip";

interface ImportUrlModalProps {
  open: boolean;
  onClose: () => void;
  onSubmitUrl: (url: string) => Promise<void>;
}

interface DetectedSource {
  valid: boolean;
  provider?: "youtube" | "spotify";
  label: string;
}

function detectClientSource(raw: string): DetectedSource | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { valid: false, label: "Enter an http:// or https:// URL" };
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname.toLowerCase().replace(/\/+$/, "");

    if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
      if (path === "/playlist" && parsed.searchParams.has("list")) {
        return { valid: true, provider: "youtube", label: "YouTube Playlist" };
      }
      if (
        path === "/watch" ||
        path === "/live" ||
        path.startsWith("/shorts/") ||
        path.startsWith("/embed/")
      ) {
        return { valid: true, provider: "youtube", label: "YouTube Video" };
      }
      return { valid: false, label: "Paste a YouTube video or playlist link" };
    }

    if (host === "youtu.be") {
      if (path.length > 1) {
        return { valid: true, provider: "youtube", label: "YouTube Video" };
      }
      return { valid: false, label: "Incomplete youtu.be link" };
    }

    if (host === "open.spotify.com") {
      let segments = path.split("/").filter(Boolean);
      if (segments[0]?.startsWith("intl-")) {
        segments = segments.slice(1);
      }
      if (segments.length >= 2) {
        if (segments[0] === "track") {
          return { valid: true, provider: "spotify", label: "Spotify Track" };
        }
        if (segments[0] === "playlist") {
          return { valid: true, provider: "spotify", label: "Spotify Playlist" };
        }
        if (segments[0] === "album") {
          return { valid: true, provider: "spotify", label: "Spotify Album" };
        }
      }
      return { valid: false, label: "Paste a Spotify track, album, or playlist link" };
    }

    return { valid: false, label: "Unsupported link — use YouTube or Spotify" };
  } catch {
    return { valid: false, label: "Enter a valid YouTube or Spotify URL" };
  }
}

export function ImportUrlModal({ open, onClose, onSubmitUrl }: ImportUrlModalProps) {
  const [url, setUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const detected = useMemo(() => detectClientSource(url), [url]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = url.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onSubmitUrl(trimmed);
      setUrl("");
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-url-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[0_24px_60px_rgba(0,0,0,0.45)]">
        <div className="flex items-center justify-between px-6 pb-3 pt-5">
          <div className="flex items-center gap-2.5">
            <Link2 className="h-5 w-5 text-[var(--accent-text)]" />
            <h2
              id="import-url-title"
              className="text-lg font-bold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              Import Audio from URL
            </h2>
          </div>
          <Tooltip content="Close">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-6 pb-6 pt-2">
          <div>
            <label
              htmlFor="import-url-input"
              className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]"
            >
              YouTube or Spotify URL
            </label>
            <input
              id="import-url-input"
              type="url"
              required
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=... or https://open.spotify.com/track/..."
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
            />

            <div className="mt-2.5 flex min-h-[24px] items-center justify-between">
              {detected ? (
                <span
                  className={`inline-flex items-center rounded-full px-3 py-0.5 text-[11px] font-bold ${
                    detected.valid
                      ? "marble-blue-accent border border-[#7185A8]/40 text-[#F2F4F8]"
                      : "bg-amber-500/20 text-amber-700 dark:text-amber-200"
                  }`}
                >
                  {detected.label}
                </span>
              ) : (
                <span className="text-xs text-[var(--text-secondary)]">
                  Source is detected automatically, saved locally, and auto-matched with lyrics.
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !url.trim() || (detected !== null && !detected.valid)}
              className="marble-blue-accent inline-flex items-center gap-1.5 rounded-full border border-[#7185A8]/45 px-5 py-2 text-xs font-bold text-[#F2F4F8] hover:scale-105 disabled:opacity-40 disabled:hover:scale-100"
            >
              <Download className="h-3.5 w-3.5 stroke-[2.5]" />
              {submitting ? "Queueing..." : "Download Audio"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
