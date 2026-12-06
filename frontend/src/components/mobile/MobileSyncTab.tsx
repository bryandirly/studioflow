"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import {
  Camera,
  CheckCircle2,
  CloudDownload,
  HardDrive,
  Laptop,
  Link2,
  Loader2,
  RefreshCw,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import type {
  DeltaSyncPreview,
  MobileLibraryState,
  MobileTrack,
  PairingConfig,
  SyncProgressState,
} from "@/lib/mobile/types";
import { getDownloadedStorageBytes } from "@/lib/mobile/storage";
import { parsePairingInput } from "@/lib/mobile/syncClient";

interface MobileSyncTabProps {
  pairing: PairingConfig | null;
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
  onDeleteTrackAudio: (track: MobileTrack) => Promise<void>;
  onClearAllAudio: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export function MobileSyncTab({
  pairing,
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
  onDeleteTrackAudio,
  onClearAllAudio,
}: MobileSyncTabProps) {
  const [manualLink, setManualLink] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [manageStorageOpen, setManageStorageOpen] = useState(false);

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
          "Could not recognize pairing link. Paste the URL copied from StudioFlow Desktop."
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

  // Built-in QR scanner using native getUserMedia + jsQR (zero flaky Gradle plugins!)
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

  const downloadedTracks = library.tracks.filter((t) => t.is_downloaded);
  const usedBytes = getDownloadedStorageBytes(library.tracks);
  const progressPct =
    syncProgress.totalCount > 0
      ? Math.min(
          100,
          Math.round((syncProgress.completedCount / syncProgress.totalCount) * 100)
        )
      : 0;

  return (
    <div className="space-y-4 px-4 pb-6 pt-3">
      {/* Pairing Status Card */}
      <section className="rounded-2xl border border-white/10 bg-[#14151A] p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
              <Laptop className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-white">
                {pairing
                  ? pairing.serverName || library.server_name || "Paired Desktop"
                  : "Not Paired Yet"}
              </p>
              <p className="truncate text-xs text-zinc-400">
                {pairing
                  ? pairing.host
                  : "Scan the QR code in StudioFlow Desktop → Connect Phone"}
              </p>
            </div>
          </div>

          {pairing && (
            <button
              type="button"
              onClick={() => void onUnpair()}
              aria-label="Unpair laptop"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/5 text-zinc-400 active:bg-white/10"
            >
              <Unlink className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Pair / Re-pair Controls */}
        <div className="mt-4 space-y-2.5">
          <button
            type="button"
            disabled={pairingBusy}
            onClick={() => setScannerOpen(true)}
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full bg-white px-4 text-sm font-bold text-black active:scale-[0.99] disabled:opacity-50"
          >
            <Camera className="h-4 w-4" />
            <span>{pairing ? "Scan New QR Code" : "Scan QR Code from Laptop"}</span>
          </button>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleParsedPairing(manualLink);
            }}
            className="flex items-center gap-2"
          >
            <div className="flex min-h-[44px] flex-1 items-center gap-2 rounded-xl border border-white/10 bg-black/40 px-3">
              <Link2 className="h-4 w-4 shrink-0 text-zinc-400" />
              <input
                type="text"
                value={manualLink}
                onChange={(e) => setManualLink(e.target.value)}
                placeholder="Or paste pairing link..."
                aria-label="Paste pairing link"
                className="w-full min-w-0 bg-transparent text-xs text-white placeholder-zinc-500 outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={!manualLink.trim() || pairingBusy}
              className="min-h-[44px] shrink-0 rounded-xl bg-white/12 px-4 text-xs font-bold text-white disabled:opacity-40"
            >
              {pairingBusy ? "..." : "Pair"}
            </button>
          </form>
        </div>

        {(localError || syncError) && (
          <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {localError || syncError}
          </div>
        )}
      </section>

      {/* 1-Button Delta Sync Card */}
      {pairing && (
        <section className="rounded-2xl border border-white/10 bg-[#14151A] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">Offline Library Sync</h3>
              <p className="text-xs text-zinc-400">
                Original lossless / HQ audio — zero compression
              </p>
            </div>
            <button
              type="button"
              disabled={checkingDelta || syncProgress.running}
              onClick={() => void onCheckDelta()}
              aria-label="Refresh changes from laptop"
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/8 text-zinc-200 disabled:opacity-40"
            >
              <RefreshCw
                className={`h-4 w-4 ${checkingDelta ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          <div className="mt-3 rounded-xl border border-white/8 bg-black/35 px-3.5 py-3 text-xs text-zinc-300">
            {checkingDelta ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                Checking laptop for new songs, lyrics & chords...
              </span>
            ) : deltaPreview ? (
              deltaPreview.tracksNeedingAudio.length > 0 ||
              deltaPreview.updatedMetadataCount > 0 ||
              deltaPreview.deletedTracksCount > 0 ? (
                <span>
                  <strong className="text-white">
                    {deltaPreview.tracksNeedingAudio.length} new{" "}
                    {deltaPreview.tracksNeedingAudio.length === 1 ? "song" : "songs"}
                  </strong>{" "}
                  ({formatBytes(deltaPreview.downloadBytes)})
                  {deltaPreview.updatedMetadataCount > 0
                    ? `, ${deltaPreview.updatedMetadataCount} updated`
                    : ""}
                  {deltaPreview.deletedTracksCount > 0
                    ? `, ${deltaPreview.deletedTracksCount} removed`
                    : ""}{" "}
                  — tap Sync Now to save offline.
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  All {library.tracks.length} songs are up to date offline!
                </span>
              )
            ) : (
              <span>Tap Check / Sync to fetch updates from your laptop.</span>
            )}
          </div>

          {syncProgress.running ? (
            <div className="mt-3 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="truncate font-semibold text-white">
                  {syncProgress.message}
                </span>
                <span className="shrink-0 tabular-nums text-zinc-400">
                  {progressPct}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/12">
                <div
                  className="h-full rounded-full bg-sky-400 transition-all duration-200"
                  style={{ width: `${Math.max(4, progressPct)}%` }}
                />
              </div>
              <button
                type="button"
                onClick={onCancelSync}
                className="min-h-[44px] w-full rounded-full border border-white/15 bg-white/5 text-xs font-bold text-zinc-200"
              >
                Cancel Sync
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={checkingDelta}
              onClick={() => void onStartSync()}
              className="mt-3 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-sky-500 px-4 text-sm font-bold text-white shadow-lg active:scale-[0.99] disabled:opacity-50"
            >
              <CloudDownload className="h-4.5 w-4.5" />
              <span>Sync Now</span>
            </button>
          )}
        </section>
      )}

      {/* Manage Phone Storage Card */}
      <section className="rounded-2xl border border-white/10 bg-[#14151A] p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-bold text-white">Manage Phone Storage</p>
              <p className="text-xs text-zinc-400">
                {downloadedTracks.length} offline{" "}
                {downloadedTracks.length === 1 ? "song" : "songs"} ·{" "}
                {formatBytes(usedBytes)} on phone
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setManageStorageOpen((v) => !v)}
            className="min-h-[38px] rounded-full border border-white/12 bg-white/5 px-3.5 text-xs font-semibold text-white"
          >
            {manageStorageOpen ? "Hide" : "Manage"}
          </button>
        </div>

        {manageStorageOpen && (
          <div className="mt-3 space-y-2.5 border-t border-white/8 pt-3">
            <p className="text-[11px] leading-relaxed text-zinc-400">
              Removing files here frees space on your phone only — your laptop library is never modified.
            </p>
            {downloadedTracks.length > 0 && (
              <button
                type="button"
                onClick={() => void onClearAllAudio()}
                className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 text-xs font-bold text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Remove All Downloaded Audio on Phone</span>
              </button>
            )}
            <div className="max-h-64 space-y-1.5 overflow-y-auto">
              {downloadedTracks.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-black/35 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-white">
                      {t.title}
                    </p>
                    <p className="truncate text-[11px] text-zinc-400">
                      {t.artist} · {formatBytes(t.downloaded_size_bytes || t.audio_size_bytes)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onDeleteTrackAudio(t)}
                    aria-label={`Remove offline audio for ${t.title}`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/8 text-zinc-300 active:bg-red-500/20 active:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Camera QR Scanner Modal Overlay */}
      {scannerOpen && (
        <div className="fixed inset-0 z-[100] flex flex-col bg-black text-white">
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
