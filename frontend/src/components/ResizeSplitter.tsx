"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

interface ResizeSplitterProps {
  side: "left" | "right";
  label: string;
  onResizeDelta: (deltaX: number) => void;
  onReset: () => void;
  onDragStateChange?: (dragging: boolean) => void;
}

export function ResizeSplitter({
  side,
  label,
  onResizeDelta,
  onReset,
  onDragStateChange,
}: ResizeSplitterProps) {
  const [dragging, setDragging] = useState(false);
  const lastXRef = useRef<number>(0);
  const onResizeDeltaRef = useRef(onResizeDelta);
  const onDragStateChangeRef = useRef(onDragStateChange);

  onResizeDeltaRef.current = onResizeDelta;
  onDragStateChangeRef.current = onDragStateChange;

  const stopDrag = useCallback(() => {
    setDragging(false);
    onDragStateChangeRef.current?.(false);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }, []);

  useEffect(() => {
    if (!dragging) return;

    const handleMove = (e: PointerEvent) => {
      const dx = e.clientX - lastXRef.current;
      lastXRef.current = e.clientX;
      if (dx !== 0) {
        onResizeDeltaRef.current(side === "left" ? dx : -dx);
      }
    };

    const handleUp = () => {
      stopDrag();
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [dragging, side, stopDrag]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title="Drag to resize column • Double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        lastXRef.current = e.clientX;
        setDragging(true);
        onDragStateChange?.(true);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
      }}
      onDoubleClick={(e) => {
        e.preventDefault();
        onReset();
      }}
      className="group relative hidden h-full w-2 shrink-0 cursor-col-resize items-center justify-center xl:flex"
    >
      <span
        className={`h-[72%] w-[2px] rounded-full transition-all duration-150 ${
          dragging
            ? "h-full bg-[#344879] opacity-100 dark:bg-[#7185A8]"
            : "bg-[#344879]/0 opacity-0 group-hover:bg-[#344879]/85 group-hover:opacity-100 dark:group-hover:bg-[#7185A8]"
        }`}
      />
    </div>
  );
}
