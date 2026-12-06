"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import {
  Camera,
  CheckCircle2,
  ChevronRight,
  CloudDownload,
  HardDrive,
  Laptop,
  Link2,
  Loader2,
  RefreshCw,
  Unlink,
  X,
} from "lucide-react";
import type {
  DeltaSyncPreview,
  MobileLibraryState,
  PairingConfig,
  SyncProgressState,
} from "@/lib/mobile/types";
import { getDownloadedStorageBytes } from "@/lib/mobile/storage";
import { parsePairingInput } from "@/lib/mobile/syncClient";

interface MobileSyncTabProps {
  pairing: PairingConfig | null;
  connectionStatus: "connected" | "offline" | "unpaired";
  library: MobileLibraryState;
  deltaPreview: DeltaSyncPreview | null;
  checkingDelta: boolean;
  syncProgress: SyncProgressState;
  syncError: string | null;
  onPair: (cfg: PairingConfig) => Promise<void>;
  onUnpair: () => Promise<void>;
  onCheckDelta: () => Promise<void>;
  onStartSync: () => Promise<void>;
  onCancelSync: () => void;
  onOpenSettings: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export function MobileSyncTab({
  pairing,
  connectionStatus,
  library,
  deltaPreview,
  checkingDelta,
  syncProgress,
  syncError,
  onPair,
  onUnpair,
  onCheckDelta,
  onStartSync,
  onCancelSync,
  onOpenSettings,
}: MobileSyncTabProps) {
  const [manualLink, setManualLink] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanRafRef = useRef<number>(0);

  const stopCamera = useCallback(() => {
    if (scanRafRef.current) {
      window.cancelAnimationFrame(scanRafRef.current);
      scanRafRef.current = 0;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setScannerOpen(false);
  }, []);

  const handleParsedPairing = useCallback(
    async (raw: string) => {
      const parsed = parsePairingInput(raw);
      if (!parsed) {
        setLocalError(
          "Could not recognize pairing link. Copy the link from StudioFlow Desktop → Connect Phone."
        );
        return;
      }
      setLocalError(null);
      setPairingBusy(true);
      try {
        await onPair(parsed);
        setManualLink("");
      } catch (err) {
        setLocalError(
          err instanceof Error ? err.message : "Failed to pair with laptop."
        );
      } finally {
        setPairingBusy(false);
      }
    },
    [onPair]
  );

  // Built-in QR scanner using native getUserMedia + jsQR
  useEffect(() => {
    if (!scannerOpen) return;
    let active = true;

    const startCamera = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        const scanFrame = () => {
          if (!active) return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video && canvas && video.readyState >= 2 && video.videoWidth > 0) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const code = jsQR(imgData.data, imgData.width, imgData.height);
              if (code?.data) {
                stopCamera();
                void handleParsedPairing(code.data);
                return;
              }
            }
          }
          scanRafRef.current = window.requestAnimationFrame(scanFrame);
        };
        scanRafRef.current = window.requestAnimationFrame(scanFrame);
      } catch {
        setLocalError(
          "Camera permission unavailable. Paste the Pairing Link from your laptop below."
        );
        stopCamera();
      }
    };

    void startCamera();
    return () => {
      active = false;
      stopCamera();
    };
  }, [scannerOpen, stopCamera, handleParsedPairing]);

  const downloadedCount = library.tracks.filter((t) => t.is_downloaded).length;
  const usedBytes = getDownloadedStorageBytes(library.tracks);
  const progressPct =
    syncProgress.totalCount > 0
      ? Math.min(
          100,
          Math.round((syncProgress.completedCount / syncProgress.totalCount) * 100)
        )
      : 0;

  const statusMeta =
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
    <div data-mobile-sync-tab="true" className="space-y-4 px-4 pb-8 pt-2">
      {/* 1. Paired Laptop Status & QR / Paste Pairing Card */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-primary)]">
              <Laptop className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-extrabold text-[var(--text-primary)]">
                  {pairing
                    ? pairing.serverName || library.server_name || "Paired PC"
                    : "Pair with StudioFlow PC"}
                </p>
              </div>
              <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                {pairing
                  ? pairing.host
                  : "Open Connect Phone on StudioFlow Desktop"}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-bold ${statusMeta.textClass}`}
            >
              <span className={`h-2 w-2 rounded-full ${statusMeta.dotClass}`} />
              {statusMeta.label}
            </span>
            {pairing && (
              <button
                type="button"
                onClick={() => void onUnpair()}
                aria-label="Unpair laptop"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] active:scale-95"
              >
                <Unlink className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          <button
            type="button"
            disabled={pairingBusy}
            onClick={() => setScannerOpen(true)}
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full bg-[var(--pill-primary-bg)] px-4 text-sm font-bold text-[var(--pill-primary-fg)] active:scale-[0.99] disabled:opacity-50"
          >
            <Camera className="h-4 w-4" />
            <span>{pairing ? "Scan New QR Code" : "Scan QR Code"}</span>
          </button>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleParsedPairing(manualLink);
            }}
            className="flex items-center gap-2"
          >
            <div className="flex min-h-[44px] flex-1 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3">
              <Link2 className="h-4 w-4 shrink-0 text-[var(--text-subdued)]" />
              <input
                type="text"
                value={manualLink}
                onChange={(e) => setManualLink(e.target.value)}
                placeholder="Paste pairing link..."
                aria-label="Paste pairing link"
                className="w-full min-w-0 bg-transparent text-xs text-[var(--text-primary)] placeholder-[var(--text-subdued)] outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={!manualLink.trim() || pairingBusy}
              className="min-h-[44px] shrink-0 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 text-xs font-bold text-[var(--text-primary)] disabled:opacity-40"
            >
              {pairingBusy ? "..." : "Pair"}
            </button>
          </form>
        </div>

        {(localError || syncError) && (
          <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
            {localError || syncError}
          </div>
        )}
      </section>

      {/* 2. 1-Button Check & Sync from PC */}
      {pairing && (
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-[var(--text-primary)]">
                Offline Library Sync
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Exact original audio · Zero compression
              </p>
            </div>
            <button
              type="button"
              disabled={checkingDelta || syncProgress.running}
              onClick={() => void onCheckDelta()}
              aria-label="Check for updates from PC"
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] disabled:opacity-40"
            >
              <RefreshCw
                className={`h-4 w-4 ${checkingDelta ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-3 text-xs text-[var(--text-secondary)]">
            {checkingDelta ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-primary)]" />
                Checking PC for new songs, lyrics, chords &amp; playlists...
              </span>
            ) : deltaPreview ? (
              deltaPreview.tracksNeedingAudio.length > 0 ||
              deltaPreview.updatedMetadataCount > 0 ||
              deltaPreview.deletedTracksCount > 0 ? (
                <span>
                  <strong className="text-[var(--text-primary)]">
                    {deltaPreview.tracksNeedingAudio.length} new{" "}
                    {deltaPreview.tracksNeedingAudio.length === 1
                      ? "song"
                      : "songs"}
                  </strong>{" "}
                  ({formatBytes(deltaPreview.downloadBytes)})
                  {deltaPreview.updatedMetadataCount > 0
                    ? `, ${deltaPreview.updatedMetadataCount} updated`
                    : ""}
                  {deltaPreview.deletedTracksCount > 0
                    ? `, ${deltaPreview.deletedTracksCount} removed`
                    : ""}{" "}
                  ready to save offline.
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-500">
                  <CheckCircle2 className="h-4 w-4" />
                  All {library.tracks.length} songs are up to date offline.
                </span>
              )
            ) : (
              <span>
                Tap below to check changes and sync songs, chords &amp; lyrics to your phone.
              </span>
            )}
          </div>

          {syncProgress.running ? (
            <div className="mt-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-semibold text-[var(--text-primary)]">
                  {syncProgress.message}
                </span>
                <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">
                  {progressPct}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-200"
                  style={{ width: `${Math.max(4, progressPct)}%` }}
                />
              </div>
              <button
                type="button"
                onClick={onCancelSync}
                className="min-h-[44px] w-full rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-bold text-[var(--text-primary)]"
              >
                Cancel Sync
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={checkingDelta}
              onClick={() => void onStartSync()}
              className="mt-3 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-emerald-500 px-4 text-sm font-extrabold text-black shadow-md active:scale-[0.99] disabled:opacity-50"
            >
              <CloudDownload className="h-4.5 w-4.5" />
              <span>Check &amp; Sync from PC</span>
            </button>
          )}
        </section>
      )}

      {/* 3. Compact Phone Storage Shortcut -> Settings */}
      <button
        type="button"
        onClick={onOpenSettings}
        className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5 text-left active:scale-[0.99]"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-primary)]">
            <HardDrive className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold text-[var(--text-primary)]">
              Phone Storage
            </p>
            <p className="truncate text-xs tabular-nums text-[var(--text-secondary)]">
              {formatBytes(usedBytes)} · {downloadedCount}{" "}
              {downloadedCount === 1 ? "song" : "songs"} offline
            </p>
          </div>
        </div>
        <ChevronRight className="h-4.5 w-4.5 shrink-0 text-[var(--text-subdued)]" />
      </button>

      {/* Camera QR Scanner Modal Overlay */}
      {scannerOpen && (
        <div className="fixed inset-0 z-[110] flex flex-col bg-black text-white">
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ paddingTop: "max(12px, env(safe-area-inset-top))" }}
          >
            <p className="text-sm font-bold">Scan Desktop QR Code</p>
            <button
              type="button"
              onClick={stopCamera}
              aria-label="Close QR scanner"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="relative flex flex-1 items-center justify-center overflow-hidden">
            <video
              ref={videoRef}
              playsInline
              muted
              className="h-full w-full object-cover"
            />
            <canvas ref={canvasRef} className="hidden" />
            <div className="pointer-events-none h-60 w-60 rounded-3xl border-2 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" />
          </div>
          <p
            className="px-6 py-4 text-center text-xs text-zinc-300"
            style={{ paddingBottom: "max(20px, env(safe-area-inset-bottom))" }}
          >
            Point camera at the QR code inside StudioFlow Desktop → Connect Phone.
          </p>
        </div>
      )}
    </div>
  );
}
