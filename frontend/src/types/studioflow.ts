export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration_sec: number;
  file_path: string;
  cover_url: string | null;
  stream_url: string;
  source_type: "upload" | "youtube" | "spotify" | string;
  source_url: string | null;
  bpm: number | null;
  time_signature: string | null;
  detected_language: string | null;
  is_liked: boolean;
  liked_at: string | null;
  genre: string | null;
  genre_confidence: number | null;
  genre_source: "ai" | "manual" | "metadata" | string | null;
  active_chord_mode: ChordMode | string;
  created_at: string;
}

export interface UploadResponse {
  uploaded: Track[];
  errors: Array<{ filename: string; error: string }>;
  skipped_duplicates?: Array<{
    filename: string;
    existing_track_id: string;
    title: string;
    artist: string;
    reason: string;
    message: string;
  }>;
}

export interface CleanTitlesResponse {
  updated_count: number;
  total_scanned: number;
  updated_titles: Array<{
    id: string;
    old_title: string;
    new_title: string;
    old_artist: string;
    new_artist: string;
  }>;
}

export interface DuplicateTrackItem {
  id: string;
  title: string;
  artist: string;
  duration_sec: number;
  source_type: string;
  is_liked: boolean;
  created_at: string;
}

export interface DuplicateGroup {
  keep: DuplicateTrackItem;
  duplicates: DuplicateTrackItem[];
}

export interface DuplicatesListResponse {
  groups: DuplicateGroup[];
  duplicate_track_count: number;
}

export interface DeduplicateResponse {
  groups_merged: number;
  tracks_removed: number;
  playlists_relinked: number;
  bytes_freed: number;
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  track_count: number;
  total_duration_sec: number;
  cover_urls: string[];
  created_at: string;
  updated_at: string | null;
}

export interface PlaylistDetail extends Playlist {
  tracks: Track[];
}

export interface GenreSummary {
  id?: string | null;
  name: string;
  track_count: number;
  total_duration_sec: number;
  cover_url: string | null;
  is_curated: boolean;
}

export interface GenreRenameResponse {
  genre: GenreSummary;
  previous_name: string;
  updated_tracks: number;
}

export interface GenreDeleteResponse {
  deleted: boolean;
  id: string;
  name: string;
  cleared_tracks: number;
  reassigned_to: string | null;
}

export interface GenresListResponse {
  genres: GenreSummary[];
  manual_correction_count: number;
  learned_genres_count: number;
  ai_classified_count: number;
  embedded_manual_count: number;
}

export interface GenreClassifyResponse {
  track_id: string;
  genre: string;
  confidence: number;
  source: string;
  engine: string;
}

export interface TrackLikeResponse {
  id: string;
  is_liked: boolean;
  liked_at: string | null;
}

export interface TrackPeaksResponse {
  track_id: string;
  peaks: number[];
  duration_sec: number;
  sample_count: number;
  cached: boolean;
}

export type JobStatus =
  | "queued"
  | "downloading"
  | "processing"
  | "running"
  | "completed"
  | "failed"
  | "canceled";

export interface Job {
  id: string;
  track_id: string | null;
  job_type: string;
  status: JobStatus;
  progress: number;
  task_label?: string | null;
  target_title?: string | null;
  message: string | null;
  error_message?: string | null;
  can_retry?: boolean;
  created_at: string;
  updated_at: string;
}

export interface DownloadCreateResponse {
  job_id: string;
  source: "youtube" | "spotify" | string;
  kind: string;
  status: JobStatus;
  message: string;
}

export interface BinaryStatus {
  available: boolean;
  path: string | null;
  required_in_current_phase: boolean;
  message: string;
}

export interface HardwareStatus {
  cuda_available: boolean;
  device: string;
  gpu_name: string | null;
  note: string;
}

export interface HealthResponse {
  status: string;
  phase: number;
  storage_ready: boolean;
  storage_path: string;
  hardware: HardwareStatus;
  binaries: Record<string, BinaryStatus>;
}

export type RepeatMode = "off" | "all" | "one";

export interface ABLoopState {
  start: number | null;
  end: number | null;
  active: boolean;
}

