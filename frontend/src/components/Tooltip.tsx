"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface TooltipProps {
  content: string;
  shortcut?: string;
  side?: "top" | "bottom";
  delayMs?: number;
  className?: string;
  children: React.ReactNode;
}

export function Tooltip({
  content,
  shortcut,
  side = "top",
  delayMs = 150,
  className = "inline-flex",
  children,
}: TooltipProps) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const [visible, setVisible] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [coords, setCoords] = useState<{
    x: number;
    y: number;
    placement: "top" | "bottom";
  }>({ x: 0, y: 0, placement: side });

  useEffect(() => {
    setMounted(true);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;

    let placement = side;
    if (side === "top" && rect.top < 52) {
      placement = "bottom";
    } else if (side === "bottom" && window.innerHeight - rect.bottom < 52) {
      placement = "top";
    }

    const clampedX = Math.max(88, Math.min(window.innerWidth - 88, centerX));
    const y = placement === "top" ? rect.top - 10 : rect.bottom + 10;
    setCoords({ x: clampedX, y, placement });
  };

  const handleShow = () => {
    if (!content) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    updatePosition();
    timerRef.current = window.setTimeout(() => {
      updatePosition();
      setVisible(true);
    }, delayMs);
  };

  const handleHide = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setVisible(false);
  };

  return (
    <span
      ref={triggerRef}
      onMouseEnter={handleShow}
      onMouseLeave={handleHide}
      onFocus={handleShow}
      onBlur={handleHide}
      onMouseDown={handleHide}
      className={className}
    >
      {children}
      {mounted &&
        visible &&
        createPortal(
          <div
            role="tooltip"
            style={{
              left: `${coords.x}px`,
              top: `${coords.y}px`,
              transform:
                coords.placement === "top"
                  ? "translate(-50%, -100%)"
                  : "translate(-50%, 0%)",
            }}
            className="pointer-events-none fixed z-[100] flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg-tooltip)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-[0_10px_28px_rgba(0,0,0,0.28)] transition-opacity duration-150"
          >
            <span>{content}</span>
            {shortcut && (
              <kbd className="rounded-full bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                {shortcut}
              </kbd>
            )}
          </div>,
          document.body
        )}
    </span>
  );
}
