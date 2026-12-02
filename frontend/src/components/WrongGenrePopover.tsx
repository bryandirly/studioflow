"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Plus, Tag, X } from "lucide-react";
import type { GenreSummary, Track } from "@/types/studioflow";
import { Tooltip } from "@/components/Tooltip";

export type WrongGenreTriggerVariant =
  | "icon"
  | "text-pill"
  | "inline-link"
  | "menu-item";

interface WrongGenrePopoverProps {
  track: Track;
  genres: GenreSummary[];
  onMoveTrackGenre: (track: Track, targetGenre: string) => Promise<void>;
  variant?: WrongGenreTriggerVariant;
  className?: string;
  onOpenChange?: (open: boolean) => void;
}

interface PopoverCoords {
  top: number;
  left: number;
  maxListHeight: number;
}

const POPOVER_WIDTH = 264;
const VIEWPORT_PAD = 12;

export function WrongGenrePopover({
  track,
  genres,
  onMoveTrackGenre,
  variant = "icon",
  className = "",
  onOpenChange,
}: WrongGenrePopoverProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [customInput, setCustomInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const sortedGenres = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const g of genres) {
      const name = g.name.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(name);
      }
    }
    if (track.genre?.trim()) {
      const key = track.genre.trim().toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(track.genre.trim());
      }
    }
    return list.sort((a, b) => a.localeCompare(b));
  }, [genres, track.genre]);

  const setOpenState = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
    if (!next) {
      setCustomInput("");
    }
  };

  const computeCoords = () => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const estimatedHeight = 316;
    const spaceBelow = vh - rect.bottom - VIEWPORT_PAD;
    const spaceAbove = rect.top - VIEWPORT_PAD;
    const openAbove = spaceBelow < 250 && spaceAbove > spaceBelow;

    let left = rect.right - POPOVER_WIDTH;
    if (left < VIEWPORT_PAD) {
      left = Math.min(rect.left, vw - POPOVER_WIDTH - VIEWPORT_PAD);
    }
    left = Math.max(VIEWPORT_PAD, Math.min(vw - POPOVER_WIDTH - VIEWPORT_PAD, left));

    if (openAbove) {
      const avail = Math.max(140, Math.min(estimatedHeight, spaceAbove - 8));
      const top = Math.max(VIEWPORT_PAD, rect.top - avail - 6);
      setCoords({
        top,
        left,
        maxListHeight: Math.max(112, avail - 116),
      });
    } else {
      const avail = Math.max(160, Math.min(estimatedHeight, spaceBelow - 8));
      setCoords({
        top: rect.bottom + 6,
        left,
        maxListHeight: Math.max(112, avail - 116),
      });
    }
  };

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (open) {
      setOpenState(false);
    } else {
      computeCoords();
      setOpenState(true);
    }
  };

  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        popoverRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setOpenState(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpenState(false);
      }
    };

    const handleScrollOrResize = (e: Event) => {
      if (
        e.type === "scroll" &&
        popoverRef.current &&
        e.target instanceof Node &&
        popoverRef.current.contains(e.target)
      ) {
        return;
      }
      setOpenState(false);
    };

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleScrollOrResize);
    window.addEventListener("scroll", handleScrollOrResize, true);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleScrollOrResize);
      window.removeEventListener("scroll", handleScrollOrResize, true);
    };
  }, [open]);

  const currentGenreKey = (track.genre ?? "").trim().toLowerCase();

  const handleSelectGenre = async (targetGenre: string) => {
    const cleaned = targetGenre.trim();
    if (!cleaned || submitting) return;
    if (cleaned.toLowerCase() === currentGenreKey) {
      setOpenState(false);
      return;
    }
    setSubmitting(true);
    setOpenState(false);
    try {
      await onMoveTrackGenre(track, cleaned);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCustomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleaned = customInput.trim();
    if (!cleaned || submitting) return;
    await handleSelectGenre(cleaned);
  };

  const triggerNode =
    variant === "menu-item" ? (
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${className}`}
      >
        <Tag className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
        <span>Wrong genre? Move to...</span>
      </button>
    ) : variant === "text-pill" ? (
      <Tooltip content="Wrong genre? Move to...">
        <button
          ref={triggerRef}
          type="button"
          onClick={handleToggle}
          aria-label={`Change genre for ${track.title}`}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition-all hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
            open ? "border-[var(--border-strong)] text-[var(--text-primary)] opacity-100" : ""
          } ${className}`}
        >
          <Tag className="h-2.5 w-2.5" />
          <span>Wrong genre?</span>
        </button>
      </Tooltip>
    ) : variant === "inline-link" ? (
      <Tooltip content="Wrong genre? Move to...">
        <button
          ref={triggerRef}
          type="button"
          onClick={handleToggle}
          aria-label={`Change genre for ${track.title}`}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
            open ? "border-[var(--accent-ring)] text-[var(--accent-text)]" : ""
          } ${className}`}
        >
          <Tag className="h-2.5 w-2.5" />
          <span>Wrong genre?</span>
        </button>
      </Tooltip>
    ) : (
      <Tooltip content="Wrong genre? Move to...">
        <button
          ref={triggerRef}
          type="button"
          onClick={handleToggle}
          aria-label={`Wrong genre? Move ${track.title} to another genre`}
          className={`rounded-full p-1 text-[var(--text-secondary)] transition-all hover:text-[var(--text-primary)] ${
            open
              ? "text-[var(--accent-text)] opacity-100"
              : "opacity-0 group-hover:opacity-100"
          } ${className}`}
        >
          <Tag className="h-3.5 w-3.5" />
        </button>
      </Tooltip>
    );

  const portalContent =
    open && coords && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Wrong genre? Move to..."
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              width: POPOVER_WIDTH,
              zIndex: 80,
            }}
            className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[0_20px_50px_rgba(0,0,0,0.45)]"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                Wrong genre? Move to...
              </span>
              <button
                type="button"
                onClick={() => setOpenState(false)}
                aria-label="Close genre menu"
                className="rounded-full p-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Active Genre List */}
            <div
              className="mb-scroll overflow-y-auto p-1.5"
              style={{ maxHeight: coords.maxListHeight }}
            >
              {sortedGenres.length === 0 ? (
                <p className="px-2.5 py-2 text-xs text-[var(--text-secondary)]">
                  Type a custom genre below.
                </p>
              ) : (
                sortedGenres.map((genreName) => {
                  const isCurrent = genreName.toLowerCase() === currentGenreKey;
                  return (
                    <button
                      key={genreName}
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleSelectGenre(genreName)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors ${
                        isCurrent
                          ? "bg-[var(--bg-elevated)] font-semibold text-[var(--accent-text)]"
                          : "font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <span className="truncate">{genreName}</span>
                      {isCurrent && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {/* Inline + Custom genre... Input */}
            <form
              onSubmit={handleCustomSubmit}
              className="flex items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 p-2"
            >
              <input
                type="text"
                maxLength={100}
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                placeholder="+ Custom genre..."
                aria-label="Create and move to custom genre"
                className="min-w-0 flex-1 select-text rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none focus:border-[var(--accent-text)]"
              />
              <button
                type="submit"
                disabled={!customInput.trim() || submitting}
                aria-label="Add custom genre and move track"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)] transition-opacity hover:opacity-90 disabled:opacity-35"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      {triggerNode}
      {portalContent}
    </>
  );
}
