"use client";

import React, { useState } from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Download,
  HardDrive,
  ImageOff,
  Info,
  Laptop,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  Trash2,
  Unlink,
} from "lucide-react";
import { SurfaceTexture, ThemeMode, useTheme } from "@/context/ThemeContext";
import type {
  MobileLibraryState,
  MobileTrack,
  PairingConfig,
} from "@/lib/mobile/types";
import { getDownloadedStorageBytes } from "@/lib/mobile/storage";
import type { MobileUpdateCheckResult } from "@/lib/mobile/updateChecker";

export const MOBILE_APP_VERSION = "1.0.8";

interface MobileSettingsViewProps {
  pairing: PairingConfig | null;
  connectionStatus: "connected" | "offline" | "unpaired";
  library: MobileLibraryState;
  updateResult: MobileUpdateCheckResult | null;
  checkingUpdate: boolean;
  onCheckForUpdate: () => Promise<void>;
  onBack: () => void;
  onOpenSync: () => void;
  onUnpair: () => Promise<void>;
  onDeleteTrackAudio: (track: MobileTrack) => Promise<void>;
  onClearAllAudio: () => Promise<void>;
  onClearCoverCache: () => Promise<void>;
}

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  subtitle: string;
  icon: typeof Moon;
}> = [
  { id: "light", label: "Light", subtitle: "Warm paper", icon: Sun },
  { id: "dark", label: "Dark", subtitle: "Obsidian", icon: Moon },
  { id: "system", label: "System", subtitle: "Match phone", icon: Monitor },
];

