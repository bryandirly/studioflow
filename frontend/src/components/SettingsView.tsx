"use client";

import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  RefreshCw,
  WifiOff,
  AlertTriangle,
} from "lucide-react";
import { api } from "@/lib/api";
import type { HealthResponse } from "@/types/studioflow";

export function SettingsView() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getHealth();
      setHealth(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reach backend server.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHealth();
  }, []);

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Settings & System Health
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Local backend diagnostics, hardware detection, and offline storage status.
          </p>
        </div>
        <button
          type="button"
          onClick={loadHealth}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          <strong>Backend unreachable:</strong> {error}
        </div>
      )}

      {health && (
        <div className="space-y-4">
          {/* Core Status Cards */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Hardware Engine
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    health.hardware.cuda_available
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                      : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                  }`}
                >
                  <Cpu className="h-3 w-3" />
                  {health.hardware.cuda_available ? "GPU (CUDA)" : "CPU"}
                </span>
              </div>
              <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {health.hardware.gpu_name ?? "CPU Execution Mode"}
              </p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                {health.hardware.note}
              </p>
            </div>

            <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Local Storage
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
                  <WifiOff className="h-3 w-3" />
                  100% Offline Ready
                </span>
              </div>
              <div className="mt-2 flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                <HardDrive className="h-4 w-4 shrink-0 text-zinc-500" />
                <span>{health.storage_ready ? "Writable & Connected" : "Storage Error"}</span>
              </div>
              <p className="mt-1 truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                {health.storage_path}
              </p>
            </div>
          </div>

          {/* System Binaries */}
          <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                System Dependencies
              </h2>
            </div>
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {Object.entries(health.binaries).map(([name, info]) => (
                <li key={name} className="flex items-start justify-between gap-4 px-4 py-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {name}
                      </span>
                      {info.available ? (
                        <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Available
                        </span>
                      ) : info.required_in_current_phase ? (
                        <span className="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Missing
                        </span>
                      ) : (
                        <span className="text-xs text-zinc-500 dark:text-zinc-400">
                          Planned (Future Phase)
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      {info.message}
                    </p>
                    {info.path && (
                      <p className="mt-0.5 font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                        {info.path}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
