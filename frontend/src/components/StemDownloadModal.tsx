"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Download,
  FileArchive,
  FileAudio,
  Layers,
  Loader2,
  X,
} from "lucide-react";
import type { StemInfo, StemName, Track } from "@/types/studioflow";
import { api } from "@/lib/api";
import { useToast } from "@/context/ToastContext";

interface StemDownloadModalProps {
  open: boolean;
  track: Track;
  availableStems: StemInfo[];
  onClose: () => void;
}

export function StemDownloadModal({
  open,
  track,
  availableStems,
  onClose,
}: StemDownloadModalProps) {
  const { showToast } = useToast();
  const [selected, setSelected] = useState<Set<StemName>>(new Set());
  const [format, setFormat] = useState<"mp3" | "wav">("mp3");
  const [mode, setMode] = useState<"separate" | "merged">("separate");
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (open) {
      setSelected(new Set(availableStems.map((s) => s.name as StemName)));
      setDownloading(false);
    }
  }, [open, availableStems]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !downloading) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, downloading, onClose]);

  if (!open || typeof document === "undefined") return null;

  const toggleStem = (name: StemName) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  const selectAll = () => {
    setSelected(new Set(availableStems.map((s) => s.name as StemName)));
  };

  const clearAll = () => {
    setSelected(new Set());
  };

  const selectedList = availableStems
    .map((s) => s.name as StemName)
    .filter((name) => selected.has(name));

  const isMulti = selectedList.length >= 2;

  const handleDownload = async () => {
    if (selectedList.length === 0 || downloading) return;
    setDownloading(true);
    try {
      const { blob, filename } = await api.downloadSelectedStems(track.id, {
        stems: selectedList,
        mode: isMulti ? mode : "separate",
        format,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast(`Downloaded "${filename}".`, "success");
      onClose();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to export selected stems.",
        "error"
      );
    } finally {
      setDownloading(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Download Stems"
      onClick={() => {
        if (!downloading) onClose();
      }}
    >
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold tracking-[-0.01em] text-[var(--text-primary)]">
              Download Stems
            </h2>
            <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
              {track.title} — {track.artist}
            </p>
          </div>
          <button
            type="button"
            disabled={downloading}
            onClick={onClose}
            aria-label="Close download modal"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Stem Checkboxes */}
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              Select Instruments ({selectedList.length}/{availableStems.length})
            </span>
            <div className="flex items-center gap-2 text-xs font-semibold">
              <button
                type="button"
                onClick={selectAll}
                className="text-[var(--accent-text)] hover:underline"
              >
                Select All
              </button>
              <span className="text-[var(--text-subdued)]">•</span>
              <button
                type="button"
                onClick={clearAll}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {availableStems.map((stem) => {
              const name = stem.name as StemName;
              const checked = selected.has(name);
              return (
                <button
                  key={stem.name}
                  type="button"
                  onClick={() => toggleStem(name)}
                  aria-pressed={checked}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    checked
                      ? "border-[var(--accent-ring)] bg-[var(--bg-hover)] text-[var(--text-primary)]"
                      : "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/60"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                        checked
                          ? "border-[var(--pill-primary-bg)] bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                          : "border-[var(--border-strong)] bg-transparent"
                      }`}
                    >
                      {checked && <Check className="h-3 w-3 stroke-[3]" />}
                    </span>
                    <span className="truncate text-xs font-semibold">
                      {stem.label}
                    </span>
                  </div>
                  <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-subdued)]">
                    {stem.mb.toFixed(1)} MB
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Audio Format Selector */}
        <div className="mt-4">
          <span className="mb-2 block text-xs font-medium text-[var(--text-secondary)]">
            Audio Format
          </span>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setFormat("mp3")}
              className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                format === "mp3"
                  ? "border-[var(--pill-primary-bg)] bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                  : "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <FileAudio className="h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold">MP3</p>
                <p
                  className={`text-[10px] ${
                    format === "mp3" ? "opacity-80" : "text-[var(--text-secondary)]"
                  }`}
                >
                  High-quality VBR, compact
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setFormat("wav")}
              className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                format === "wav"
                  ? "border-[var(--pill-primary-bg)] bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                  : "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <FileAudio className="h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold">WAV</p>
                <p
                  className={`text-[10px] ${
                    format === "wav" ? "opacity-80" : "text-[var(--text-secondary)]"
                  }`}
                >
                  Uncompressed 16-bit PCM
                </p>
              </div>
            </button>
          </div>
        </div>

        {/* Multi-Stem Export Mode (only when 2+ stems are checked) */}
        {isMulti && (
          <div className="mt-4">
            <span className="mb-2 block text-xs font-medium text-[var(--text-secondary)]">
              Multi-Stem Output
            </span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode("separate")}
                className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                  mode === "separate"
                    ? "border-[var(--pill-primary-bg)] bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                    : "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FileArchive className="h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-bold">Individual files (.zip)</p>
                  <p
                    className={`text-[10px] ${
                      mode === "separate"
                        ? "opacity-80"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {selectedList.length} separate {format.toUpperCase()} tracks
                  </p>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setMode("merged")}
                className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                  mode === "merged"
                    ? "border-[var(--pill-primary-bg)] bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                    : "border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Layers className="h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-bold">Merged mix (single audio)</p>
                  <p
                    className={`text-[10px] ${
                      mode === "merged"
                        ? "opacity-80"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    Custom backing track
                  </p>
                </div>
              </button>
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="mt-6 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={downloading}
            onClick={onClose}
            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={selectedList.length === 0 || downloading}
            onClick={() => void handleDownload()}
            className="marble-blue-accent inline-flex items-center gap-2 rounded-full border border-[#7185A8]/45 px-5 py-2 text-xs font-bold text-[#F2F4F8] shadow-md transition-transform hover:scale-[1.02] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:scale-100"
          >
            {downloading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Preparing download...</span>
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" />
                <span>
                  Download Selected
                  {selectedList.length > 0 ? ` (${selectedList.length})` : ""}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
