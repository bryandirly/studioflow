import type {
  AnalysisJobResponse,
  ArtistSummary,
  CacheClearResponse,
  CacheStats,
  ChordMode,
  CleanTitlesResponse,
  DeduplicateResponse,
  DownloadCreateResponse,
  DuplicatesListResponse,
  GenreClassifyResponse,
  GenreDeleteResponse,
  GenreRenameResponse,
  GenresListResponse,
  GenreSummary,
  HealthResponse,
  Job,
  LocalSyncConfig,
  LyricsEngine,
  LyricsSearchResponse,
  MixerStemsClearResponse,
  Playlist,
  PlaylistDetail,
  SheetInstrument,
  StemName,
  StemSeparationQuality,
  Track,
  TrackAnalysis,
  TrackLikeResponse,
  TrackLyrics,
  TrackPeaksResponse,
  TrackSheetsList,
  TrackStems,
  TransposeResponse,
  UploadResponse,
} from "@/types/studioflow";

let runtimeApiBaseUrl: string | null = null;

export function setRuntimeApiBaseUrl(url: string | null): void {
  runtimeApiBaseUrl = url ? url.replace(/\/+$/, "") : null;
}

export function getApiBaseUrl(): string {
  if (runtimeApiBaseUrl) {
    return runtimeApiBaseUrl;
  }
  if (typeof window !== "undefined") {
    const desktopUrl = window.studioflowDesktop?.apiBaseUrl;
    if (desktopUrl && typeof desktopUrl === "string") {
      return desktopUrl.replace(/\/+$/, "");
    }
    try {
      const paramUrl = new URLSearchParams(window.location.search).get("api");
      if (paramUrl && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(paramUrl)) {
        return paramUrl.replace(/\/+$/, "");
      }
    } catch {
      // Ignore invalid URL search params
    }
  }
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "");
  }
  if (typeof window !== "undefined") {
    const host = window.location.hostname || "127.0.0.1";
    return `http://${host}:8000`;
  }
  return "http://127.0.0.1:8000";
}

export function getStreamUrl(trackId: string): string {
  return `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(trackId)}/stream`;
}

export function getTransposedStreamUrl(trackId: string, semitones: number): string {
  const clamped = Math.max(-12, Math.min(12, Math.round(semitones)));
  if (clamped === 0) return getStreamUrl(trackId);
  return `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(trackId)}/transposed/${clamped}`;
}

export function getCoverUrl(track: Pick<Track, "cover_url">): string | null {
  if (!track.cover_url) return null;
  return `${getApiBaseUrl()}${track.cover_url}`;
}

export function resolveApiUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return `${getApiBaseUrl()}${path}`;
}

