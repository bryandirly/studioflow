import type {
  ChordSegment,
  KeySegment,
  TrackLyrics,
} from "@/types/studioflow";

export interface MobileChordAnalysis {
  mode: "normal" | "detailed";
  bpm: number | null;
  time_signature: string | null;
  estimated_key: string | null;
  key_segments: KeySegment[];
  chords: ChordSegment[];
  chord_engine?: string | null;
  analyzed_at?: string | null;
}

export interface MobileTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration_sec: number;
  source_type: string;
  bpm: number | null;
  time_signature: string | null;
  detected_language: string | null;
  is_liked: boolean;
  genre: string | null;
  active_chord_mode: string;
  created_at: string;
  updated_at: string;
  audio_ext: string;
  audio_mime: string;
  audio_size_bytes: number;
  has_cover: boolean;
  lyrics: TrackLyrics | null;
  analyses: Record<string, MobileChordAnalysis>;
  // Local phone download state (never pushed back to laptop)
  local_audio_path?: string | null;
  local_cover_path?: string | null;
  downloaded_size_bytes?: number;
  is_downloaded?: boolean;
}

export interface MobilePlaylist {
  id: string;
  name: string;
  description: string;
  track_ids: string[];
  created_at: string;
  updated_at: string;
}

export interface MobileLibraryState {
  version: number;
  last_synced_at: string | null;
  server_name: string | null;
  tracks: MobileTrack[];
  playlists: MobilePlaylist[];
}

export interface PairingConfig {
  host: string;
  token: string;
  serverName?: string | null;
  pairedAt: string;
}

export interface SyncManifestTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration_sec: number;
  source_type: string;
  bpm: number | null;
  time_signature: string | null;
  detected_language: string | null;
  is_liked: boolean;
  genre: string | null;
  active_chord_mode: string;
  created_at: string;
  updated_at: string;
  audio_ext: string;
  audio_mime: string;
  audio_size_bytes: number;
  has_cover: boolean;
  lyrics: TrackLyrics | null;
  analyses: Record<string, MobileChordAnalysis>;
}

export interface SyncManifestResponse {
  app: string;
  version: string;
  server_name: string;
  server_time: string;
  full_sync: boolean;
  total_track_count: number;
  total_audio_bytes: number;
  all_track_ids: string[];
  tracks: SyncManifestTrack[];
  playlists: MobilePlaylist[];
  deleted_track_ids: string[];
  deleted_playlist_ids: string[];
}

export interface DeltaSyncPreview {
  manifest: SyncManifestResponse;
  newTracksCount: number;
  updatedMetadataCount: number;
  deletedTracksCount: number;
  tracksNeedingAudio: SyncManifestTrack[];
  downloadBytes: number;
}

export interface SyncProgressState {
  running: boolean;
  phase: "idle" | "manifest" | "downloading" | "finalizing" | "done" | "error";
  completedCount: number;
  totalCount: number;
  currentTrackTitle: string;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}
