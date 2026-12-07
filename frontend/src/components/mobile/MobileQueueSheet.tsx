"use client";

import React, { useEffect, useRef, useState } from "react";
import { Disc3, ListMusic, X } from "lucide-react";
import type { MobileTrack } from "@/lib/mobile/types";

interface MobileQueueSheetProps {
  open: boolean;
  queue: MobileTrack[];
  currentIndex: number;
  coverUrls: Record<string, string>;
  contextLabel: string;
  onClose: () => void;
  onSelectTrack: (index: number) => void;
}

export function MobileQueueSheet({
  open,
  queue,
  currentIndex,
  coverUrls,
  contextLabel,
  onClose,
  onSelectTrack,
}: MobileQueueSheetProps) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);
  const [dragY, setDragY] = useState(0);
  const dragStartY = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setRendered(true);
      const raf = window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => setVisible(true));
      });
      return () => window.cancelAnimationFrame(raf);
    }
    setVisible(false);
    setDragY(0);
    const tid = window.setTimeout(() => setRendered(false), 260);
    return () => window.clearTimeout(tid);
  }, [open]);

  if (!rendered) return null;

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;
  const upcomingItems = queue
    .map((track, idx) => ({ track, idx }))
    .filter(({ idx }) => idx > currentIndex);

  const handleTouchStart = (e: React.TouchEvent) => {
    dragStartY.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (dragStartY.current === null) return;
    const dy = (e.touches[0]?.clientY ?? 0) - dragStartY.current;
    if (dy > 0) setDragY(Math.min(280, dy));
  };

  const handleTouchEnd = () => {
    if (dragY > 90) {
      setDragY(0);
      dragStartY.current = null;
      onClose();
      return;
    }
    setDragY(0);
    dragStartY.current = null;
  };

  return (
    <div
      data-mobile-queue-sheet="true"
      className={`fixed inset-0 z-[105] flex flex-col justify-end bg-black/60 backdrop-blur-sm transition-opacity duration-250 ${
        visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
      }`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[80dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl will-change-transform"
        style={{
          paddingBottom: "max(16px, env(safe-area-inset-bottom))",
          transform: visible
            ? `translate3d(0, ${dragY}px, 0)`
            : "translate3d(0, 100%, 0)",
          transition:
            dragY > 0
              ? "none"
              : "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        {/* Drag handle & Header */}
        <div
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          className="shrink-0 px-5 pb-3 pt-3"
        >
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)]" />
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-base font-extrabold tracking-[-0.02em] text-[var(--text-primary)]">
                Queue
              </h3>
              <p className="truncate text-xs text-[var(--text-secondary)]">
                {contextLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close queue"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] active:scale-95"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* Scrollable Queue Items */}
        <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {currentTrack && (
            <div className="mb-4">
              <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--text-subdued)]">
                Now Playing
              </p>
              <div className="flex items-center gap-3 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2.5">
                <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-elevated)]">
                  {coverUrls[currentTrack.id] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={coverUrls[currentTrack.id]}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center">
                      <Disc3 className="h-5 w-5 text-[var(--text-subdued)]" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-[var(--accent-text)]">
                    {currentTrack.title}
                  </p>
                  <p className="truncate text-xs text-[var(--text-secondary)]">
                    {currentTrack.artist}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div>
            <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--text-subdued)]">
              Next Up ({upcomingItems.length})
            </p>
            {upcomingItems.length === 0 ? (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-6 text-center">
                <ListMusic className="mx-auto mb-2 h-7 w-7 text-[var(--text-subdued)]" />
                <p className="text-xs font-semibold text-[var(--text-secondary)]">
                  End of queue
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                {upcomingItems.map(({ track, idx }) => {
                  const thumb = coverUrls[track.id];
                  return (
                    <button
                      key={`${track.id}-${idx}`}
                      type="button"
                      onClick={() => {
                        onSelectTrack(idx);
                        onClose();
                      }}
                      className="flex min-h-[56px] w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors active:bg-[var(--bg-hover)]"
                    >
                      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-elevated)]">
                        {thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={thumb}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center">
                            <Disc3 className="h-4.5 w-4.5 text-[var(--text-subdued)]" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {track.title}
                        </p>
                        <p className="truncate text-xs text-[var(--text-secondary)]">
                          {track.artist}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
