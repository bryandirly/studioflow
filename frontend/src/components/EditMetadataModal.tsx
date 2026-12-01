"use client";

import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { Track } from "@/types/studioflow";
import { Tooltip } from "@/components/Tooltip";

interface EditMetadataModalProps {
  track: Track | null;
  onClose: () => void;
  onSave: (trackId: string, data: { title: string; artist: string; album: string }) => Promise<void>;
}

export function EditMetadataModal({ track, onClose, onSave }: EditMetadataModalProps) {
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [album, setAlbum] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (track) {
      setTitle(track.title);
      setArtist(track.artist);
      setAlbum(track.album);
    }
  }, [track]);

  if (!track) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      await onSave(track.id, {
        title: title.trim(),
        artist: artist.trim() || "Unknown Artist",
        album: album.trim() || "Unknown Album",
      });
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
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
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
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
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
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
            />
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
              className="rounded-full bg-[var(--pill-primary-bg)] px-5 py-2 text-xs font-bold text-[var(--pill-primary-fg)] transition-transform hover:scale-105 hover:opacity-90 disabled:opacity-40"
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
