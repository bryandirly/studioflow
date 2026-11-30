import type { HealthResponse, Playlist, Track, UploadResponse } from "@/types/studioflow";

export function getApiBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "");
  }
  if (typeof window !== "undefined") {
    return `http://${window.location.hostname}:8000`;
  }
  return "http://127.0.0.1:8000";
}

export function getStreamUrl(trackId: string): string {
  return `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(trackId)}/stream`;
}

export function getCoverUrl(track: Track): string | null {
  if (!track.cover_url) return null;
  return `${getApiBaseUrl()}${track.cover_url}`;
}

async function parseError(response: Response): Promise<string> {
  try {
    const data = await response.json();
    if (typeof data?.detail === "string") return data.detail;
    if (Array.isArray(data?.detail) && data.detail[0]?.msg) return String(data.detail[0].msg);
  } catch {
    // Ignore JSON parse errors
  }
  return `Request failed with status ${response.status}`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    throw new Error(await parseError(response));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export const api = {
  getHealth: () => requestJson<HealthResponse>("/api/health"),

  listTracks: (params?: { q?: string; playlistId?: string }) => {
    const search = new URLSearchParams();
    if (params?.q?.trim()) search.set("q", params.q.trim());
    if (params?.playlistId) search.set("playlist_id", params.playlistId);
    const qs = search.toString();
    return requestJson<Track[]>(`/api/tracks${qs ? `?${qs}` : ""}`);
  },

  uploadTracks: async (files: File[]): Promise<UploadResponse> => {
    const formData = new FormData();
    for (const file of files) {
      formData.append("files", file);
    }
    return requestJson<UploadResponse>("/api/tracks/upload", {
      method: "POST",
      body: formData,
    });
  },

  updateTrack: (trackId: string, payload: { title: string; artist: string; album: string }) =>
    requestJson<Track>(`/api/tracks/${encodeURIComponent(trackId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteTrack: (trackId: string) =>
    requestJson<void>(`/api/tracks/${encodeURIComponent(trackId)}`, {
      method: "DELETE",
    }),

  listPlaylists: () => requestJson<Playlist[]>("/api/playlists"),

  createPlaylist: (name: string) =>
    requestJson<Playlist>("/api/playlists", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  renamePlaylist: (playlistId: string, name: string) =>
    requestJson<Playlist>(`/api/playlists/${encodeURIComponent(playlistId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),

  deletePlaylist: (playlistId: string) =>
    requestJson<void>(`/api/playlists/${encodeURIComponent(playlistId)}`, {
      method: "DELETE",
    }),

  addTrackToPlaylist: (playlistId: string, trackId: string) =>
    requestJson<{ status: string }>(`/api/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: "POST",
      body: JSON.stringify({ track_id: trackId }),
    }),

  removeTrackFromPlaylist: (playlistId: string, trackId: string) =>
    requestJson<void>(
      `/api/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: "DELETE" }
    ),

  reorderPlaylist: (playlistId: string, trackIds: string[]) =>
    requestJson<Track[]>(`/api/playlists/${encodeURIComponent(playlistId)}/reorder`, {
      method: "PUT",
      body: JSON.stringify({ track_ids: trackIds }),
    }),
};
