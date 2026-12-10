"use client";

import React from "react";
import { X } from "lucide-react";
import { MobileCoverArt } from "@/components/mobile/MobileCoverArt";

export interface MobileActionSheetItem {
  id: string;
  label: string;
  sublabel?: string;
  icon: React.ReactNode;
  accent?: boolean;
  onSelect: () => void;
}

export interface MobileActionSheetData {
  title: string;
  subtitle?: string;
  coverUrl?: string | null;
  fallbackText?: string;
  roundedAvatar?: boolean;
  actions: MobileActionSheetItem[];
}

interface MobileActionSheetProps {
  sheet: MobileActionSheetData | null;
  onClose: () => void;
}

export function MobileActionSheet({ sheet, onClose }: MobileActionSheetProps) {
  if (!sheet) return null;

  return (
    <div
      data-mobile-action-sheet="true"
      className="fixed inset-0 z-[105] flex flex-col justify-end bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={sheet.title}
        onClick={(e) => e.stopPropagation()}
        style={{
          paddingBottom: "max(16px, env(safe-area-inset-bottom))",
        }}
        className="w-full rounded-t-3xl border-t border-[var(--border-strong)] bg-[var(--bg-card)] px-4 pt-3 shadow-2xl"
      >
        {/* Drag Handle */}
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)]" />

        {/* Target Summary Header */}
        <div className="mb-3 flex items-center gap-3 border-b border-[var(--border-subtle)] pb-3">
          <MobileCoverArt
            src={sheet.coverUrl}
            alt={sheet.title}
            fallbackText={sheet.fallbackText}
            className={`h-12 w-12 shrink-0 ${
              sheet.roundedAvatar ? "rounded-full" : "rounded-xl"
            }`}
            iconClassName="h-5 w-5"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-extrabold text-[var(--text-primary)]">
              {sheet.title}
            </p>
            {sheet.subtitle && (
              <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                {sheet.subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close actions"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Action Buttons */}
        <div className="space-y-1">
          {sheet.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              data-mobile-sheet-action={action.id}
              onClick={() => {
                onClose();
                action.onSelect();
              }}
              className="flex min-h-[50px] w-full items-center gap-3.5 rounded-2xl px-3 py-2 text-left transition-colors active:scale-[0.99] active:bg-[var(--bg-hover)] hover:bg-[var(--bg-hover)]"
            >
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  action.accent
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                }`}
              >
                {action.icon}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-[var(--text-primary)]">
                  {action.label}
                </p>
                {action.sublabel && (
                  <p className="truncate text-[11px] text-[var(--text-secondary)]">
                    {action.sublabel}
                  </p>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
