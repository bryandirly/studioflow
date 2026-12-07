import { Capacitor, CapacitorHttp } from "@capacitor/core";
import type {
  DeltaSyncPreview,
  ItemizedDeletedTrack,
  ItemizedPlaylistChange,
  ItemizedTrackChange,
  MobileLibraryState,
  MobileTrack,
  PairingConfig,
  SyncManifestResponse,
  SyncManifestTrack,
  SyncProgressState,
} from "@/lib/mobile/types";
import {
  cleanupOrphanedCovers,
  deleteLocalTrackAssets,
  downloadOriginalTrackAudio,
  downloadTrackCoverThumbnail,
  saveMobileLibrary,
} from "@/lib/mobile/storage";

function isPrivateLanHost(hostUrl: string): string | null {
  try {
    const u = new URL(hostUrl);
    const h = u.hostname;
    if (
      h.startsWith("192.168.") ||
      h.startsWith("10.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    ) {
      return h;
    }
  } catch {
    // Ignore parse errors
  }
  return null;
}

function buildReachabilityError(hostUrl: string, detail?: string): Error {
  const lanIp = isPrivateLanHost(hostUrl);
  if (lanIp) {
    return new Error(
      `Couldn't reach ${lanIp} — ensure phone & PC are on the same Wi-Fi and Windows Firewall allows StudioFlow (or switch PC to Remote Tunnel).`
    );
  }
  return new Error(
    detail ||
      "Couldn't reach StudioFlow Desktop. Ensure StudioFlow is open and the sync tunnel is active."
  );
}

/**
 * Unified HTTP JSON GET that uses Capacitor's native Android HTTP bridge (`CapacitorHttp`)
 * on Android to completely bypass WebView Mixed-Content & Private Network Access blocking
 * when connecting to `http://192.168.x.x` LAN endpoints from `https://localhost`.
 */
async function mobileGetJson<T>(
  url: string,
  hostForErrors: string,
  headers: Record<string, string> = {},
  timeoutMs = 10000
): Promise<{ status: number; data: T }> {
  if (Capacitor.isNativePlatform()) {
    try {
      const resp = await CapacitorHttp.get({
        url,
        headers,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      });
      let parsed: unknown = resp.data;
      if (typeof parsed === "string") {
        try {
          parsed = JSON.parse(parsed);
        } catch {
          // Leave string as-is
        }
      }
      return { status: Number(resp.status || 0), data: parsed as T };
    } catch {
      throw buildReachabilityError(hostForErrors);
    }
  }

  const controller = new AbortController();
  const tid = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers,
      signal: controller.signal,
    });
    const text = await resp.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: resp.status, data: parsed as T };
  } catch {
    throw buildReachabilityError(hostForErrors);
  } finally {
    window.clearTimeout(tid);
  }
}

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
      const host = (hostParam || `${url.protocol}//${url.host}`)
        .trim()
        .replace(/\/+$/, "");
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

export async function pingDesktopSync(host: string): Promise<{
  ok: boolean;
  app: string;
  version: string;
  server_name: string;
}> {
  const base = host.replace(/\/+$/, "");
  const res = await mobileGetJson<{
    ok: boolean;
    app: string;
    version: string;
    server_name: string;
  }>(`${base}/api/sync/ping`, base, {}, 5000);
  if (res.status < 200 || res.status >= 300 || !res.data?.ok) {
    throw buildReachabilityError(base);
  }
  return res.data;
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
  const res = await mobileGetJson<{
    app: string;
    version: string;
    server_name: string;
    track_count: number;
    playlist_count: number;
    total_audio_bytes: number;
  }>(
    `${base}/api/sync/info`,
    base,
    {
      Authorization: `Bearer ${pairing.token}`,
      "X-StudioFlow-Device": "StudioFlow Mobile",
    },
    8000
  );
  if (res.status === 401) {
    throw new Error(
      "Pairing token expired or revoked. Re-scan the QR code from StudioFlow Desktop."
    );
  }
  if (res.status < 200 || res.status >= 300) {
    throw buildReachabilityError(
      base,
      `Could not reach laptop (HTTP ${res.status}). Ensure StudioFlow Desktop is open.`
    );
  }
  return res.data;
}

/**
 * Pure deterministic diff engine comparing PC's hash-annotated manifest against
 * local phone state. Produces one unified clean row per changed song so users
 * see exact titles + change pills BEFORE downloading anything.
 */