export function getTransposedReleaseBeaconUrl(params?: {
  trackId?: string;
  keepSemitones?: number;
}): string {
  const search = new URLSearchParams();
  if (params?.trackId) search.set("track_id", params.trackId);
  if (typeof params?.keepSemitones === "number") {
    search.set("keep_semitones", String(Math.max(-12, Math.min(12, Math.round(params.keepSemitones)))));
  }
  const qs = search.toString();
  return `${getApiBaseUrl()}/api/cache/transposed/release${qs ? `?${qs}` : ""}`;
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

  listTracks: (params?: {
    q?: string;
    playlistId?: string;
    artist?: string;
    liked?: boolean;
    genre?: string;
  }) => {
    const search = new URLSearchParams();
    if (params?.q?.trim()) search.set("q", params.q.trim());
    if (params?.playlistId) search.set("playlist_id", params.playlistId);
    if (params?.artist?.trim()) search.set("artist", params.artist.trim());
    if (params?.liked === true) search.set("liked", "true");
    if (params?.genre?.trim()) search.set("genre", params.genre.trim());
    const qs = search.toString();
    return requestJson<Track[]>(`/api/tracks${qs ? `?${qs}` : ""}`);
  },

  listArtists: () => requestJson<ArtistSummary[]>("/api/artists"),

  listArtistTracks: (artistName: string) =>
    requestJson<Track[]>(`/api/artists/${encodeURIComponent(artistName)}/tracks`),

  listGenres: async (): Promise<GenresListResponse> => {
    const raw = await requestJson<GenresListResponse | GenreSummary[]>("/api/genres");
    if (Array.isArray(raw)) {
      return {
        genres: raw,
        manual_correction_count: 0,
        learned_genres_count: 0,
        ai_classified_count: raw.reduce((acc, item) => acc + item.track_count, 0),
        embedded_manual_count: 0,
      };
    }
    return raw;
  },

  listGenreTaxonomy: () => requestJson<string[]>("/api/genres/taxonomy"),

  createGenre: (name: string) =>
    requestJson<GenreSummary>("/api/genres", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  renameGenre: (genreId: string, name: string) =>
    requestJson<GenreRenameResponse>(
      `/api/genres/${encodeURIComponent(genreId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }
    ),

  deleteGenre: (genreId: string, reassignTo?: string) => {
    const qs = reassignTo?.trim()
      ? `?reassign_to=${encodeURIComponent(reassignTo.trim())}`
      : "";
    return requestJson<GenreDeleteResponse>(
      `/api/genres/${encodeURIComponent(genreId)}${qs}`,
      { method: "DELETE" }
    );
  },

  classifyTrackGenre: (trackId: string, force = true) =>
    requestJson<GenreClassifyResponse>(
      `/api/tracks/${encodeURIComponent(trackId)}/classify-genre?force=${force ? "true" : "false"}`,
      { method: "POST" }
    ),

  classifyLibraryGenres: (force = false) =>
    requestJson<AnalysisJobResponse>(
      `/api/library/classify-genres${force ? "?force=true" : ""}`,
      {
        method: "POST",
        body: JSON.stringify({ force, reclassify_ai: force }),
      }
    ),

  toggleTrackLike: (trackId: string, isLiked?: boolean) =>
    requestJson<TrackLikeResponse>(`/api/tracks/${encodeURIComponent(trackId)}/like`, {
      method: "POST",
      body: JSON.stringify(typeof isLiked === "boolean" ? { is_liked: isLiked } : {}),
    }),

  getTrackPeaks: (trackId: string) =>
    requestJson<TrackPeaksResponse>(`/api/tracks/${encodeURIComponent(trackId)}/peaks`),

  searchOnlineLyrics: (params: {
    q?: string;
    trackName?: string;
    artistName?: string;
    duration?: number;
  }) => {
    const search = new URLSearchParams();
    if (params.q?.trim()) search.set("q", params.q.trim());
    if (params.trackName?.trim()) search.set("track_name", params.trackName.trim());
    if (params.artistName?.trim()) search.set("artist_name", params.artistName.trim());
    if (params.duration && params.duration > 0) {
      search.set("duration", String(Math.round(params.duration)));
    }
    const qs = search.toString();
    return requestJson<LyricsSearchResponse>(`/api/lyrics/search${qs ? `?${qs}` : ""}`);
  },

  getTrackLyrics: async (trackId: string): Promise<TrackLyrics | null> => {
    const response = await fetch(
      `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(trackId)}/lyrics`,
      { headers: { "Content-Type": "application/json" } }
    );
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(await parseError(response));
    }
    return (await response.json()) as TrackLyrics;
  },

  saveTrackLyrics: (
    trackId: string,
    payload: {
      synced_lyrics?: string | null;
      plain_lyrics?: string | null;
      lyrics_source?: "online" | "ai" | "manual";
      lyrics_offset_ms?: number;
    }
  ) =>
    requestJson<TrackLyrics>(`/api/tracks/${encodeURIComponent(trackId)}/lyrics`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  deleteTrackLyrics: (trackId: string) =>
    requestJson<void>(`/api/tracks/${encodeURIComponent(trackId)}/lyrics`, {
      method: "DELETE",
    }),

  updateTrackLyricsOffset: (trackId: string, lyricsOffsetMs: number) =>
    requestJson<TrackLyrics>(
      `/api/tracks/${encodeURIComponent(trackId)}/lyrics/offset`,
      {
        method: "PATCH",
        body: JSON.stringify({ lyrics_offset_ms: lyricsOffsetMs }),
      }
    ),

  getTrackAnalysis: (trackId: string, mode?: ChordMode) => {
    const qs = mode ? `?mode=${encodeURIComponent(mode)}` : "";
    return requestJson<TrackAnalysis>(
      `/api/tracks/${encodeURIComponent(trackId)}/analysis${qs}`
    );
  },

  switchChordMode: (trackId: string, mode: ChordMode) =>
    requestJson<TrackAnalysis>(
      `/api/tracks/${encodeURIComponent(trackId)}/analysis/mode?mode=${encodeURIComponent(mode)}`,
      { method: "PATCH" }
    ),

  startChordAnalysis: (
    trackId: string,
    options?: { mode?: ChordMode; force?: boolean } | boolean
  ) => {
    const mode: ChordMode =
      typeof options === "object" && options?.mode ? options.mode : "normal";
    const force =
      typeof options === "boolean" ? options : Boolean(options?.force);
    const params = new URLSearchParams();
    params.set("mode", mode);
    if (force) params.set("force", "true");
    return requestJson<AnalysisJobResponse>(
      `/api/tracks/${encodeURIComponent(trackId)}/analyze-chords?${params.toString()}`,
      { method: "POST" }
    );
  },

  cancelChordAnalysis: (trackId: string, mode?: ChordMode) => {
    const params = new URLSearchParams();
    if (mode) params.set("mode", mode);
    const qs = params.toString();
    return requestJson<{
      status: string;
      track_id: string;
      canceled_jobs: string[];
      message: string;
    }>(
      `/api/tracks/${encodeURIComponent(trackId)}/cancel-analysis${qs ? `?${qs}` : ""}`,
      { method: "POST" }
    );
  },

  prepareTransposedAudio: (trackId: string, semitones: number) =>
    requestJson<TransposeResponse>(
      `/api/tracks/${encodeURIComponent(trackId)}/transpose`,
      {
        method: "POST",
        body: JSON.stringify({ semitones: Math.max(-12, Math.min(12, Math.round(semitones))) }),
      }
    ),

  startLyricsTranscription: (
    trackId: string,
    payload?: {
      model_size?: string;
      language?: string;
      reference_lyrics?: string | null;
      strict_reference?: boolean;
      engine?: LyricsEngine;
    }
  ) =>
    requestJson<AnalysisJobResponse>(
      `/api/tracks/${encodeURIComponent(trackId)}/transcribe-lyrics`,
      {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      }
    ),

  updateLyricsTextOnly: (
    trackId: string,
    payload: { text?: string; lines?: string[] } | string
  ) =>
    requestJson<TrackLyrics>(
      `/api/tracks/${encodeURIComponent(trackId)}/lyrics/text`,
      {
        method: "PATCH",
        body: JSON.stringify(
          typeof payload === "string" ? { text: payload } : payload
        ),
      }
    ),

  getTrack: (trackId: string) =>
    requestJson<Track>(`/api/tracks/${encodeURIComponent(trackId)}`),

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

  updateTrack: (
    trackId: string,
    payload: { title?: string; artist?: string; album?: string; genre?: string }
  ) =>
    requestJson<Track>(`/api/tracks/${encodeURIComponent(trackId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteTrack: (trackId: string) =>
    requestJson<void>(`/api/tracks/${encodeURIComponent(trackId)}`, {
      method: "DELETE",
    }),

  listPlaylists: () => requestJson<Playlist[]>("/api/playlists"),

  getPlaylistDetail: (playlistId: string) =>
    requestJson<PlaylistDetail>(`/api/playlists/${encodeURIComponent(playlistId)}`),

  createPlaylist: (name: string, description = "") =>
    requestJson<Playlist>("/api/playlists", {
      method: "POST",
      body: JSON.stringify({ name, description }),
    }),

  updatePlaylist: (
    playlistId: string,
    payload: { name?: string; description?: string }
  ) =>
    requestJson<Playlist>(`/api/playlists/${encodeURIComponent(playlistId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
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
    requestJson<{ status: string; added_count?: number; skipped_count?: number }>(
      `/api/playlists/${encodeURIComponent(playlistId)}/tracks`,
      {
        method: "POST",
        body: JSON.stringify({ track_id: trackId }),
      }
    ),

  addTracksToPlaylist: (playlistId: string, trackIds: string[]) =>
    requestJson<{ status: string; added_count: number; skipped_count: number }>(
      `/api/playlists/${encodeURIComponent(playlistId)}/tracks`,
      {
        method: "POST",
        body: JSON.stringify({ track_ids: trackIds }),
      }
    ),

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

  startDownload: (url: string) =>
    requestJson<DownloadCreateResponse>("/api/downloads", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),

  listJobs: () => requestJson<Job[]>("/api/jobs"),

  getJob: (jobId: string) =>
    requestJson<Job>(`/api/jobs/${encodeURIComponent(jobId)}`),

  clearFinishedJobs: () =>
    requestJson<{ deleted: number }>("/api/jobs/finished", {
      method: "DELETE",
    }),

  deleteJob: (jobId: string) =>
    requestJson<void>(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
    }),

  cancelJob: (jobId: string) =>
    requestJson<Job>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
    }),

  retryJob: (jobId: string) =>
    requestJson<Job>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: "POST",
    }),

  getStorageCache: () => requestJson<CacheStats>("/api/storage/cache"),

  clearStorageCache: () =>
    requestJson<CacheClearResponse>("/api/storage/cache/clear", {
      method: "POST",
    }),

  clearSavedMixerStems: () =>
    requestJson<MixerStemsClearResponse>("/api/storage/mixer-stems/clear", {
      method: "POST",
    }),

  releaseTransposedCache: (params?: { trackId?: string; keepSemitones?: number }) => {
    const search = new URLSearchParams();
    if (params?.trackId) search.set("track_id", params.trackId);
    if (typeof params?.keepSemitones === "number") {
      search.set(
        "keep_semitones",
        String(Math.max(-12, Math.min(12, Math.round(params.keepSemitones))))
      );
    }
    const qs = search.toString();
    return requestJson<CacheClearResponse>(
      `/api/cache/transposed${qs ? `?${qs}` : ""}`,
      { method: "DELETE" }
    );
  },

  // Phase 4: 6-Stem Separation & Selective Stem Download
  getTrackStems: (trackId: string) =>
    requestJson<TrackStems>(
      `/api/tracks/${encodeURIComponent(trackId)}/stems`
    ),

  startStemSeparation: (
    trackId: string,
    options?: { quality?: StemSeparationQuality; force?: boolean } | boolean
  ) => {
    const quality: StemSeparationQuality =
      typeof options === "object" && options?.quality === "fast"
        ? "fast"
        : "clean";
    const force =
      typeof options === "boolean" ? options : Boolean(options?.force);
    const params = new URLSearchParams();
    params.set("quality", quality);
    if (force) params.set("force", "true");
    return requestJson<AnalysisJobResponse>(
      `/api/tracks/${encodeURIComponent(trackId)}/stems/separate?${params.toString()}`,
      {
        method: "POST",
        body: JSON.stringify({ quality, force }),
      }
    );
  },

  deleteTrackStems: (trackId: string) =>
    requestJson<CacheClearResponse>(
      `/api/tracks/${encodeURIComponent(trackId)}/stems`,
      { method: "DELETE" }
    ),

  downloadSelectedStems: async (
    trackId: string,
    payload: {
      stems: StemName[];
      mode: "separate" | "merged";
      format: "mp3" | "wav";
    }
  ): Promise<{ blob: Blob; filename: string }> => {
    const response = await fetch(
      `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(trackId)}/stems/download`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    if (!response.ok) {
      throw new Error(await parseError(response));
    }
    const blob = await response.blob();
    const disp = response.headers.get("Content-Disposition") ?? "";
    const match =
      disp.match(/filename\*=UTF-8''([^;]+)/i) ??
      disp.match(/filename="?([^";]+)"?/i);
    const filename = match?.[1]
      ? decodeURIComponent(match[1])
      : payload.stems.length > 1 && payload.mode === "separate"
        ? "Selected Stems.zip"
        : `Custom Mix.${payload.format}`;
    return { blob, filename };
  },

  // Phase 4: On-Demand Instrument Sheet Music (.musicxml & .mid)
  listTrackSheets: (trackId: string) =>
    requestJson<TrackSheetsList>(
      `/api/tracks/${encodeURIComponent(trackId)}/sheets`
    ),

  generateTrackSheet: (
    trackId: string,
    payload: { instrument: SheetInstrument; force?: boolean }
  ) =>
    requestJson<AnalysisJobResponse>(
      `/api/tracks/${encodeURIComponent(trackId)}/sheets/generate`,
      {
        method: "POST",
        body: JSON.stringify({
          instrument: payload.instrument,
          force: Boolean(payload.force),
        }),
      }
    ),

  fetchSheetMusicXml: async (
    trackId: string,
    instrument: SheetInstrument
  ): Promise<string> => {
    const response = await fetch(
      `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(trackId)}/sheets/${encodeURIComponent(instrument)}/musicxml`
    );
    if (!response.ok) {
      throw new Error(await parseError(response));
    }
    return await response.text();
  },

  getSheetMusicXmlDownloadUrl: (trackId: string, instrument: SheetInstrument) =>
    `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(trackId)}/sheets/${encodeURIComponent(instrument)}/musicxml?download=true`,

  getSheetMidiDownloadUrl: (trackId: string, instrument: SheetInstrument) =>
    `${getApiBaseUrl()}/api/tracks/${encodeURIComponent(trackId)}/sheets/${encodeURIComponent(instrument)}/midi`,

  deleteTrackSheet: (trackId: string, instrument: SheetInstrument) =>
    requestJson<void>(
      `/api/tracks/${encodeURIComponent(trackId)}/sheets/${encodeURIComponent(instrument)}`,
      { method: "DELETE" }
    ),

  // v1.0.2: Library maintenance utilities
  cleanLibraryTitles: (includeManual = false) =>
    requestJson<CleanTitlesResponse>(
      `/api/library/clean-titles${includeManual ? "?include_manual=true" : ""}`,
      { method: "POST" }
    ),

  listLibraryDuplicates: () =>
    requestJson<DuplicatesListResponse>("/api/library/duplicates"),

  deduplicateLibrary: () =>
    requestJson<DeduplicateResponse>("/api/library/deduplicate", {
      method: "POST",
    }),

  getLocalSyncConfig: () =>
    requestJson<LocalSyncConfig>("/api/sync/local-config"),

  regenerateSyncToken: () =>
    requestJson<LocalSyncConfig>("/api/sync/regenerate-token", {
      method: "POST",
    }),
};
