"use client";

import React, { useRef } from "react";
import {
  Disc3,
  Download,
  Library,
  Link2,
  ListMusic,
  Menu,
  Monitor,
  Moon,
  Search,
  Settings,
  Smartphone,
  Sun,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  isSupportedAudioFile,
  SUPPORTED_AUDIO_EXTENSIONS,
} from "@/lib/format";
import { useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import { Tooltip } from "@/components/Tooltip";

export type WorkspaceSection = "library" | "artists" | "playlists";

interface TopBarProps {
  activeSection: WorkspaceSection | null;
  isSettingsActive: boolean;
  isDownloadsActive: boolean;
  activeJobsCount: number;
  searchQuery: string;
  uploading: boolean;
  onSearchChange: (q: string) => void;
  onSelectWorkspace: (section: WorkspaceSection) => void;
  onGoSettings: () => void;
  onOpenImportModal: () => void;
  onOpenConnectPhone: () => void;
  onToggleDownloads: () => void;
  onOpenMobileLibrary: () => void;
  onUploadFiles: (files: File[]) => Promise<void>;
}

const WORKSPACE_TABS: Array<{
  id: WorkspaceSection;
  label: string;
  icon: typeof Library;
}> = [
  { id: "library", label: "Library", icon: Library },
  { id: "artists", label: "Artists", icon: Users },
  { id: "playlists", label: "Playlists", icon: ListMusic },
];

export function TopBar({
  activeSection,
  isSettingsActive,
  isDownloadsActive,
  activeJobsCount,
  searchQuery,
  uploading,
  onSearchChange,
  onSelectWorkspace,
  onGoSettings,
  onOpenImportModal,
  onOpenConnectPhone,
  onToggleDownloads,
  onOpenMobileLibrary,
  onUploadFiles,
}: TopBarProps) {
  const { mode, resolvedTheme, cycleThemeMode } = useTheme();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const all = Array.from(fileList);
    const valid = all.filter(isSupportedAudioFile);
    const invalidCount = all.length - valid.length;
    if (invalidCount > 0) {
      showToast(
        `Skipped ${invalidCount} unsupported file(s). Supported: ${SUPPORTED_AUDIO_EXTENSIONS.join(", ")}.`,
        "error"
      );
    }
    if (valid.length > 0) {
      await onUploadFiles(valid);
    }
  };

  const themeTooltip =
    mode === "system"
      ? `Theme: System (${resolvedTheme === "dark" ? "Dark" : "Light"}) — click to switch`
      : mode === "dark"
        ? "Theme: Dark (Obsidian) — click to switch"
        : "Theme: Light (Warm Paper) — click to switch";

  const ThemeIcon = mode === "system" ? Monitor : mode === "dark" ? Moon : Sun;

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-2 bg-[var(--bg-base)] px-2.5 sm:gap-3 sm:px-3">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={SUPPORTED_AUDIO_EXTENSIONS.join(",")}
        className="hidden"
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.target.value = "";
        }}
      />

      {/* Left: Mobile Library Trigger + StudioFlow Mark + Segmented Workspace Switcher */}
      <div className="flex shrink-0 items-center gap-2 sm:gap-3">
        <Tooltip
          content="Open Library Drawer"
          side="bottom"
          className="inline-flex md:hidden"
        >
          <button
            type="button"
            onClick={onOpenMobileLibrary}
            aria-label="Open Library Drawer"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Menu className="h-4 w-4" />
          </button>
        </Tooltip>

        <button
          type="button"
          onClick={() => onSelectWorkspace("library")}
          className="flex items-center gap-2.5 rounded-full py-1 pr-1 transition-opacity hover:opacity-90"
        >
          <div className="brand-emblem flex h-9 w-9 items-center justify-center rounded-full border border-white/20 shadow-sm">
            <Disc3 className="h-5 w-5 stroke-[2.2]" />
          </div>
          <span className="hidden text-base font-bold tracking-[-0.02em] text-[var(--text-primary)] sm:inline">
            StudioFlow
          </span>
        </button>

        {/* StudioFlow Segmented Workspace Pill */}
        <nav
          aria-label="Workspace switcher"
          className="hidden items-center gap-0.5 rounded-full border border-[var(--border-panel)] bg-[var(--bg-panel)] p-1 lg:flex"
        >
          {WORKSPACE_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeSection === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectWorkspace(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition-all ${
                  active
                    ? "adaptive-accent border border-[var(--accent-border)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Center: Clean Studio Search Input */}
      <div className="flex min-w-0 flex-1 items-center justify-center">
        <div className="group flex h-10 min-w-0 w-full max-w-[420px] items-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-panel)] px-3.5 transition-all hover:border-[var(--border-strong)] focus-within:border-[var(--accent-text)] focus-within:ring-2 focus-within:ring-[var(--accent-ring)]">
          <Search className="mr-2.5 h-4 w-4 shrink-0 text-[var(--text-secondary)] transition-colors group-focus-within:text-[var(--accent-text)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search tracks, artists, albums..."
            aria-label="Search tracks, artists, albums"
            className="w-full min-w-0 bg-transparent text-sm text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none"
          />
          {searchQuery && (
            <Tooltip content="Clear search" side="bottom">
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="Clear search"
                className="ml-1.5 rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Right: Studio Actions + Connect Phone + Theme Switcher + Downloads + Settings */}
      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
        <Tooltip content="Connect Phone — Offline Android Sync" side="bottom">
          <button
            type="button"
            onClick={onOpenConnectPhone}
            data-connect-phone-trigger="true"
            aria-label="Connect Phone"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border-panel)] bg-[var(--bg-panel)] px-2.5 text-xs font-semibold text-[var(--text-primary)] transition-all hover:bg-[var(--bg-hover)] sm:h-10 sm:px-3"
          >
            <Smartphone className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
            <span className="hidden xl:inline">Connect Phone</span>
          </button>
        </Tooltip>

        <Tooltip content="Import from YouTube or Spotify URL" side="bottom">
          <button
            type="button"
            onClick={onOpenImportModal}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border-panel)] bg-[var(--bg-panel)] px-2.5 text-xs font-semibold text-[var(--text-primary)] transition-all hover:bg-[var(--bg-hover)] sm:h-10 sm:px-3.5"
          >
            <Link2 className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
            <span className="hidden md:inline">Import URL</span>
          </button>
        </Tooltip>

        <Tooltip content="Upload local audio files" side="bottom">
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--pill-primary-bg)] px-2.5 text-xs font-bold text-[var(--pill-primary-fg)] transition-all hover:scale-[1.02] hover:opacity-90 disabled:opacity-50 sm:h-10 sm:px-4"
          >
            <Upload className="h-3.5 w-3.5 shrink-0 stroke-[2.5]" />
            <span className="hidden md:inline">
              {uploading ? "Uploading..." : "Upload"}
            </span>
          </button>
        </Tooltip>

        {/* Theme Mode Switcher (Dark / Light / System) */}
        <Tooltip content={themeTooltip} side="bottom">
          <button
            type="button"
            onClick={cycleThemeMode}
            aria-label={themeTooltip}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:h-10 sm:w-10"
          >
            <ThemeIcon className="h-4 w-4" />
          </button>
        </Tooltip>

        <Tooltip content="Downloads & Jobs" side="bottom">
          <button
            type="button"
            onClick={onToggleDownloads}
            aria-label="Downloads and Jobs"
            className={`relative flex h-9 w-9 items-center justify-center rounded-full border transition-colors sm:h-10 sm:w-10 ${
              isDownloadsActive
                ? "border-[var(--accent-ring)] bg-[var(--bg-hover)] text-[var(--accent-text)]"
                : "border-[var(--border-panel)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Download className="h-4 w-4" />
            {activeJobsCount > 0 && (
              <span className="adaptive-accent absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full border border-[var(--accent-border)] px-1 text-[10px] font-bold tabular-nums">
                {activeJobsCount}
              </span>
            )}
          </button>
        </Tooltip>

        <Tooltip content="Settings" side="bottom">
          <button
            type="button"
            onClick={onGoSettings}
            aria-label="Settings"
            className={`flex h-9 w-9 items-center justify-center rounded-full border transition-colors sm:h-10 sm:w-10 ${
              isSettingsActive
                ? "border-[var(--accent-ring)] bg-[var(--bg-hover)] text-[var(--accent-text)]"
                : "border-[var(--border-panel)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Settings className="h-4 w-4" />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}
