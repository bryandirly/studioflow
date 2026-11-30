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
  created_at: string;
}

export interface UploadResponse {
  uploaded: Track[];
  errors: Array<{ filename: string; error: string }>;
}

export interface Playlist {
  id: string;
  name: string;
  track_count: number;
  created_at: string;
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
