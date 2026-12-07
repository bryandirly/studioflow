"use client";

import React, { useEffect, useRef, useState } from "react";
import { GripVertical, ListMusic, X } from "lucide-react";
import type { MobileTrack } from "@/lib/mobile/types";
import { MobileCoverArt } from "@/components/mobile/MobileCoverArt";

interface MobileQueueSheetProps {
  open: boolean;
  queue: MobileTrack[];
  currentIndex: number;
  coverUrls: Record<string, string>;
  contextLabel: string;
  onClose: () => void;
  onSelectTrack: (index: number) => void;
  onReorderUpcoming: (fromUpcomingIdx: number, toUpcomingIdx: number) => void;
  onRemoveUpcoming: (queueIndex: number) => void;
}

const QUEUE_ROW_STEP_PX = 60;

export function MobileQueueSheet({
  open,
  queue,
  currentIndex,
  coverUrls,
  contextLabel,
  onClose,
  onSelectTrack,
  onReorderUpcoming,
  onRemoveUpcoming,
}: MobileQueueSheetProps) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);
  const [dragY, setDragY] = useState(0);
  const dragStartY = useRef<number | null>(null);

  // Touch-isolated drag-to-reorder state (activates ONLY via the GripVertical handle!)
  const [draggingFrom, setDraggingFrom] = useState<number | null>(null);
  const [draggingTo, setDraggingTo] = useState<number | null>(null);
  const [rowDragDeltaY, setRowDragDeltaY] = useState(0);
  const rowDragRef = useRef<{
    pointerId: number;
    from: number;
    startY: number;
    rowHeight: number;
    itemCount: number;
  } | null>(null);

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
    setDraggingFrom(null);
    setDraggingTo(null);
    setRowDragDeltaY(0);
    rowDragRef.current = null;
    const tid = window.setTimeout(() => setRendered(false), 260);
    return () => window.clearTimeout(tid);
  }, [open]);

  if (!rendered) return null;

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;
  const upcomingItems = queue
    .map((track, idx) => ({ track, idx }))
    .filter(({ idx }) => idx > currentIndex);

  const handleHeaderTouchStart = (e: React.TouchEvent) => {
    if (draggingFrom !== null) return;
    dragStartY.current = e.touches[0]?.clientY ?? null;
  };

  const handleHeaderTouchMove = (e: React.TouchEvent) => {
    if (draggingFrom !== null || dragStartY.current === null) return;
    const dy = (e.touches[0]?.clientY ?? 0) - dragStartY.current;
    if (dy > 0) setDragY(Math.min(280, dy));
  };

  const handleHeaderTouchEnd = () => {
    if (dragY > 90) {
      setDragY(0);
      dragStartY.current = null;
      onClose();
      return;
    }
    setDragY(0);
    dragStartY.current = null;
  };

  // Drag handle pointer lifecycle (strictly isolated from list scroll & sheet dismiss)
  const handleRowGripPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    upcomingPos: number
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const rowEl = e.currentTarget.closest<HTMLElement>("[data-mobile-queue-row]");
    const measuredH = rowEl ? rowEl.getBoundingClientRect().height + 4 : QUEUE_ROW_STEP_PX;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events in automated tests may not register capture
    }

    rowDragRef.current = {
      pointerId: e.pointerId,
      from: upcomingPos,
      startY: e.clientY,
      rowHeight: Math.max(48, measuredH),
      itemCount: upcomingItems.length,
    };
    setDraggingFrom(upcomingPos);
    setDraggingTo(upcomingPos);
    setRowDragDeltaY(0);
  };

  const handleRowGripPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const active = rowDragRef.current;
    if (!active || active.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dy = e.clientY - active.startY;
    setRowDragDeltaY(dy);
    const shiftSlots = Math.round(dy / active.rowHeight);
    const nextIdx = Math.max(
      0,
      Math.min(active.itemCount - 1, active.from + shiftSlots)
    );
    setDraggingTo(nextIdx);
  };

  const finishRowDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const active = rowDragRef.current;
    if (!active || active.pointerId !== e.pointerId) return;
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured
    }
    const finalFrom = active.from;
    const dy = e.clientY - active.startY;
    const finalTo = Math.max(
      0,
      Math.min(active.itemCount - 1, finalFrom + Math.round(dy / active.rowHeight))
    );
    rowDragRef.current = null;
    setDraggingFrom(null);
    setDraggingTo(null);
    setRowDragDeltaY(0);
    if (finalFrom !== finalTo) {
      onReorderUpcoming(finalFrom, finalTo);
    }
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
        className="flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl will-change-transform"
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
        {/* Drag Handle & Header */}
        <div
          onTouchStart={handleHeaderTouchStart}
          onTouchMove={handleHeaderTouchMove}
          onTouchEnd={handleHeaderTouchEnd}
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

        {/* Scrollable Queue Items (scrolling remains 100% native outside drag handles!) */}
        <div
          data-mobile-queue-scroll="true"
          className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-4"
        >
          {currentTrack && (
            <div className="mb-4">
              <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--text-subdued)]">
                Now Playing
              </p>
              <div className="flex items-center gap-3 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2.5">
                <MobileCoverArt
                  src={coverUrls[currentTrack.id]}
                  alt={currentTrack.title}
                  className="h-11 w-11 rounded-lg"
                  iconClassName="h-5 w-5"
                />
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
            <div className="mb-2 flex items-center justify-between px-1">
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--text-subdued)]">
                Next Up ({upcomingItems.length})
              </p>
              {upcomingItems.length > 1 && (
                <p className="text-[10px] font-medium text-[var(--text-subdued)]">
                  Drag ⋮⋮ to reorder
                </p>
              )}
            </div>

            {upcomingItems.length === 0 ? (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-6 text-center">
                <ListMusic className="mx-auto mb-2 h-7 w-7 text-[var(--text-subdued)]" />
                <p className="text-xs font-semibold text-[var(--text-secondary)]">
                  End of queue
                </p>
              </div>
            ) : (
              <div data-mobile-queue-upcoming="true" className="relative space-y-1">
                {upcomingItems.map(({ track, idx }, upcomingPos) => {
                  const thumb = coverUrls[track.id];
                  const isDragged = draggingFrom === upcomingPos;
                  let shiftY = 0;
                  const stepPx = rowDragRef.current?.rowHeight ?? QUEUE_ROW_STEP_PX;

                  if (
                    draggingFrom !== null &&
                    draggingTo !== null &&
                    !isDragged
                  ) {
                    if (
                      draggingFrom < draggingTo &&
                      upcomingPos > draggingFrom &&
                      upcomingPos <= draggingTo
                    ) {
                      shiftY = -stepPx;
                    } else if (
                      draggingFrom > draggingTo &&
                      upcomingPos >= draggingTo &&
                      upcomingPos < draggingFrom
                    ) {
                      shiftY = stepPx;
                    }
                  }

                  return (
                    <div
                      key={`${track.id}-${idx}`}
                      data-mobile-queue-row={upcomingPos}
                      data-mobile-queue-track-id={track.id}
                      className={`flex min-h-[56px] w-full items-center gap-2 rounded-xl border px-2 py-1.5 ${
                        isDragged
                          ? "relative z-20 border-[var(--accent-border)] bg-[var(--bg-elevated)] shadow-xl"
                          : "border-transparent bg-transparent"
                      }`}
                      style={{
                        transform: isDragged
                          ? `translate3d(0, ${rowDragDeltaY}px, 0) scale(1.02)`
                          : shiftY !== 0
                            ? `translate3d(0, ${shiftY}px, 0)`
                            : "translate3d(0, 0, 0)",
                        transition: isDragged
                          ? "box-shadow 150ms ease, border-color 150ms ease"
                          : "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (draggingFrom !== null) return;
                          onSelectTrack(idx);
                          onClose();
                        }}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left active:opacity-75"
                      >
                        <MobileCoverArt
                          src={thumb}
                          alt={track.title}
                          className="h-10 w-10 rounded-lg"
                          iconClassName="h-4.5 w-4.5"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                            {track.title}
                          </p>
                          <p className="truncate text-xs text-[var(--text-secondary)]">
                            {track.artist}
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        data-mobile-queue-remove={upcomingPos}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveUpcoming(idx);
                        }}
                        aria-label={`Remove ${track.title} from queue`}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-subdued)] active:bg-[var(--bg-elevated)] active:text-red-400"
                      >
                        <X className="h-4 w-4" />
                      </button>

                      <button
                        type="button"
                        data-mobile-queue-drag-handle={upcomingPos}
                        aria-label={`Reorder ${track.title}`}
                        onPointerDown={(e) =>
                          handleRowGripPointerDown(e, upcomingPos)
                        }
                        onPointerMove={handleRowGripPointerMove}
                        onPointerUp={finishRowDrag}
                        onPointerCancel={finishRowDrag}
                        style={{ touchAction: "none" }}
                        className={`flex h-10 w-9 shrink-0 cursor-grab items-center justify-center rounded-lg active:cursor-grabbing ${
                          isDragged
                            ? "text-[var(--accent-text)]"
                            : "text-[var(--text-subdued)]"
                        }`}
                      >
                        <GripVertical className="h-4.5 w-4.5" />
                      </button>
                    </div>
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