export interface ToastMessage {
  id: string;
  type: "info" | "success" | "error";
  text: string;
}

export interface ArtistSummary {
  key: string;
  name: string;
  track_count: number;
  total_duration_sec: number;
  cover_url: string | null;
}

export type LyricsEngine = "studio_syllable" | "classic";

export interface LyricSyllable {
  text: string;
  start: number;
  end: number;
  word_index: number;
  space_after: boolean;
}

export interface LyricLine {
  start_time: number | null;
  end_time: number | null;
  text: string;
  romanized?: string | null;
  is_instrumental?: boolean;
  section_label?: string | null;
  syllables?: LyricSyllable[] | null;
}

export interface TrackLyrics {
  track_id: string;
  synced_lyrics: string | null;
  plain_lyrics: string | null;
  has_synced: boolean;
  lines: LyricLine[];
  lyrics_source: "online" | "ai" | "ai_guided" | "manual" | string;
  lyrics_offset_ms: number;
  detected_language: string | null;
  updated_at: string;
}

export type ChordMode = "normal" | "detailed";

export interface ChordSegment {
  bar: number;
  beat: number;
  start_time: number;
  end_time: number;
  chord: string;
}

export interface KeySegment {
  start_time: number;
  end_time: number;
  start_bar: number;
  end_bar: number;
  key: string;
  confidence: number;
}

export interface SingleModeAnalysis {
  mode: ChordMode | string;
  bpm: number | null;
  time_signature: string | null;
  estimated_key: string | null;
  key_segments: KeySegment[];
  beats: number[];
  downbeats: number[];
  chords: ChordSegment[];
  chord_engine: string | null;
  beat_engine: string | null;
  analysis_status: "idle" | "queued" | "running" | "completed" | "failed" | string;
  analysis_error: string | null;
  analyzed_at: string | null;
}

export interface TrackAnalysis {
  track_id: string;
  bpm: number | null;
  time_signature: string | null;
  estimated_key: string | null;
  key_segments: KeySegment[];
  beats: number[];
  downbeats: number[];
  chords: ChordSegment[];
  chord_mode: ChordMode | string;
  chord_engine: string | null;
  beat_engine: string | null;
  analysis_status: "idle" | "queued" | "running" | "completed" | "failed" | string;
  analysis_error: string | null;
  analyzed_at: string | null;
  active_mode?: ChordMode | string;
  available_modes?: ChordMode[];
  analyses?: {
    normal: SingleModeAnalysis | null;
    detailed: SingleModeAnalysis | null;
  };
}

export interface TransposeResponse {
  track_id: string;
  semitones: number;
  stream_url: string;
  cached: boolean;
  engine: string;
}

export interface CacheStats {
  total_bytes: number;
  total_mb: number;
  transposed_bytes: number;
  transposed_files: number;
  stems_bytes: number;
  stems_files: number;
  mixer_stems_bytes: number;
  mixer_stems_mb: number;
  mixer_stems_tracks: number;
  mixer_stems_files: number;
}

export interface CacheClearResponse {
  cleared_files: number;
  freed_bytes: number;
  freed_mb: number;
}

export interface MixerStemsClearResponse {
  cleared_files: number;
  cleared_tracks: number;
  freed_bytes: number;
  freed_mb: number;
}

export type StemName = "vocals" | "drums" | "bass" | "piano" | "guitar" | "other";

export type StemSeparationQuality = "clean" | "fast";

export interface StemInfo {
  name: StemName | string;
  label: string;
  bytes: number;
  mb: number;
  format: string;
  stream_url: string;
}

export interface TrackStems {
  track_id: string;
  model_name: string;
  separation_quality: StemSeparationQuality | string;
  pipeline_label: string | null;
  status: "idle" | "queued" | "running" | "completed" | "failed" | string;
  error: string | null;
  stems: StemInfo[];
  total_bytes: number;
  total_mb: number;
  created_at: string | null;
  updated_at: string | null;
}

export type SheetInstrument =
  | "piano"
  | "vocals"
  | "guitar"
  | "bass"
  | "other"
  | "full_mix";

