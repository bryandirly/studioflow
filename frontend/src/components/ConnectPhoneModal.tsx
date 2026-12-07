"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import {
  Check,
  Copy,
  Download,
  Globe,
  Loader2,
  Power,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wifi,
  X,
} from "lucide-react";
import { api, getApiBaseUrl } from "@/lib/api";
import type { DesktopSyncStatus, LocalSyncConfig } from "@/types/studioflow";
import { useToast } from "@/context/ToastContext";

interface ConnectPhoneModalProps {
  open: boolean;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(1)} MB`;
}

export function ConnectPhoneModal({ open, onClose }: ConnectPhoneModalProps) {
  const { showToast } = useToast();

  const [config, setConfig] = useState<LocalSyncConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  const [syncMode, setSyncMode] = useState<"lan" | "tunnel">("lan");
  const [syncStatus, setSyncStatus] = useState<DesktopSyncStatus>({
    active: false,
    mode: "lan",
    status: "stopped",
  });
  const [busyModeSwitch, setBusyModeSwitch] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);

  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<"connect" | "deeplink" | null>(null);

  const isElectronBridge =
    typeof window !== "undefined" && Boolean(window.studioflowDesktop?.startSync);

  const loadConfig = useCallback(async () => {
    setLoadingConfig(true);
    setConfigError(null);
    try {
      const data = await api.getLocalSyncConfig();
      setConfig(data);
    } catch (err) {
      setConfigError(
        err instanceof Error ? err.message : "Failed to load sync configuration."
      );
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  // Load config + subscribe to Electron sync status when modal opens
  useEffect(() => {
    if (!open) return;
    setConfirmRegen(false);
    void loadConfig();

    const bridge =
      typeof window !== "undefined" ? window.studioflowDesktop : undefined;
    if (!bridge?.getSyncStatus) {
      // Browser / dev fallback: point directly to active FastAPI URL
      const fallbackBase = getApiBaseUrl();
      setSyncStatus({
        active: true,
        mode: "lan",
        status: "active",
        lanUrl: fallbackBase,
        activeBaseUrl: fallbackBase,
      });
      return;
    }

    let cancelled = false;
    const unsub = bridge.onSyncStatus?.((next) => {
      if (!cancelled) {
        setSyncStatus(next);
        if (next.mode === "lan" || next.mode === "tunnel") {
          setSyncMode(next.mode);
        }
      }
    });

    void bridge.getSyncStatus().then(async (current) => {
      if (cancelled) return;
      setSyncStatus(current);
      if (current.active && current.activeBaseUrl) {
        setSyncMode(current.mode);
      } else if (bridge.startSync) {
        setBusyModeSwitch(true);
        try {
          const started = await bridge.startSync({ mode: "lan" });
          if (!cancelled) {
            setSyncStatus(started);
            setSyncMode(started.mode);
          }
        } finally {
          if (!cancelled) setBusyModeSwitch(false);
        }
      }
    });

    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [open, loadConfig]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const activeHostUrl = useMemo(() => {
    if (syncStatus.active && syncStatus.activeBaseUrl) {
      return syncStatus.activeBaseUrl.replace(/\/+$/, "");
    }
    if (!isElectronBridge) {
      return getApiBaseUrl().replace(/\/+$/, "");
    }
    return null;
  }, [syncStatus.active, syncStatus.activeBaseUrl, isElectronBridge]);

  const connectUrl = useMemo(() => {
    if (!activeHostUrl || !config?.sync_token) return null;
    return `${activeHostUrl}/connect?host=${encodeURIComponent(activeHostUrl)}&token=${encodeURIComponent(config.sync_token)}`;
  }, [activeHostUrl, config?.sync_token]);

  const deepLinkUrl = useMemo(() => {
    if (!activeHostUrl || !config?.sync_token) return null;
    return `studioflow://pair?host=${encodeURIComponent(activeHostUrl)}&token=${encodeURIComponent(config.sync_token)}`;
  }, [activeHostUrl, config?.sync_token]);

  // Generate crisp offline QR code locally
  useEffect(() => {
    if (!open || !connectUrl) {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(connectUrl, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 248,
      color: {
        dark: "#0B0B0D",
        light: "#FFFFFF",
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, connectUrl]);

  if (!open) return null;

  const handleSelectMode = async (nextMode: "lan" | "tunnel") => {
    setSyncMode(nextMode);
    const bridge = window.studioflowDesktop;
    if (!bridge?.startSync) {
      if (nextMode === "tunnel") {
        showToast(
          "Remote Cloudflare Tunnel runs inside the StudioFlow Desktop app. In browser dev mode, Same Wi-Fi is active.",
          "info"
        );
      }
      return;
    }
    setBusyModeSwitch(true);
    try {
      const res = await bridge.startSync({ mode: nextMode });
      setSyncStatus(res);
      if (res.status === "error" && res.error) {
        showToast(res.error, "error");
      }
    } finally {
      setBusyModeSwitch(false);
    }
  };

  const handleSelectLanIp = async (nextIp: string) => {
    const bridge = window.studioflowDesktop;
    if (!bridge?.startSync) return;
    setBusyModeSwitch(true);
    try {
      const res = await bridge.startSync({
        mode: "lan",
        preferredLanIp: nextIp,
      });
      setSyncStatus(res);
    } finally {
      setBusyModeSwitch(false);
    }
  };

  const handleToggleSyncServer = async () => {
    const bridge = window.studioflowDesktop;
    if (!bridge?.stopSync || !bridge?.startSync) return;
    setBusyModeSwitch(true);
    try {
      if (syncStatus.active) {
        const stopped = await bridge.stopSync();
        setSyncStatus(stopped);
        showToast("Mobile sync server stopped.", "info");
      } else {
        const started = await bridge.startSync({ mode: syncMode });
        setSyncStatus(started);
      }
    } finally {
      setBusyModeSwitch(false);
    }
  };

  const handleCopy = async (value: string | null, which: "connect" | "deeplink") => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(which);
      showToast(
        which === "connect"
          ? "Pairing URL copied to clipboard."
          : "App pairing code copied to clipboard.",
        "success"
      );
      window.setTimeout(() => setCopiedField(null), 2200);
    } catch {
      showToast("Could not access clipboard.", "error");
    }
  };

  const handleRegenerateToken = async () => {
    if (!confirmRegen) {
      setConfirmRegen(true);
      return;
    }
    setRegenerating(true);
    try {
      const fresh = await api.regenerateSyncToken();
      setConfig(fresh);
      setConfirmRegen(false);
      showToast("Pairing token regenerated. Previously paired phones must re-scan.", "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to regenerate token.",
        "error"
      );
    } finally {
      setRegenerating(false);
    }
  };

  const statusBadge = (() => {
    switch (syncStatus.status) {
      case "downloading_cloudflared":
        return {
          label: `Downloading tunnel engine (${syncStatus.downloadProgress ?? 0}%)...`,
          tone: "text-amber-400 bg-amber-500/12 border-amber-500/30",
          spinning: true,
        };
      case "connecting_tunnel":
      case "starting":
        return {
          label:
            syncMode === "tunnel"
              ? "Opening secure Cloudflare Quick Tunnel..."
              : "Starting local Wi-Fi sync...",
          tone: "text-sky-400 bg-sky-500/12 border-sky-500/30",
          spinning: true,
        };
      case "active":
        return {
          label:
            syncStatus.mode === "tunnel"
              ? "Remote Tunnel Live (HTTPS)"
              : "Same Wi-Fi Active (Zero Compression)",
          tone: "text-emerald-400 bg-emerald-500/12 border-emerald-500/30",
          spinning: false,
        };
      case "error":
        return {
          label: "Sync Error",
          tone: "text-red-400 bg-red-500/12 border-red-500/30",
          spinning: false,
        };
      default:
        return {
          label: "Sync Paused",
          tone: "text-[var(--text-secondary)] bg-[var(--bg-elevated)] border-[var(--border-subtle)]",
          spinning: false,
        };
    }
  })();

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Connect StudioFlow Mobile"
      data-connect-phone-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="marble-panel w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-panel)] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="adaptive-accent flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-border)]">
              <Smartphone className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                Connect Phone
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Offline original-quality sync for StudioFlow Mobile (Android)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Connect Phone modal"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="max-h-[82vh] space-y-4 overflow-y-auto p-5">
          {/* Connection Mode Segmented Toggle */}
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1">
            <button
              type="button"
              disabled={busyModeSwitch}
              aria-pressed={syncMode === "lan"}
              data-sync-mode="lan"
              onClick={() => void handleSelectMode("lan")}
              className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-all disabled:opacity-50 ${
                syncMode === "lan"
                  ? "adaptive-accent shadow-xs"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Wifi className="h-3.5 w-3.5" />
              <span>Same Wi-Fi (Fastest)</span>
            </button>
            <button
              type="button"
              disabled={busyModeSwitch}
              aria-pressed={syncMode === "tunnel"}
              data-sync-mode="tunnel"
              onClick={() => void handleSelectMode("tunnel")}
              className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-all disabled:opacity-50 ${
                syncMode === "tunnel"
                  ? "adaptive-accent shadow-xs"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              <span>Over Internet (Tunnel)</span>
            </button>
          </div>

          {/* Live Status Bar + Library Stats */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${statusBadge.tone}`}
            >
              {statusBadge.spinning ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <span className="h-2 w-2 rounded-full bg-current" />
              )}
              <span>{statusBadge.label}</span>
            </span>

            {config && (
              <span className="text-[11px] font-medium tabular-nums text-[var(--text-secondary)]">
                {config.track_count} {config.track_count === 1 ? "song" : "songs"} ·{" "}
                {formatBytes(config.total_audio_bytes)} original audio
              </span>
            )}
          </div>

          {(configError || syncStatus.error) && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-400">
              {configError || syncStatus.error}
            </div>
          )}

          {/* QR Code + Step Instructions */}
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 p-4 sm:flex-row sm:items-center">
            <div className="flex h-[184px] w-[184px] shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-white p-2 shadow-md">
              {loadingConfig || busyModeSwitch || statusBadge.spinning ? (
                <div className="flex flex-col items-center gap-2 text-slate-600">
                  <Loader2 className="h-6 w-6 animate-spin" />
                  <span className="text-[11px] font-medium">Preparing QR...</span>
                </div>
              ) : qrDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={qrDataUrl}
                  alt="Scan to pair StudioFlow Mobile"
                  data-qr-code-image="true"
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="px-3 text-center text-xs text-slate-500">
                  Sync is paused. Turn sync back on to generate a QR code.
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-2.5 text-left">
              <p className="text-sm font-bold text-[var(--text-primary)]">
                Scan with your phone camera
              </p>
              <ol className="space-y-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                <li>
                  1. Point your Android camera at the QR code (or scan from inside StudioFlow Mobile).
                </li>
                <li>
                  2. If StudioFlow Mobile is installed, it pairs automatically. Otherwise, tap{" "}
                  <strong className="text-[var(--text-primary)]">Download APK</strong> right on the page.
                </li>
                <li>
                  3. Tap <strong className="text-[var(--text-primary)]">Sync Now</strong> to save exact original audio, syllable lyrics, and chords offline.
                </li>
              </ol>

              {activeHostUrl && (
                <div className="truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                  {activeHostUrl}
                </div>
              )}

              {syncMode === "lan" &&
                syncStatus.lanCandidates &&
                syncStatus.lanCandidates.length > 1 && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                      Wi-Fi / LAN Adapter
                    </span>
                    <select
                      value={syncStatus.lanIp || syncStatus.lanCandidates[0].address}
                      disabled={busyModeSwitch}
                      onChange={(e) => void handleSelectLanIp(e.target.value)}
                      aria-label="Select LAN network adapter"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] outline-none"
                    >
                      {syncStatus.lanCandidates.map((cand) => (
                        <option key={cand.address} value={cand.address}>
                          {cand.label || `${cand.name} (${cand.address})`}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

              {syncMode === "lan" && (
                <p className="text-[11px] leading-snug text-[var(--text-subdued)]">
                  Phone &amp; PC must be on the same Wi-Fi (allow StudioFlow through Windows Defender Firewall on Private networks, or switch to Over Internet).
                </p>
              )}
            </div>
          </div>

          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!connectUrl}
              onClick={() => void handleCopy(connectUrl, "connect")}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              {copiedField === "connect" ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>Copy Pairing URL</span>
            </button>

            <button
              type="button"
              disabled={!deepLinkUrl}
              onClick={() => void handleCopy(deepLinkUrl, "deeplink")}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              {copiedField === "deeplink" ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>Copy App Code</span>
            </button>

            {config?.apk_download_url && (
              <a
                href={config.apk_download_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-text)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>APK Link</span>
              </a>
            )}
          </div>

          {/* Footer Security & Power Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-panel)] pt-3">
            <button
              type="button"
              disabled={regenerating}
              onClick={() => void handleRegenerateToken()}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                confirmRegen
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-400"
                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {regenerating ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : confirmRegen ? (
                <ShieldAlert className="h-3 w-3" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              <span>
                {confirmRegen ? "Click again to revoke old phones" : "Regenerate Token"}
              </span>
            </button>

            {isElectronBridge && (
              <button
                type="button"
                disabled={busyModeSwitch}
                onClick={() => void handleToggleSyncServer()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <Power className="h-3 w-3" />
                <span>{syncStatus.active ? "Pause Sync" : "Resume Sync"}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
