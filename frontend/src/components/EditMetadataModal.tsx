"use client";

import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { Track } from "@/types/studioflow";
import { Tooltip } from "@/components/Tooltip";

export const CURATED_GENRES = [
  "Pop",
  "Heartbreak / Sad",
  "Romantic / Chill",
  "K-Drama OST",
  "Worship / Praise",
  "Soundtrack / Cinematic",
  "R&B / Soul",
  "Jazz / Neo-Soul",
  "Acoustic / Folk",
  "Indie / Alternative",
  "Rock",
  "Classical / Instrumental",
  "Hip-Hop / Rap",
  "Electronic / Lo-Fi",
  "Upbeat / Energetic",
] as const;

interface EditMetadataModalProps {
  track: Track | null;
  availableGenres?: string[];
  onClose: () => void;
  onSave: (
    trackId: string,
    data: { title: string; artist: string; album: string; genre?: string }
  ) => Promise<void>;
}

export function EditMetadataModal({
  track,
  availableGenres,
  onClose,
  onSave,
}: EditMetadataModalProps) {
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [album, setAlbum] = useState("");
  const [genreSelect, setGenreSelect] = useState("");
  const [customGenre, setCustomGenre] = useState("");
  const [saving, setSaving] = useState(false);

  const genreOptions = React.useMemo(() => {
    const src =
      availableGenres && availableGenres.length > 0
        ? availableGenres
        : [...CURATED_GENRES];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const g of src) {
      const cleaned = g.trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(cleaned);
      }
    }
    return out;
  }, [availableGenres]);

  const trackRef = React.useRef<Track | null>(track);
  trackRef.current = track;
  const genreOptionsRef = React.useRef<string[]>(genreOptions);
  genreOptionsRef.current = genreOptions;

  // Initialize form strictly once when opening for a track so live playback/polling never resets typing
  useEffect(() => {
    const active = trackRef.current;
    if (active) {
      setTitle(active.title);
      setArtist(active.artist);
      setAlbum(active.album);
      const currentGenre = (active.genre ?? "").trim();
      const opts = genreOptionsRef.current;
      if (!currentGenre) {
        setGenreSelect("");
        setCustomGenre("");
      } else if (
        opts.some((g) => g.toLowerCase() === currentGenre.toLowerCase())
      ) {
        const matched = opts.find(
          (g) => g.toLowerCase() === currentGenre.toLowerCase()
        )!;
        setGenreSelect(matched);
        setCustomGenre("");
      } else {
        setGenreSelect("__custom__");
        setCustomGenre(currentGenre);
      }
    }
  }, [track?.id]);

  if (!track) return null;

  const resolvedGenre =
    genreSelect === "__custom__" ? customGenre.trim() : genreSelect;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const payload: {
        title: string;
        artist: string;
        album: string;
        genre?: string;
      } = {
        title: title.trim(),
        artist: artist.trim() || "Unknown Artist",
        album: album.trim() || "Unknown Album",
      };
      // Only send `genre` if user actually modified it so untouched AI genres keep their source
      if (resolvedGenre !== (track.genre ?? "").trim()) {
        payload.genre = resolvedGenre;
      }
      await onSave(track.id, payload);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-metadata-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[0_24px_60px_rgba(0,0,0,0.45)]">
        <div className="flex items-center justify-between px-6 pb-3 pt-5">
          <h2
            id="edit-metadata-title"
            className="text-lg font-bold tracking-[-0.02em] text-[var(--text-primary)]"
          >
            Edit Track Details
          </h2>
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
              htmlFor="meta-title"
              className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Title
            </label>
            <input
              id="meta-title"
              type="text"
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
            />
          </div>

          <div>
            <label
              htmlFor="meta-artist"
              className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Artist
            </label>
            <input
              id="meta-artist"
              type="text"
              value={artist}
              onChange={(e) => setArtist(e.target.value)}
              className="w-full select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
            />
          </div>

          <div>
            <label
              htmlFor="meta-album"
              className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Album
            </label>
            <input
              id="meta-album"
              type="text"
              value={album}
              onChange={(e) => setAlbum(e.target.value)}
              className="w-full select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="meta-genre"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                Genre / Mood
              </label>
              {track.genre_source && (
                <span className="text-[11px] text-[var(--text-subdued)]">
                  {track.genre_source === "manual"
                    ? "Manual (protected from AI)"
                    : "Auto-detected"}
                </span>
              )}
            </div>
            <select
              id="meta-genre"
              value={genreSelect}
              onChange={(e) => setGenreSelect(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
            >
              <option value="">Unclassified</option>
              {genreOptions.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
              <option value="__custom__">Custom genre...</option>
            </select>

            {genreSelect === "__custom__" && (
              <input
                type="text"
                maxLength={100}
                value={customGenre}
                onChange={(e) => setCustomGenre(e.target.value)}
                placeholder="Enter custom English genre..."
                className="mt-2 w-full select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
              />
            )}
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
              disabled={saving || !title.trim()}
              className="rounded-full bg-[var(--pill-primary-bg)] px-5 py-2 text-xs font-bold text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