export function computeItemizedSyncDiff(
  manifest: SyncManifestResponse,
  localLib: MobileLibraryState
): DeltaSyncPreview {
  const existingById = new Map(localLib.tracks.map((t) => [t.id, t]));
  const existingPlaylistsById = new Map(
    localLib.playlists.map((p) => [p.id, p])
  );
  const liveSet = new Set(manifest.all_track_ids);
  const deletedSet = new Set(manifest.deleted_track_ids);

  const tracksNeedingAudio: SyncManifestTrack[] = [];
  const trackChanges: ItemizedTrackChange[] = [];

  let newTracksCount = 0;
  let updatedChordsCount = 0;
  let updatedLyricsCount = 0;
  let updatedInfoCount = 0;
  let updatedMetadataCount = 0;

  for (const remote of manifest.tracks) {
    const local = existingById.get(remote.id);
    const remoteSize = Number(remote.audio_size_bytes || remote.audio_size || 0);
    const isNew = !local;
    const needsAudio =
      isNew ||
      !local.is_downloaded ||
      Number(local.audio_size_bytes || 0) !== remoteSize;

    // Chord change detection (hash-first with safe legacy fallback)
    const remoteChordsHash = remote.chords_hash ?? null;
    const localChordsHash = local?.chords_hash ?? null;
    const localHadChords = Boolean(
      localChordsHash ||
        (local?.analyses && Object.keys(local.analyses).length > 0)
    );
    const remoteHasChords = Boolean(
      remoteChordsHash ||
        (remote.analyses && Object.keys(remote.analyses).length > 0)
    );
    let chordChange: "new" | "updated" | null = null;
    if (!isNew && remoteHasChords) {
      if (remoteChordsHash && remoteChordsHash !== localChordsHash) {
        chordChange = localHadChords ? "updated" : "new";
      } else if (!remoteChordsHash && !localHadChords) {
        chordChange = "new";
      }
    }

    // Lyrics change detection (hash-first with safe legacy fallback)
    const remoteLyricsHash = remote.lyrics_hash ?? null;
    const localLyricsHash = local?.lyrics_hash ?? null;
    const localHadLyrics = Boolean(
      localLyricsHash || (local?.lyrics && local.lyrics.lines.length > 0)
    );
    const remoteHasLyrics = Boolean(
      remoteLyricsHash || (remote.lyrics && remote.lyrics.lines.length > 0)
    );
    let lyricsChange: "new" | "updated" | null = null;
    if (!isNew && remoteHasLyrics) {
      if (remoteLyricsHash && remoteLyricsHash !== localLyricsHash) {
        lyricsChange = localHadLyrics ? "updated" : "new";
      } else if (!remoteLyricsHash && !localHadLyrics) {
        lyricsChange = "new";
      }
    }

    // Metadata / cover info update detection
    let metadataUpdated = false;
    if (!isNew) {
      if (remote.metadata_hash && local.metadata_hash) {
        metadataUpdated = remote.metadata_hash !== local.metadata_hash;
      } else {
        metadataUpdated =
          local.title !== remote.title ||
          local.artist !== remote.artist ||
          local.album !== remote.album ||
          (local.genre || null) !== (remote.genre || null);
      }
    }

    if (isNew) {
      newTracksCount += 1;
    } else if (chordChange || lyricsChange || metadataUpdated) {
      updatedMetadataCount += 1;
    }
    if (chordChange) updatedChordsCount += 1;
    if (lyricsChange) updatedLyricsCount += 1;
    if (metadataUpdated) updatedInfoCount += 1;

    if (needsAudio) {
      tracksNeedingAudio.push(remote);
    }

    if (isNew || needsAudio || chordChange || lyricsChange || metadataUpdated) {
      trackChanges.push({
        track: remote,
        isNew,
        needsAudio,
        chordChange,
        lyricsChange,
        metadataUpdated,
      });
    }
  }

  // Playlist changes (new or changed name/order)
  const playlistChanges: ItemizedPlaylistChange[] = [];
  for (const remotePl of manifest.playlists) {
    const localPl = existingPlaylistsById.get(remotePl.id);
    if (!localPl) {
      playlistChanges.push({ playlist: remotePl, isNew: true });
      continue;
    }
    const changed =
      remotePl.playlist_hash && localPl.playlist_hash
        ? remotePl.playlist_hash !== localPl.playlist_hash
        : localPl.name !== remotePl.name ||
          localPl.track_ids.join(",") !== remotePl.track_ids.join(",");
    if (changed) {
      playlistChanges.push({ playlist: remotePl, isNew: false });
    }
  }

  // Deleted tracks on PC
  const deletedTracks: ItemizedDeletedTrack[] = [];
  for (const local of localLib.tracks) {
    if (deletedSet.has(local.id) || (liveSet.size > 0 && !liveSet.has(local.id))) {
      deletedTracks.push({
        id: local.id,
        title: local.title,
        artist: local.artist,
      });
    }
  }

  const downloadBytes = tracksNeedingAudio.reduce(
    (sum, t) => sum + Number(t.audio_size_bytes || t.audio_size || 0),
    0
  );

  const hasAnyChanges =
    trackChanges.length > 0 ||
    playlistChanges.length > 0 ||
    deletedTracks.length > 0;

  return {
    manifest,
    newTracksCount,
    updatedMetadataCount,
    updatedChordsCount,
    updatedLyricsCount,
    updatedInfoCount,
    updatedPlaylistsCount: playlistChanges.length,
    deletedTracksCount: deletedTracks.length,
    tracksNeedingAudio,
    trackChanges,
    playlistChanges,
    deletedTracks,
    downloadBytes,
    hasAnyChanges,
  };
}

