"use client";

import React from "react";
import { Tooltip } from "@/components/Tooltip";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  dot?: boolean;
  tooltip?: string;
  ariaLabel?: string;
  hideLabelOnMobile?: boolean;
}

interface SegmentedControlProps<T extends string> {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  isLight: boolean;
  disabled?: boolean;
  size?: "sm" | "md";
  ariaLabel: string;
  className?: string;
}

/**
 * Unified native-desktop segmented pill control across StudioFlow views
 * (`Horizontal | Vertical`, `Normal | Detailed`, `Clean | Fast`).
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  isLight,
  disabled = false,
  size = "sm",
  ariaLabel,
  className = "",
}: SegmentedControlProps<T>) {
  const trackCls = isLight
    ? "border-slate-900/[0.08] bg-slate-900/[0.06]"
    : "border-white/[0.08] bg-white/[0.06]";

  const padCls =
    size === "md" ? "px-3.5 py-1.5 text-xs" : "px-2.5 py-1 text-xs";

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`inline-flex items-center rounded-full border p-0.5 ${trackCls} ${className}`}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        const btn = (
          <button
            key={opt.value}
            type="button"
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            aria-pressed={active}
            aria-label={opt.ariaLabel ?? opt.label}
            className={`inline-flex items-center gap-1 rounded-full font-medium transition-colors disabled:opacity-45 ${padCls} ${
              active
                ? isLight
                  ? "bg-white text-slate-900 shadow-xs"
                  : "bg-white/[0.16] text-white"
                : isLight
                  ? "text-slate-600 hover:text-slate-900"
                  : "text-white/60 hover:text-white"
            }`}
          >
            {opt.icon}
            <span className={opt.hideLabelOnMobile ? "hidden sm:inline" : ""}>
              {opt.label}
            </span>
            {opt.dot && (
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  active
                    ? isLight
                      ? "bg-emerald-600"
                      : "bg-emerald-400"
                    : isLight
                      ? "bg-emerald-600/75"
                      : "bg-emerald-400/80"
                }`}
              />
            )}
          </button>
        );

        return opt.tooltip ? (
          <Tooltip key={opt.value} content={opt.tooltip}>
            {btn}
          </Tooltip>
        ) : (
          btn
        );
      })}
    </div>
  );
}

interface ToolbarButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  isLight: boolean;
  active?: boolean;
  variant?: "default" | "primary" | "danger";
  size?: "sm" | "icon";
}

/**
 * Unified calm matte toolbar action button (zero marble textures on small controls).
 */
export function ToolbarButton({
  isLight,
  active = false,
  variant = "default",
  size = "sm",
  className = "",
  children,
  ...rest
}: ToolbarButtonProps) {
  let surface = "";
  if (variant === "primary") {
    surface = isLight
      ? "border-transparent bg-[#1A2751] text-white hover:bg-[#24366E]"
      : "border-transparent bg-[#28427B] text-white hover:bg-[#325194]";
  } else if (variant === "danger") {
    surface = isLight
      ? "border-slate-900/[0.08] bg-slate-900/[0.05] text-slate-600 hover:border-red-500/30 hover:bg-red-500/10 hover:text-red-600"
      : "border-white/[0.08] bg-white/[0.07] text-white/65 hover:border-red-500/35 hover:bg-red-500/15 hover:text-red-400";
  } else if (active) {
    surface = isLight
      ? "border-slate-900/[0.14] bg-white text-slate-900 shadow-xs"
      : "border-white/[0.16] bg-white/[0.16] text-white";
  } else {
    surface = isLight
      ? "border-slate-900/[0.08] bg-slate-900/[0.06] text-slate-700 hover:bg-slate-900/[0.10] hover:text-slate-950"
      : "border-white/[0.08] bg-white/[0.07] text-white/80 hover:bg-white/[0.12] hover:text-white";
  }

  const sizing =
    size === "icon"
      ? "h-8 w-8 justify-center rounded-full"
      : "gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium";

  return (
    <button
      type="button"
      className={`inline-flex shrink-0 items-center border transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${sizing} ${surface} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

interface MetaChipProps {
  isLight: boolean;
  subtleAccent?: boolean;
  children: React.ReactNode;
  className?: string;
}

/**
 * Low-contrast sentence-case Figtree metadata chip (`76 BPM`, `4/4`, `Key: D# Major`).
 */
export function MetaChip({
  isLight,
  subtleAccent = false,
  children,
  className = "",
}: MetaChipProps) {
  const cls = subtleAccent
    ? isLight
      ? "border-slate-900/[0.12] bg-slate-900/[0.08] text-slate-900"
      : "border-white/[0.14] bg-white/[0.12] text-white"
    : isLight
      ? "border-slate-900/[0.08] bg-slate-900/[0.05] text-slate-700"
      : "border-white/[0.08] bg-white/[0.06] text-white/80";

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium tabular-nums ${cls} ${className}`}
    >
      {children}
    </span>
  );
}
