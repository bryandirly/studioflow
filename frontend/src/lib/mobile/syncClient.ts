import type {
  DeltaSyncPreview,
  MobileLibraryState,
  MobileTrack,
  PairingConfig,
  SyncManifestResponse,
  SyncManifestTrack,
  SyncProgressState,
} from "@/lib/mobile/types";
import {
  deleteLocalTrackAssets,
  downloadOriginalTrackAudio,
  downloadTrackCoverThumbnail,
  saveMobileLibrary,
} from "@/lib/mobile/storage";

export function parsePairingInput(rawInput: string): PairingConfig | null {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) return null;

  // Support `studioflow://pair?host=...&token=...` AND `http(s)://.../connect?host=...&token=...`
  try {
    const normalized = trimmed.startsWith("studioflow://")
      ? trimmed.replace(/^studioflow:\/\//i, "https://studioflow.local/")
      : trimmed;
    const url = new URL(normalized);
    const hostParam = url.searchParams.get("host");
    const tokenParam = url.searchParams.get("token");
    if (tokenParam && tokenParam.trim().length >= 16) {
      const host = (hostParam || `${url.protocol}//${url.host}`).trim().replace(/\/+$/, "");
      if (/^https?:\/\//i.test(host)) {
        return {
          host,
          token: tokenParam.trim(),
          pairedAt: new Date().toISOString(),
        };
      }
    }
  } catch {
    // Try JSON fallback
  }

  try {
    const obj = JSON.parse(trimmed) as { host?: string; token?: string };
    if (obj?.host && obj?.token && /^https?:\/\//i.test(obj.host)) {
      return {
        host: obj.host.trim().replace(/\/+$/, ""),
        token: obj.token.trim(),
        pairedAt: new Date().toISOString(),
      };
    }
  } catch {
    // Invalid input
  }

  return null;
}

export async function fetchDesktopSyncInfo(pairing: PairingConfig): Promise<{
  app: string;
  version: string;
  server_name: string;
  track_count: number;
  playlist_count: number;
  total_audio_bytes: number;
}> {
  const base = pairing.host.replace(/\/+$/, "");
  const resp = await fetch(`${base}/api/sync/info`, {
    headers: {
      Authorization: `Bearer ${pairing.token}`,
      "X-StudioFlow-Device": "StudioFlow Mobile",
    },
  });
  if (resp.status === 401) {
    throw new Error("Pairing token expired or revoked. Re-scan QR from your laptop.");
  }
  if (!resp.ok) {
    throw new Error(`Could not reach laptop (${resp.status}). Ensure StudioFlow Desktop is open.`);
  }
  return resp.json();
}

export async function fetchDeltaSyncPreview(
  pairing: PairingConfig,
  localLib: MobileLibraryState
): Promise<DeltaSyncPreview> {
  const base = pairing.host.replace(/\/+$/, "");
  // Always request full manifest when phone has no tracks yet; otherwise incremental delta
  const since =
    localLib.tracks.length > 0 && localLib.last_synced_at
      ? `?since=${encodeURIComponent(localLib.last_synced_at)}`
      : "";
  const resp = await fetch(`${base}/api/sync/manifest${since}`, {
    headers: {
      Authorization: `Bearer ${pairing.token}`,
      "X-StudioFlow-Device": "StudioFlow Mobile",
    },
  });
  if (resp.status === 401) {
    throw new Error("Pairing token expired or revoked. Re-scan QR from your laptop.");
  }
  if (!resp.ok) {
    throw new Error(`Sync manifest request failed (HTTP ${resp.status}).`);
  }
  const manifest = (await resp.json()) as SyncManifestResponse;

  const existingById = new Map(localLib.tracks.map((t) => [t.id, t]));
  const liveSet = new Set(manifest.all_track_ids);

  const tracksNeedingAudio: SyncManifestTrack[] = [];
  let newTracksCount = 0;
  let updatedMetadataCount = 0;

  for (const remote of manifest.tracks) {
    const local = existingById.get(remote.id);
    if (!local) {
      newTracksCount += 1;
      tracksNeedingAudio.push(remote);
    } else {
      updatedMetadataCount += 1;
      if (!local.is_downloaded || local.audio_size_bytes !== remote.audio_size_bytes) {
        tracksNeedingAudio.push(remote);
      }
    }
  }

  // Also detect any previously synced track whose audio was manually cleared on phone
  // (only if full_sync returned it; during delta sync, only newly added/changed tracks auto-download)
  let deletedTracksCount = 0;
  const deletedSet = new Set(manifest.deleted_track_ids);
  for (const local of localLib.tracks) {
    if (deletedSet.has(local.id) || (liveSet.size > 0 && !liveSet.has(local.id))) {
      deletedTracksCount += 1;
    }
  }

  const downloadBytes = tracksNeedingAudio.reduce(
    (sum, t) => sum + Number(t.audio_size_bytes || 0),
    0
  );

  return {
    manifest,
    newTracksCount,
    updatedMetadataCount,
    deletedTracksCount,
    tracksNeedingAudio,
    downloadBytes,
  };
}