export async function fetchDeltaSyncPreview(
  pairing: PairingConfig,
  localLib: MobileLibraryState
): Promise<DeltaSyncPreview> {
  const base = pairing.host.replace(/\/+$/, "");
  // Always request the full lightweight hash-annotated catalog so local diffing is 100% exact
  const res = await mobileGetJson<SyncManifestResponse>(
    `${base}/api/sync/manifest`,
    base,
    {
      Authorization: `Bearer ${pairing.token}`,
      "X-StudioFlow-Device": "StudioFlow Mobile",
    },
    15000
  );
  if (res.status === 401) {
    throw new Error(
      "Pairing token expired or revoked. Re-scan the QR code from StudioFlow Desktop."
    );
  }
  if (res.status < 200 || res.status >= 300 || !res.data?.tracks) {
    throw buildReachabilityError(
      base,
      `Sync manifest request failed (HTTP ${res.status}).`
    );
  }

  return computeItemizedSyncDiff(res.data, localLib);
}

export function formatSyncCompletionSummary(preview: DeltaSyncPreview): string {
  const parts: string[] = [];
  if (preview.tracksNeedingAudio.length > 0) {
    const n = preview.tracksNeedingAudio.length;
    parts.push(`${n} new ${n === 1 ? "song" : "songs"}`);
  }
  if (preview.updatedChordsCount > 0) {
    const n = preview.updatedChordsCount;
    parts.push(`${n} chord ${n === 1 ? "update" : "updates"}`);
  }
  if (preview.updatedLyricsCount > 0) {
    const n = preview.updatedLyricsCount;
    parts.push(`${n} lyrics ${n === 1 ? "update" : "updates"}`);
  }
  if (preview.updatedInfoCount > 0) {
    const n = preview.updatedInfoCount;
    parts.push(`${n} info ${n === 1 ? "update" : "updates"}`);
  }
  if (preview.updatedPlaylistsCount > 0) {
    const n = preview.updatedPlaylistsCount;
    parts.push(`${n} ${n === 1 ? "playlist" : "playlists"}`);
  }
  if (preview.deletedTracksCount > 0) {
    const n = preview.deletedTracksCount;
    parts.push(`${n} removed`);
  }
  if (parts.length === 0) {
    return "Everything is up to date with your PC.";
  }
  return `Synced ${parts.join(", ")}.`;
}

export async function executeDeltaSync(
  pairing: PairingConfig,
  localLib: MobileLibraryState,
  preview: DeltaSyncPreview,
  onProgress: (state: SyncProgressState) => void,
  signal?: AbortSignal
): Promise<{ library: MobileLibraryState; summary: string }> {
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

  // 2. Merge updated metadata, revision hashes, lyrics, and full beat-grid chord analyses right away
  for (const remote of manifest.tracks) {
    const existing = trackMap.get(remote.id);
    const sameAudio = Boolean(
      existing?.is_downloaded &&
        Number(existing.audio_size_bytes || 0) ===
          Number(remote.audio_size_bytes || remote.audio_size || 0)
    );
    const coverChanged = Boolean(
      existing &&
        remote.metadata_hash &&
        existing.metadata_hash &&
        remote.metadata_hash !== existing.metadata_hash
    );

    trackMap.set(remote.id, {
      ...remote,
      audio_size_bytes: Number(remote.audio_size_bytes || remote.audio_size || 0),
      is_downloaded: sameAudio,
      local_audio_path: sameAudio ? existing?.local_audio_path ?? null : null,
      downloaded_size_bytes: sameAudio
        ? existing?.downloaded_size_bytes ?? 0
        : 0,
      local_cover_path: coverChanged ? null : existing?.local_cover_path ?? null,
    });
  }

  const toDownload = preview.tracksNeedingAudio;
  const totalBytes = preview.downloadBytes;
  let downloadedBytes = 0;

  // 3. Download ONLY missing original-quality audio & lightweight 320x320 covers sequentially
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

  // Also refresh missing or changed covers for tracks that already had audio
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

  const finalTracks = Array.from(trackMap.values()).sort((a, b) =>
    b.created_at.localeCompare(a.created_at)
  );
  await cleanupOrphanedCovers(new Set(finalTracks.map((t) => t.id)));

  const finalLib: MobileLibraryState = {
    version: 1,
    last_synced_at: manifest.server_time,
    server_name: manifest.server_name,
    tracks: finalTracks,
    playlists: manifest.playlists,
  };
  await saveMobileLibrary(finalLib);

  const summary = formatSyncCompletionSummary(preview);
  onProgress({
    running: false,
    phase: "done",
    completedCount: toDownload.length,
    totalCount: toDownload.length,
    currentTrackTitle: "",
    downloadedBytes: totalBytes,
    totalBytes,
    message: summary,
  });

  return { library: finalLib, summary };
}
