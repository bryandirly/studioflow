"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  Clock,
  Globe,
  Loader2,
  Search,
  Sparkles,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/format";
import type { LyricsSearchCandidate, Track } from "@/types/studioflow";
import { Tooltip } from "@/components/Tooltip";

interface LyricsSearchModalProps {
  open: boolean;
  track: Track;
  onClose: () => void;
  onSelectCandidate: (candidate: LyricsSearchCandidate) => Promise<void>;
  onUseAndResyncCandidate?: (candidate: LyricsSearchCandidate) => Promise<void>;
}

function buildDefaultQuery(track: Track): string {
  const artist =
    track.artist && track.artist !== "Unknown Artist" ? track.artist.trim() : "";
  return artist ? `${track.title} ${artist}` : track.title;
}

export function LyricsSearchModal({
  open,
  track,
  onClose,
  onSelectCandidate,
  onUseAndResyncCandidate,
}: LyricsSearchModalProps) {
  const [query, setQuery] = useState(() => buildDefaultQuery(track));
  const [results, setResults] = useState<LyricsSearchCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [resyncingId, setResyncingId] = useState<number | null>(null);

  const runSearch = useCallback(
    async (searchText: string, useStructured = false) => {
      setLoading(true);
      setOffline(false);
      setStatusMessage(null);
      try {
        const res = await api.searchOnlineLyrics(
          useStructured
            ? {
                trackName: track.title,
                artistName:
                  track.artist !== "Unknown Artist" ? track.artist : undefined,
                duration: track.duration_sec,
              }
            : {
                q: searchText,
                duration: track.duration_sec,
              }
        );
        setResults(res.results);
        setOffline(res.offline);
        setStatusMessage(res.message);
      } catch (err) {
        setResults([]);
        setOffline(true);
        setStatusMessage(
          err instanceof Error
            ? err.message
            : "Could not reach LRCLIB. Check your internet connection."
        );
      } finally {
        setLoading(false);
      }
    },
    [track.artist, track.duration_sec, track.title]
  );

  // Auto-populate and search immediately when modal opens
  useEffect(() => {
    if (!open) return;
    const initial = buildDefaultQuery(track);
    setQuery(initial);
    void runSearch(initial, true);
  }, [open, track, runSearch]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || loading) return;
    void runSearch(query.trim(), false);
  };

  const handleUse = async (candidate: LyricsSearchCandidate) => {
    if (savingId !== null || resyncingId !== null) return;
    setSavingId(candidate.id);
    try {
      await onSelectCandidate(candidate);
      onClose();
    } finally {
      setSavingId(null);
    }
  };

  const handleUseAndResync = async (candidate: LyricsSearchCandidate) => {
    if (!onUseAndResyncCandidate || savingId !== null || resyncingId !== null) return;
    setResyncingId(candidate.id);
    try {
      await onUseAndResyncCandidate(candidate);
      onClose();
    } finally {
      setResyncingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lyrics-search-title"
    >
      <div className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[0_24px_60px_rgba(0,0,0,0.5)]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-panel)] px-6 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="adaptive-accent flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--accent-border)]">
              <Globe className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="lyrics-search-title"
                className="text-lg font-bold tracking-[-0.02em] text-[var(--text-primary)]"
              >
                Search Online Lyrics
              </h2>
              <p className="truncate text-xs text-[var(--text-secondary)]">
                Powered by LRCLIB • Saved locally for 100% offline playback
              </p>
            </div>
          </div>
          <Tooltip content="Close">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close online lyrics search"
              className="rounded-full p-2 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>

        {/* Search Input Bar */}
        <form
          onSubmit={handleSubmit}
          className="flex shrink-0 items-center gap-2 border-b border-[var(--border-panel)] bg-[var(--bg-elevated)]/60 px-6 py-3.5"
        >
          <div className="flex min-w-0 flex-1 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2 focus-within:border-[var(--accent-text)] focus-within:ring-1 focus-within:ring-[var(--accent-text)]">
            <Search className="mr-2 h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search song title or artist..."
              aria-label="Search online lyrics"
              className="select-text w-full min-w-0 bg-transparent text-sm text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear query"
                className="ml-1 rounded-full p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="adaptive-accent inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-5 py-2 text-xs font-bold disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Search className="h-3.5 w-3.5" />
            )}
            <span>Search</span>
          </button>
        </form>

        {/* Track Duration Hint */}
        <div className="flex shrink-0 items-center justify-between px-6 pt-3 text-[11px] text-[var(--text-secondary)]">
          <span className="truncate">
            Active track:{" "}
            <strong className="text-[var(--text-primary)]">{track.title}</strong>
            {" — "}
            {track.artist}
          </span>
          {track.duration_sec > 0 && (
            <span className="ml-2 inline-flex shrink-0 items-center gap-1 tabular-nums text-[var(--text-subdued)]">
              <Clock className="h-3 w-3" />
              {formatTime(track.duration_sec)}
            </span>
          )}
        </div>

        {/* Results List */}
        <div className="mb-scroll min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {loading ? (
            <div className="flex h-48 flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-[var(--accent-text)]" />
              <p className="text-xs font-medium text-[var(--text-secondary)]">
                Searching LRCLIB for synced lyrics...
              </p>
            </div>
          ) : offline ? (
            <div className="flex h-48 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-6 text-center">
              <WifiOff className="mb-2.5 h-8 w-8 text-[var(--text-subdued)]" />
              <p className="text-sm font-bold text-[var(--text-primary)]">
                Online lyrics search unavailable
              </p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">
                {statusMessage ||
                  "Could not reach LRCLIB. Check your connection, or use local offline playback and Auto-Detect (AI) when available."}
              </p>
            </div>
          ) : results.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-6 text-center">
              <Search className="mb-2.5 h-7 w-7 text-[var(--text-subdued)]" />
              <p className="text-sm font-bold text-[var(--text-primary)]">
                No matching lyrics found
              </p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">
                {statusMessage ||
                  "Try removing extra keywords or searching by just the song title and primary artist."}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {results.map((cand) => {
                const durationDiff =
                  cand.duration !== null && track.duration_sec > 0
                    ? Math.abs(cand.duration - track.duration_sec)
                    : null;
                const durationClose = durationDiff !== null && durationDiff <= 5;
                const durationMismatch = durationDiff !== null && durationDiff > 5;
                const isSaving = savingId === cand.id;
                const isResyncing = resyncingId === cand.id;
                const anyBusy = savingId !== null || resyncingId !== null;

                return (
                  <div
                    key={`${cand.id}-${cand.track_name}-${cand.artist_name}`}
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4 transition-colors hover:border-[var(--accent-text)]/45"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="truncate text-sm font-bold text-[var(--text-primary)]">
                            {cand.track_name}
                          </h3>
                          {cand.has_synced ? (
                            <span className="adaptive-accent inline-flex shrink-0 items-center rounded-full border border-[var(--accent-border)] px-2.5 py-0.5 text-[10px] font-bold">
                              Synced
                            </span>
                          ) : (
                            <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                              Plain
                            </span>
                          )}
                          {cand.duration !== null && (
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                                durationClose
                                  ? "adaptive-accent-soft border"
                                  : durationMismatch
                                    ? "border border-amber-500/35 bg-amber-500/12 text-amber-600 dark:text-amber-300"
                                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {formatTime(cand.duration)}
                              {durationClose
                                ? " • Match"
                                : durationMismatch && durationDiff !== null
                                  ? ` • ±${Math.round(durationDiff)}s (cover/live?)`
                                  : ""}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                          {cand.artist_name}
                          {cand.album_name ? ` • ${cand.album_name}` : ""}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {onUseAndResyncCandidate && (durationMismatch || !cand.has_synced) && (
                          <button
                            type="button"
                            disabled={anyBusy}
                            onClick={() => void handleUseAndResync(cand)}
                            title="Use these lyric words and align timing strictly to this audio track via AI"
                            className="adaptive-accent inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--accent-border)] px-3.5 py-1.5 text-xs font-bold transition-transform hover:scale-[1.03] disabled:opacity-50"
                          >
                            {isResyncing ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="h-3.5 w-3.5" />
                            )}
                            <span>{isResyncing ? "Queuing..." : "Re-sync to Cover (AI)"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={anyBusy}
                          onClick={() => void handleUse(cand)}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-4 py-1.5 text-xs font-bold text-[var(--pill-primary-fg)] transition-transform hover:scale-[1.03] hover:opacity-90 disabled:opacity-50"
                        >
                          {isSaving ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                          )}
                          <span>{isSaving ? "Saving..." : "Use Lyrics"}</span>
                        </button>
                      </div>
                    </div>

                    {cand.preview.length > 0 && (
                      <div className="mt-3 rounded-xl border border-[var(--border-panel)] bg-[var(--bg-elevated)]/70 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                        {cand.preview.slice(0, 3).map((line, idx) => (
                          <p key={idx} className="truncate">
                            {line}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
