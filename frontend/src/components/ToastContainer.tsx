"use client";

import React from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useToast } from "@/context/ToastContext";

export function ToastContainer() {
  const { toasts, dismissToast } = useToast();

  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed right-4 top-20 z-[80] flex flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-2xl border px-4 py-2.5 text-xs font-semibold shadow-[0_12px_32px_rgba(0,0,0,0.26)] backdrop-blur-md ${
            toast.type === "error"
              ? "border-red-500/35 bg-red-600/95 text-white dark:bg-red-950/95 dark:text-red-100"
              : "border-[var(--border-subtle)] bg-[var(--bg-tooltip)]/95 text-[var(--text-primary)]"
          }`}
        >
          {toast.type === "error" ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-white dark:text-red-400" />
          ) : toast.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
          )}
          <span className="flex-1">{toast.text}</span>
          <button
            type="button"
            onClick={() => dismissToast(toast.id)}
            aria-label="Dismiss notification"
            className="rounded-full p-0.5 text-current opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