export interface TrackSheetItem {
  id: string;
  track_id: string;
  instrument: SheetInstrument;
  instrument_label: string;
  engine: string;
  clef_layout: "grand_staff" | "treble" | "bass" | string;
  musicxml_url: string;
  midi_url: string;
  musicxml_bytes: number;
  midi_bytes: number;
  created_at: string;
}

export interface TrackSheetsList {
  track_id: string;
  sheets: TrackSheetItem[];
}

export interface AnalysisJobResponse {
  job_id: string;
  track_id: string;
  job_type: string;
  status: string;
  message: string;
}

export interface LyricsSearchCandidate {
  id: number;
  track_name: string;
  artist_name: string;
  album_name: string;
  duration: number | null;
  has_synced: boolean;
  synced_lyrics: string | null;
  plain_lyrics: string | null;
  preview: string[];
}

export interface LyricsSearchResponse {
  results: LyricsSearchCandidate[];
  offline: boolean;
  message: string | null;
}

export type DesktopUpdateState =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error"
  | "dev";

export interface DesktopUpdateStatus {
  state: DesktopUpdateState;
  currentVersion: string;
  availableVersion?: string | null;
  percent?: number | null;
  message?: string | null;
}

export interface DesktopInfo {
  isDesktop: boolean;
  isPackaged: boolean;
  version: string;
  apiBaseUrl: string;
  dataDir: string;
  platform: string;
  runtimeMode: string;
}

export interface SelectLibraryFolderResult {
  canceled: boolean;
  dataDir?: string;
  apiBaseUrl?: string;
  error?: string;
}

export interface LanIpCandidate {
  name: string;
  address: string;
  label?: string;
  isWifi?: boolean;
  isEthernet?: boolean;
}

export interface DesktopSyncStatus {
  active: boolean;
  mode: "lan" | "tunnel";
  status:
    | "stopped"
    | "starting"
    | "downloading_cloudflared"
    | "connecting_tunnel"
    | "active"
    | "error";
  downloadProgress?: number;
  lanUrl?: string | null;
  lanIp?: string | null;
  lanCandidates?: LanIpCandidate[];
  tunnelUrl?: string | null;
  activeBaseUrl?: string | null;
  syncPort?: number | null;
  error?: string | null;
}

export interface PairedDeviceInfo {
  name: string;
  ip: string;
  last_seen_at: string;
}

export interface LocalSyncConfig {
  sync_token: string;
  server_name: string;
  version: string;
  track_count: number;
  playlist_count: number;
  total_audio_bytes: number;
  paired_devices: PairedDeviceInfo[];
  apk_download_url: string;
}

export interface StudioFlowDesktopBridge {
  apiBaseUrl: string;
  getAppVersion: () => Promise<string>;
  getDesktopInfo: () => Promise<DesktopInfo>;
  checkForUpdates: () => Promise<DesktopUpdateStatus>;
  downloadUpdate: () => Promise<DesktopUpdateStatus>;
  installUpdate: () => Promise<void>;
  onUpdateStatus: (listener: (status: DesktopUpdateStatus) => void) => () => void;
  selectLibraryFolder: () => Promise<SelectLibraryFolderResult>;
  openExternal: (url: string) => Promise<void>;
  setFullScreen?: (flag: boolean) => Promise<boolean>;
  isFullScreen?: () => Promise<boolean>;
  onFullScreenChange?: (listener: (isFull: boolean) => void) => () => void;
  getShortcuts?: () => Promise<Record<string, string> | null>;
  saveShortcuts?: (shortcuts: Record<string, string>) => Promise<boolean>;
  getSurfaceTexture?: () => Promise<string | null>;
  saveSurfaceTexture?: (texture: string) => Promise<boolean>;
  getSyncStatus?: () => Promise<DesktopSyncStatus>;
  startSync?: (opts?: {
    mode?: "lan" | "tunnel";
    preferredLanIp?: string | null;
  }) => Promise<DesktopSyncStatus>;
  stopSync?: () => Promise<DesktopSyncStatus>;
  onSyncStatus?: (listener: (status: DesktopSyncStatus) => void) => () => void;
}

declare global {
  interface Window {
    studioflowDesktop?: StudioFlowDesktopBridge;
  }
}
