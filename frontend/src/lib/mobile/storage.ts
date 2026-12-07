import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import type {
  MobileLibraryState,
  MobileTrack,
  PairingConfig,
} from "@/lib/mobile/types";

const PAIRING_PREF_KEY = "studioflow_mobile_pairing_v1";
const WEB_LIBRARY_KEY = "studioflow_mobile_library_v1";
const NATIVE_LIBRARY_PATH = "studioflow/library.json";
const NATIVE_AUDIO_DIR = "studioflow/audio";
const NATIVE_COVERS_DIR = "studioflow/covers";

const IDB_NAME = "studioflow_mobile_offline_v1";
const IDB_AUDIO_STORE = "audio_blobs";
const IDB_COVER_STORE = "cover_blobs";

const EMPTY_LIBRARY: MobileLibraryState = {
  version: 1,
  last_synced_at: null,
  server_name: null,
  tracks: [],
  playlists: [],
};

// In-memory object URL cache for web IndexedDB blobs so playback/covers stay crisp
const webObjectUrlCache = new Map<string, string>();

export function isNativeMobile(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// IndexedDB helper (used strictly as web browser / preview fallback)
// ---------------------------------------------------------------------------
function openWebIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_AUDIO_STORE)) {
        db.createObjectStore(IDB_AUDIO_STORE);
      }
      if (!db.objectStoreNames.contains(IDB_COVER_STORE)) {
        db.createObjectStore(IDB_COVER_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName: string, key: string, blob: Blob): Promise<void> {
  const db = await openWebIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function idbGet(storeName: string, key: string): Promise<Blob | null> {
  const db = await openWebIdb();
  const result = await new Promise<Blob | null>((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve((req.result as Blob) ?? null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return result;
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openWebIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

// ---------------------------------------------------------------------------
// Pairing Config Persistence (`Preferences` + web localStorage fallback)
// ---------------------------------------------------------------------------
export async function loadPairingConfig(): Promise<PairingConfig | null> {
  try {
    if (isNativeMobile()) {
      const { value } = await Preferences.get({ key: PAIRING_PREF_KEY });
      if (!value) return null;
      const parsed = JSON.parse(value) as PairingConfig;
      return parsed?.host && parsed?.token ? parsed : null;
    }
    const raw = window.localStorage.getItem(PAIRING_PREF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PairingConfig;
    return parsed?.host && parsed?.token ? parsed : null;
  } catch {
    return null;
  }
}

export async function savePairingConfig(cfg: PairingConfig | null): Promise<void> {
  try {
    if (isNativeMobile()) {
      if (!cfg) {
        await Preferences.remove({ key: PAIRING_PREF_KEY });
      } else {
        await Preferences.set({
          key: PAIRING_PREF_KEY,
          value: JSON.stringify(cfg),
        });
      }
      return;
    }
    if (!cfg) {
      window.localStorage.removeItem(PAIRING_PREF_KEY);
    } else {
      window.localStorage.setItem(PAIRING_PREF_KEY, JSON.stringify(cfg));
    }
  } catch {
    // Non-blocking storage write
  }
}

// ---------------------------------------------------------------------------
// Offline Library JSON Persistence (`Filesystem Directory.Data` / localStorage)
// ---------------------------------------------------------------------------
async function ensureNativeDirs(): Promise<void> {
  for (const dir of ["studioflow", NATIVE_AUDIO_DIR, NATIVE_COVERS_DIR]) {
    try {
      await Filesystem.mkdir({
        path: dir,
        directory: Directory.Data,
        recursive: true,
      });
    } catch {
      // Already exists
    }
  }
}

export async function loadMobileLibrary(): Promise<MobileLibraryState> {
  try {
    if (isNativeMobile()) {
      const res = await Filesystem.readFile({
        path: NATIVE_LIBRARY_PATH,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      const text = typeof res.data === "string" ? res.data : "";
      if (!text) return { ...EMPTY_LIBRARY };
      const parsed = JSON.parse(text) as MobileLibraryState;
      return {
        version: 1,
        last_synced_at: parsed.last_synced_at ?? null,
        server_name: parsed.server_name ?? null,
        tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
        playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
      };
    }

    const raw = window.localStorage.getItem(WEB_LIBRARY_KEY);
    if (!raw) return { ...EMPTY_LIBRARY };
    const parsed = JSON.parse(raw) as MobileLibraryState;
    return {
      version: 1,
      last_synced_at: parsed.last_synced_at ?? null,
      server_name: parsed.server_name ?? null,
      tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
      playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
    };
  } catch {
    return { ...EMPTY_LIBRARY };
  }
}

export async function saveMobileLibrary(lib: MobileLibraryState): Promise<void> {
  const payload = JSON.stringify(lib);
  if (isNativeMobile()) {
    await ensureNativeDirs();
    await Filesystem.writeFile({
      path: NATIVE_LIBRARY_PATH,
      directory: Directory.Data,
      data: payload,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    return;
  }
  window.localStorage.setItem(WEB_LIBRARY_KEY, payload);
}

// ---------------------------------------------------------------------------
// Original-Quality Offline Audio & Cover Storage
// ---------------------------------------------------------------------------
export async function downloadOriginalTrackAudio(
  trackId: string,
  ext: string,
  url: string,
  token: string,
  signal?: AbortSignal
): Promise<{ localPath: string; bytes: number }> {
  const cleanExt = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase() || "mp3"}`;
  const relPath = `${NATIVE_AUDIO_DIR}/${trackId}${cleanExt}`;

  if (isNativeMobile()) {
    await ensureNativeDirs();
    // Native streaming HTTP -> File write directly on Android (zero JS heap pressure even for 100 MB FLACs!)
    const dl = await Filesystem.downloadFile({
      url,
      path: relPath,
      directory: Directory.Data,
      headers: {
        Authorization: `Bearer ${token}`,
      },
      recursive: true,
    });
    let fileSize = 0;
    try {
      const st = await Filesystem.stat({
        path: relPath,
        directory: Directory.Data,
      });
      fileSize = Number(st.size || 0);
    } catch {
      fileSize = 0;
    }
    return { localPath: dl.path || relPath, bytes: fileSize };
  }

  // Web / browser fallback via fetch -> IndexedDB
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Audio download failed (HTTP ${resp.status}).`);
  }
  const blob = await resp.blob();
  await idbPut(IDB_AUDIO_STORE, trackId, blob);
  const existingUrl = webObjectUrlCache.get(`audio:${trackId}`);
  if (existingUrl) {
    URL.revokeObjectURL(existingUrl);
    webObjectUrlCache.delete(`audio:${trackId}`);
  }
  return { localPath: `idb://audio/${trackId}`, bytes: blob.size };
}

export async function downloadTrackCoverThumbnail(
  trackId: string,
  url: string,
  token: string,
  signal?: AbortSignal
): Promise<string | null> {
  const relPath = `${NATIVE_COVERS_DIR}/${trackId}.jpg`;
  try {
    if (isNativeMobile()) {
      await ensureNativeDirs();
      await Filesystem.downloadFile({
        url,
        path: relPath,
        directory: Directory.Data,
        headers: {
          Authorization: `Bearer ${token}`,
        },
        recursive: true,
      });
      return relPath;
    }
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (!resp.ok) return null;
    const blob = await resp.blob();
    await idbPut(IDB_COVER_STORE, trackId, blob);
    const existingUrl = webObjectUrlCache.get(`cover:${trackId}`);
    if (existingUrl) {
      URL.revokeObjectURL(existingUrl);
      webObjectUrlCache.delete(`cover:${trackId}`);
    }
    return `idb://cover/${trackId}`;
  } catch {
    return null;
  }
}

export async function resolvePlayableAudioUrl(
  track: MobileTrack,
  pairing: PairingConfig | null
): Promise<string | null> {
  if (track.is_downloaded) {
    if (isNativeMobile()) {
      const cleanExt = track.audio_ext?.startsWith(".")
        ? track.audio_ext
        : `.${track.audio_ext || "mp3"}`;
      const relPath = `${NATIVE_AUDIO_DIR}/${track.id}${cleanExt}`;
      try {
        const uriRes = await Filesystem.getUri({
          path: relPath,
          directory: Directory.Data,
        });
        if (uriRes.uri) {
          return Capacitor.convertFileSrc(uriRes.uri);
        }
      } catch {
        // Fall through to remote stream if paired
      }
    } else {
      const cacheKey = `audio:${track.id}`;
      const cached = webObjectUrlCache.get(cacheKey);
      if (cached) return cached;
      try {
        const blob = await idbGet(IDB_AUDIO_STORE, track.id);
        if (blob) {
          const objUrl = URL.createObjectURL(blob);
          webObjectUrlCache.set(cacheKey, objUrl);
          return objUrl;
        }
      } catch {
        // Fall through
      }
    }
  }

  // Fallback: direct stream from paired laptop if reachable
  if (pairing?.host && pairing?.token) {
    const base = pairing.host.replace(/\/+$/, "");
    return `${base}/api/sync/tracks/${encodeURIComponent(track.id)}/audio?token=${encodeURIComponent(pairing.token)}`;
  }
  return null;
}

export async function resolveMobileCoverUrl(
  track: MobileTrack,
  pairing: PairingConfig | null
): Promise<string | null> {
  if (!track.has_cover) return null;
  if (track.local_cover_path) {
    if (isNativeMobile()) {
      try {
        const uriRes = await Filesystem.getUri({
          path: `${NATIVE_COVERS_DIR}/${track.id}.jpg`,
          directory: Directory.Data,
        });
        if (uriRes.uri) {
          return Capacitor.convertFileSrc(uriRes.uri);
        }
      } catch {
        // Fall through
      }
    } else {
      const cacheKey = `cover:${track.id}`;
      const cached = webObjectUrlCache.get(cacheKey);
      if (cached) return cached;
      try {
        const blob = await idbGet(IDB_COVER_STORE, track.id);
        if (blob) {
          const objUrl = URL.createObjectURL(blob);
          webObjectUrlCache.set(cacheKey, objUrl);
          return objUrl;
        }
      } catch {
        // Fall through
      }
    }
  }

  if (pairing?.host && pairing?.token) {
    const base = pairing.host.replace(/\/+$/, "");
    return `${base}/api/sync/tracks/${encodeURIComponent(track.id)}/cover?token=${encodeURIComponent(pairing.token)}`;
  }
  return null;
}

/**
 * Resolve native on-device filesystem path for a cached cover JPEG so Android's
 * MediaPlaybackService (`BitmapFactory.decodeFile`) renders full-res album art on the
 * lockscreen and triggers Android 13–16 cover-adaptive blurred media cards.
 */
export async function resolveNativeCoverFilePath(
  track: MobileTrack
): Promise<string | null> {
  if (!isNativeMobile() || !track.has_cover) {
    return null;
  }
  const relPath =
    track.local_cover_path && !track.local_cover_path.startsWith("idb://")
      ? track.local_cover_path
      : `${NATIVE_COVERS_DIR}/${track.id}.jpg`;
  try {
    const uriRes = await Filesystem.getUri({
      path: relPath,
      directory: Directory.Data,
    });
    if (uriRes.uri) {
      return decodeURIComponent(uriRes.uri.replace(/^file:\/\//i, ""));
    }
  } catch {
    // Fall back to relative path resolved against Android getFilesDir()
  }
  return relPath;
}

/**
 * Delete a single downloaded audio file on the phone ONLY (never affects laptop).
 */
export async function deleteLocalTrackAudio(track: MobileTrack): Promise<void> {
  if (isNativeMobile()) {
    const cleanExt = track.audio_ext?.startsWith(".")
      ? track.audio_ext
      : `.${track.audio_ext || "mp3"}`;
    try {
      await Filesystem.deleteFile({
        path: `${NATIVE_AUDIO_DIR}/${track.id}${cleanExt}`,
        directory: Directory.Data,
      });
    } catch {
      // Already removed
    }
    return;
  }
  const cacheKey = `audio:${track.id}`;
  const existing = webObjectUrlCache.get(cacheKey);
  if (existing) {
    URL.revokeObjectURL(existing);
    webObjectUrlCache.delete(cacheKey);
  }
  try {
    await idbDelete(IDB_AUDIO_STORE, track.id);
  } catch {
    // Ignore
  }
}

export async function deleteLocalTrackAssets(track: MobileTrack): Promise<void> {
  await deleteLocalTrackAudio(track);
  if (isNativeMobile()) {
    try {
      await Filesystem.deleteFile({
        path: `${NATIVE_COVERS_DIR}/${track.id}.jpg`,
        directory: Directory.Data,
      });
    } catch {
      // Ignore
    }
  } else {
    const cacheKey = `cover:${track.id}`;
    const existing = webObjectUrlCache.get(cacheKey);
    if (existing) {
      URL.revokeObjectURL(existing);
      webObjectUrlCache.delete(cacheKey);
    }
    try {
      await idbDelete(IDB_COVER_STORE, track.id);
    } catch {
      // Ignore
    }
  }
}

export function getDownloadedStorageBytes(tracks: MobileTrack[]): number {
  let total = 0;
  for (const t of tracks) {
    if (t.is_downloaded) {
      total += Number(t.downloaded_size_bytes || t.audio_size_bytes || 0);
    }
  }
  return total;
}

/**
 * Safely garbage-collect orphaned local cover thumbnails whose track IDs are no longer
 * in the phone's synced library (called automatically during sync cleanup).
 */
export async function cleanupOrphanedCovers(
  liveTrackIds: Set<string>
): Promise<void> {
  if (isNativeMobile()) {
    try {
      const listing = await Filesystem.readdir({
        path: NATIVE_COVERS_DIR,
        directory: Directory.Data,
      });
      for (const entry of listing.files) {
        const name = typeof entry === "string" ? entry : entry.name;
        if (!name || !name.endsWith(".jpg")) continue;
        const trackId = name.slice(0, -4);
        if (!liveTrackIds.has(trackId)) {
          try {
            await Filesystem.deleteFile({
              path: `${NATIVE_COVERS_DIR}/${name}`,
              directory: Directory.Data,
            });
          } catch {
            // Already removed
          }
        }
      }
    } catch {
      // Covers directory may not exist yet
    }
    return;
  }

  for (const [key, objUrl] of Array.from(webObjectUrlCache.entries())) {
    if (key.startsWith("cover:")) {
      const tid = key.slice("cover:".length);
      if (!liveTrackIds.has(tid)) {
        URL.revokeObjectURL(objUrl);
        webObjectUrlCache.delete(key);
      }
    }
  }
  try {
    const db = await openWebIdb();
    const existingKeys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const tx = db.transaction(IDB_COVER_STORE, "readonly");
      const req = tx.objectStore(IDB_COVER_STORE).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    const staleKeys = existingKeys.filter(
      (k) => typeof k === "string" && !liveTrackIds.has(k)
    );
    if (staleKeys.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_COVER_STORE, "readwrite");
        const store = tx.objectStore(IDB_COVER_STORE);
        for (const k of staleKeys) store.delete(k);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    db.close();
  } catch {
    // Non-blocking IDB cleanup
  }
}