export async function executeDeltaSync(
  pairing: PairingConfig,
  localLib: MobileLibraryState,
  preview: DeltaSyncPreview,
  onProgress: (state: SyncProgressState) => void,
  signal?: AbortSignal
): Promise<MobileLibraryState> {
  const base = pairing.host.replace(/\/+$/, "");
  const manifest = preview.manifest;
  const trackMap = new Map<string, MobileTrack>(
    localLib.tracks.map((t) => [t.id, { ...t }])
  );

  // 1. Clean up tracks deleted on desktop
  const liveIds = new Set(manifest.all_track_ids);
  const deletedIds = new Set(manifest.deleted_track_ids);
  for (const [tid, localTrack] of Array.from(trackMap.entries())) {
    if (deletedIds.has(tid) || (liveIds.size > 0 && !liveIds.has(tid))) {
      await deleteLocalTrackAssets(localTrack);
      trackMap.delete(tid);
    }
  }

  // 2. Merge updated metadata, lyrics, and chords right away
  for (const remote of manifest.tracks) {
    const existing = trackMap.get(remote.id);
    trackMap.set(remote.id, {
      ...remote,
      is_downloaded: Boolean(
        existing?.is_downloaded &&
          existing.audio_size_bytes === remote.audio_size_bytes
      ),
      local_audio_path:
        existing?.is_downloaded &&
        existing.audio_size_bytes === remote.audio_size_bytes
          ? existing.local_audio_path
          : null,
      downloaded_size_bytes:
        existing?.is_downloaded &&
        existing.audio_size_bytes === remote.audio_size_bytes
          ? existing.downloaded_size_bytes
          : 0,
      local_cover_path: existing?.local_cover_path ?? null,
    });
  }

  const toDownload = preview.tracksNeedingAudio;
  const totalBytes = preview.downloadBytes;
  let downloadedBytes = 0;

  // 3. Download original-quality audio & lightweight 320x320 covers sequentially
  for (let i = 0; i < toDownload.length; i++) {
    if (signal?.aborted) {
      throw new DOMException("Sync canceled by user.", "AbortError");
    }
    const remote = toDownload[i];
    onProgress({
      running: true,
      phase: "downloading",
      completedCount: i,
      totalCount: toDownload.length,
      currentTrackTitle: remote.title,
      downloadedBytes,
      totalBytes,
      message: `Downloading ${i + 1} / ${toDownload.length}: ${remote.title}`,
    });

    const audioUrl = `${base}/api/sync/tracks/${encodeURIComponent(remote.id)}/audio`;
    const dlRes = await downloadOriginalTrackAudio(
      remote.id,
      remote.audio_ext,
      audioUrl,
      pairing.token,
      signal
    );

    let localCoverPath = trackMap.get(remote.id)?.local_cover_path ?? null;
    if (remote.has_cover && !localCoverPath) {
      const coverUrl = `${base}/api/sync/tracks/${encodeURIComponent(remote.id)}/cover`;
      localCoverPath = await downloadTrackCoverThumbnail(
        remote.id,
        coverUrl,
        pairing.token,
        signal
      );
    }

    const updatedTrack: MobileTrack = {
      ...(trackMap.get(remote.id) ?? remote),
      is_downloaded: true,
      local_audio_path: dlRes.localPath,
      downloaded_size_bytes: dlRes.bytes || remote.audio_size_bytes,
      local_cover_path: localCoverPath,
    };
    trackMap.set(remote.id, updatedTrack);
    downloadedBytes += Number(remote.audio_size_bytes || dlRes.bytes || 0);

    // Checkpoint library.json incrementally so interrupted syncs resume without re-downloading
    const interimTracks = Array.from(trackMap.values()).sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
    await saveMobileLibrary({
      version: 1,
      last_synced_at: localLib.last_synced_at,
      server_name: manifest.server_name,
      tracks: interimTracks,
      playlists: manifest.playlists,
    });
  }

  // Also grab missing covers for tracks that already had audio
  for (const remote of manifest.tracks) {
    if (signal?.aborted) break;
    const cur = trackMap.get(remote.id);
    if (cur && cur.has_cover && !cur.local_cover_path) {
      const coverUrl = `${base}/api/sync/tracks/${encodeURIComponent(remote.id)}/cover`;
      const localCoverPath = await downloadTrackCoverThumbnail(
        remote.id,
        coverUrl,
        pairing.token,
        signal
      );
      if (localCoverPath) {
        cur.local_cover_path = localCoverPath;
      }
    }
  }

  onProgress({
    running: true,
    phase: "finalizing",
    completedCount: toDownload.length,
    totalCount: toDownload.length,
    currentTrackTitle: "",
    downloadedBytes: totalBytes,
    totalBytes,
    message: "Saving offline library...",
  });

  const finalLib: MobileLibraryState = {
    version: 1,
    last_synced_at: manifest.server_time,
    server_name: manifest.server_name,
    tracks: Array.from(trackMap.values()).sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    ),
    playlists: manifest.playlists,
  };
  await saveMobileLibrary(finalLib);

  onProgress({
    running: false,
    phase: "done",
    completedCount: toDownload.length,
    totalCount: toDownload.length,
    currentTrackTitle: "",
    downloadedBytes: totalBytes,
    totalBytes,
    message:
      toDownload.length > 0
        ? `Synced ${toDownload.length} original-quality ${toDownload.length === 1 ? "song" : "songs"} for offline playback.`
        : "Library is up to date.",
  });

  return finalLib;
}