const TEXTURE_OPTIONS: Array<{
  id: SurfaceTexture;
  label: string;
  subtitle: string;
  swatchClass: string;
}> = [
  {
    id: "plain",
    label: "Plain",
    subtitle: "Clean matte",
    swatchClass: "texture-swatch-plain",
  },
  {
    id: "marble",
    label: "Marble",
    subtitle: "Veined stone",
    swatchClass: "texture-swatch-marble",
  },
  {
    id: "paper",
    label: "Paper",
    subtitle: "Tactile paper",
    swatchClass: "texture-swatch-paper",
  },
  {
    id: "grain",
    label: "Fine Grain",
    subtitle: "Subtle grain",
    swatchClass: "texture-swatch-grain",
  },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export function MobileSettingsView({
  pairing,
  connectionStatus,
  library,
  updateResult,
  checkingUpdate,
  onCheckForUpdate,
  onBack,
  onOpenSync,
  onUnpair,
  onDeleteTrackAudio,
  onClearAllAudio,
  onClearCoverCache,
}: MobileSettingsViewProps) {
  const { mode, surfaceTexture, setThemeMode, setSurfaceTexture } = useTheme();
  const [manageTracksOpen, setManageTracksOpen] = useState(false);
  const [clearingCovers, setClearingCovers] = useState(false);

  const downloadedTracks = library.tracks.filter((t) => t.is_downloaded);
  const cachedCoversCount = library.tracks.filter((t) =>
    Boolean(t.local_cover_path)
  ).length;
  const usedBytes = getDownloadedStorageBytes(library.tracks);

  const statusPill =
    connectionStatus === "connected"
      ? {
          label: "Connected",
          dotClass: "bg-emerald-500",
          textClass: "text-emerald-500",
        }
      : connectionStatus === "offline"
        ? {
            label: "Offline",
            dotClass: "bg-amber-500",
            textClass: "text-amber-500",
          }
        : {
            label: "Not Paired",
            dotClass: "bg-[var(--text-subdued)]",
            textClass: "text-[var(--text-secondary)]",
          };

  return (
    <div
      data-mobile-settings="true"
      className="sf-mobile-push-enter flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Clean Mobile Settings Header */}
      <header className="flex shrink-0 items-center gap-3 px-4 pb-2 pt-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back from Settings"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] active:scale-95"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <h1 className="text-xl font-extrabold tracking-[-0.02em] text-[var(--text-primary)]">
          Settings
        </h1>
      </header>

      <div className="no-scrollbar min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-4 pb-8 pt-2">
        {/* 1. Appearance — Light / Dark / System + Surface Texture */}
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
            Appearance
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Theme &amp; subtle offline surface texture
          </p>

          <div className="mt-3 grid grid-cols-3 gap-2">
            {THEME_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const selected = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-mobile-theme={opt.id}
                  aria-pressed={selected}
                  onClick={() => setThemeMode(opt.id)}
                  className={`flex min-h-[72px] flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center transition-colors active:scale-95 ${
                    selected
                      ? "border-[var(--pill-primary-bg)] bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span className="text-xs font-bold">{opt.label}</span>
                  <span
                    className={`text-[10px] ${
                      selected ? "opacity-80" : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {opt.subtitle}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-4 border-t border-[var(--border-subtle)] pt-3.5">
            <p className="text-xs font-bold text-[var(--text-primary)]">
              Surface Texture
            </p>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              {TEXTURE_OPTIONS.map((tex) => {
                const selected = surfaceTexture === tex.id;
                return (
                  <button
                    key={tex.id}
                    type="button"
                    data-mobile-texture={tex.id}
                    aria-pressed={selected}
                    onClick={() => setSurfaceTexture(tex.id)}
                    className={`flex items-center gap-2.5 rounded-xl border p-2 text-left transition-colors active:scale-[0.98] ${
                      selected
                        ? "border-[var(--pill-primary-bg)] bg-[var(--bg-elevated)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                    }`}
                  >
                    <div
                      className={`texture-swatch ${tex.swatchClass} h-9 w-9 shrink-0 rounded-lg border border-[var(--border-subtle)]`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-[var(--text-primary)]">
                        {tex.label}
                      </p>
                      <p className="truncate text-[10px] text-[var(--text-secondary)]">
                        {tex.subtitle}
                      </p>
                    </div>
                    {selected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--text-primary)]" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* 2. PC Connection */}
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-primary)]">
                <Laptop className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                  PC Connection
                </h2>
                <p className="truncate text-xs text-[var(--text-secondary)]">
                  {pairing
                    ? pairing.serverName || library.server_name || "Paired Desktop"
                    : "Not connected to StudioFlow Desktop"}
                </p>
              </div>
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-bold ${statusPill.textClass}`}
            >
              <span className={`h-2 w-2 rounded-full ${statusPill.dotClass}`} />
              {statusPill.label}
            </span>
          </div>

          {pairing && (
            <p className="mt-2.5 truncate rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-[11px] font-medium text-[var(--text-secondary)]">
              {pairing.host}
            </p>
          )}

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenSync}
              className="min-h-[42px] flex-1 rounded-full bg-[var(--pill-primary-bg)] px-4 text-xs font-bold text-[var(--pill-primary-fg)] active:scale-[0.99]"
            >
              {pairing ? "Open Sync Hub" : "Pair with Laptop"}
            </button>
            {pairing && (
              <button
                type="button"
                onClick={() => void onUnpair()}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 text-xs font-bold text-[var(--text-primary)] active:scale-[0.99]"
              >
                <Unlink className="h-3.5 w-3.5" />
                <span>Unpair</span>
              </button>
            )}
          </div>
        </section>

        {/* 3. Phone Storage */}
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-primary)]">
                <HardDrive className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                  Phone Storage
                </h2>
                <p className="text-xs font-medium tabular-nums text-[var(--text-secondary)]">
                  {formatBytes(usedBytes)} · {downloadedTracks.length}{" "}
                  {downloadedTracks.length === 1 ? "song" : "songs"} stored offline
                </p>
              </div>
            </div>
          </div>

          <div className="mt-3 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => setManageTracksOpen((v) => !v)}
              className="min-h-[42px] w-full rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 text-xs font-bold text-[var(--text-primary)]"
            >
              {manageTracksOpen ? "Hide Offline Tracks" : "Manage Offline Tracks"}
            </button>

            <button
              type="button"
              disabled={clearingCovers || cachedCoversCount === 0}
              onClick={() => {
                setClearingCovers(true);
                void onClearCoverCache().finally(() => setClearingCovers(false));
              }}
              className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 text-xs font-semibold text-[var(--text-secondary)] disabled:opacity-45"
            >
              <ImageOff className="h-3.5 w-3.5" />
              <span>Clear Cover Cache</span>
            </button>
          </div>

          {manageTracksOpen && (
            <div className="mt-3 space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
              <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                Deleting offline audio here frees space on this phone only. Your PC library is never touched.
              </p>

              {downloadedTracks.length === 0 ? (
                <p className="rounded-xl bg-[var(--bg-elevated)] px-3 py-3 text-center text-xs text-[var(--text-secondary)]">
                  No offline songs downloaded yet.
                </p>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void onClearAllAudio()}
                    className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 text-xs font-bold text-red-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Remove All Offline Audio on Phone</span>
                  </button>

                  <div className="no-scrollbar max-h-60 space-y-1.5 overflow-y-auto">
                    {downloadedTracks.map((t) => (
                      <div
                        key={t.id}
                        className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-elevated)] px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-bold text-[var(--text-primary)]">
                            {t.title}
                          </p>
                          <p className="truncate text-[11px] tabular-nums text-[var(--text-secondary)]">
                            {t.artist} ·{" "}
                            {formatBytes(
                              t.downloaded_size_bytes || t.audio_size_bytes
                            )}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void onDeleteTrackAudio(t)}
                          aria-label={`Remove offline audio for ${t.title}`}
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-card)] text-[var(--text-secondary)] active:text-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </section>

        {/* 4. Updates & App Info (Direct GitHub Releases APK Check) */}
        <section
          data-mobile-updates-card="true"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-primary)]">
                <Info className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                  Updates
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  StudioFlow Mobile v{MOBILE_APP_VERSION}
                </p>
              </div>
            </div>
          </div>

          {updateResult && (
            <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2.5 text-xs">
              {updateResult.status === "available" ? (
                <div className="space-y-1.5">
                  <p className="font-extrabold text-[var(--accent-text)]">
                    Update available: v{updateResult.latestVersion}
                  </p>
                  {updateResult.changelogSummary && (
                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {updateResult.changelogSummary}
                    </p>
                  )}
                </div>
              ) : updateResult.status === "up-to-date" ? (
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent-text)]">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>You&apos;re up to date (v{MOBILE_APP_VERSION})</span>
                </span>
              ) : (
                <span className="text-[var(--text-secondary)]">
                  {updateResult.errorMessage || "Unable to check for updates right now."}
                </span>
              )}
            </div>
          )}

          <div className="mt-3 flex flex-col gap-2">
            {updateResult?.status === "available" && updateResult.apkDownloadUrl && (
              <a
                href={updateResult.apkDownloadUrl}
                target="_blank"
                rel="noreferrer"
                data-mobile-download-apk="true"
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-[var(--accent-color)] px-4 text-xs font-extrabold text-[var(--accent-foreground)] shadow-sm active:scale-[0.99]"
              >
                <Download className="h-4 w-4" />
                <span>Download Update (APK)</span>
              </a>
            )}

            <button
              type="button"
              disabled={checkingUpdate}
              data-mobile-check-updates="true"
              onClick={() => void onCheckForUpdate()}
              className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 text-xs font-bold text-[var(--text-primary)] active:scale-[0.99] disabled:opacity-50"
            >
              {checkingUpdate ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>
                {checkingUpdate ? "Checking GitHub Releases..." : "Check for Updates"}
              </span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
