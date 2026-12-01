"use client";

import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { Playlist } from "@/types/studioflow";
import { Tooltip } from "@/components/Tooltip";

interface PlaylistModalProps {
  open: boolean;
  editingPlaylist?: Playlist | null;
  onClose: () => void;
  onSubmit: (payload: { name: string; description: string }) => Promise<void>;
}

export function PlaylistModal({
  open,
  editingPlaylist = null,
  onClose,
  onSubmit,
}: PlaylistModalProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName(editingPlaylist?.name ?? "");
      setDescription(editingPlaylist?.description ?? "");
    }
  }, [open, editingPlaylist]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const isEdit = Boolean(editingPlaylist);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      await onSubmit({
        name: trimmed,
        description: description.trim(),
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
      aria-labelledby="playlist-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[0_24px_60px_rgba(0,0,0,0.45)]">
        <div className="flex items-center justify-between px-6 pb-3 pt-5">
          <h2
            id="playlist-modal-title"
            className="text-lg font-bold tracking-[-0.02em] text-[var(--text-primary)]"
          >
            {isEdit ? "Edit Playlist Details" : "Create Playlist"}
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
              htmlFor="playlist-name-input"
              className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Playlist Name
            </label>
            <input
              id="playlist-name-input"
              type="text"
              required
              autoFocus
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Sunday Rehearsal, Piano Ballads..."
              className="w-full select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
            />
          </div>

          <div>
            <label
              htmlFor="playlist-desc-input"
              className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Description{" "}
              <span className="font-normal text-[var(--text-subdued)]">
                (optional)
              </span>
            </label>
            <textarea
              id="playlist-desc-input"
              rows={3}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Add notes, setlist order, or practice focus..."
              className="w-full resize-none select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none focus:border-[var(--accent-text)] focus:ring-1 focus:ring-[var(--accent-text)]"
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
              disabled={saving || !name.trim()}
              className="rounded-full bg-[var(--pill-primary-bg)] px-5 py-2 text-xs font-bold text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {saving
                ? isEdit
                  ? "Saving..."
                  : "Creating..."
                : isEdit
                  ? "Save Changes"
                  : "Create Playlist"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
