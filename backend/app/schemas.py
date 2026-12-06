from typing import Optional
from pydantic import BaseModel, Field


class TrackResponse(BaseModel):
    id: str
    title: str
    artist: str
    album: str
    duration_sec: float
    file_path: str
    cover_url: Optional[str] = None
    stream_url: str
    source_type: str
    source_url: Optional[str] = None
    bpm: Optional[float] = None
    time_signature: Optional[str] = None
    detected_language: Optional[str] = None
    is_liked: bool = False
    liked_at: Optional[str] = None
    genre: Optional[str] = None
    genre_confidence: Optional[float] = None
    genre_source: Optional[str] = None
    active_chord_mode: str = "normal"
    created_at: str


class TrackUpdateRequest(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=255)
    artist: Optional[str] = Field(default=None, max_length=255)
    album: Optional[str] = Field(default=None, max_length=255)
    genre: Optional[str] = Field(default=None, max_length=100)


class TrackLikeRequest(BaseModel):
    is_liked: Optional[bool] = None


class TrackLikeResponse(BaseModel):
    id: str
    is_liked: bool
    liked_at: Optional[str] = None


class TrackPeaksResponse(BaseModel):
    track_id: str
    peaks: list[float]
    duration_sec: float
    sample_count: int
    cached: bool = True


class UploadResponse(BaseModel):
    uploaded: list[TrackResponse]
    errors: list[dict[str, str]] = Field(default_factory=list)
    skipped_duplicates: list[dict[str, str]] = Field(default_factory=list)


class PlaylistCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = Field(default="", max_length=500)


class PlaylistUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    description: Optional[str] = Field(default=None, max_length=500)


class PlaylistResponse(BaseModel):
    id: str
    name: str
    description: str = ""
    track_count: int
    total_duration_sec: float = 0.0
    cover_urls: list[str] = Field(default_factory=list)
    created_at: str
    updated_at: Optional[str] = None


class PlaylistDetailResponse(PlaylistResponse):
    tracks: list[TrackResponse] = Field(default_factory=list)


class PlaylistAddTrackRequest(BaseModel):
    track_id: Optional[str] = None
    track_ids: Optional[list[str]] = None


class PlaylistReorderRequest(BaseModel):
    track_ids: list[str]


class DownloadCreateRequest(BaseModel):
    url: str = Field(..., min_length=5, max_length=2048)


class DownloadCreateResponse(BaseModel):
    job_id: str
    source: str
    kind: str
    status: str
    message: str


class JobResponse(BaseModel):
    id: str
    track_id: Optional[str] = None
    job_type: str
    status: str
    progress: int
    task_label: Optional[str] = None
    target_title: Optional[str] = None
    message: Optional[str] = None
    error_message: Optional[str] = None
    can_retry: bool = False
    created_at: str
    updated_at: str


class BinaryStatus(BaseModel):
    available: bool
    path: Optional[str] = None
    required_in_current_phase: bool = False
    message: str


class HardwareStatus(BaseModel):
    cuda_available: bool
    device: str
    gpu_name: Optional[str] = None
    note: str


class HealthResponse(BaseModel):
    status: str
    phase: int
    storage_ready: bool
    storage_path: str
    hardware: HardwareStatus
    binaries: dict[str, BinaryStatus]


class LyricSyllableResponse(BaseModel):
    text: str
    start: float
    end: float
    word_index: int = 0
    space_after: bool = False


class LyricLineResponse(BaseModel):
    start_time: Optional[float] = None
    end_time: Optional[float] = None
    text: str
    romanized: Optional[str] = None
    is_instrumental: bool = False
    section_label: Optional[str] = None
    syllables: Optional[list[LyricSyllableResponse]] = None


class LyricsSearchCandidate(BaseModel):
    id: int
    track_name: str
    artist_name: str
    album_name: str = ""
    duration: Optional[float] = None
    has_synced: bool
    synced_lyrics: Optional[str] = None
    plain_lyrics: Optional[str] = None
    preview: list[str] = Field(default_factory=list)


class LyricsSearchResponse(BaseModel):
    results: list[LyricsSearchCandidate] = Field(default_factory=list)
    offline: bool = False
    message: Optional[str] = None


class TrackLyricsResponse(BaseModel):
    track_id: str
    synced_lyrics: Optional[str] = None
    plain_lyrics: Optional[str] = None
    has_synced: bool = False
    lines: list[LyricLineResponse] = Field(default_factory=list)
    lyrics_source: str = "online"
    lyrics_offset_ms: int = 0
    detected_language: Optional[str] = None
    updated_at: str


class TrackLyricsSaveRequest(BaseModel):
    synced_lyrics: Optional[str] = None
    plain_lyrics: Optional[str] = None
    lyrics_source: str = Field(default="online", pattern="^(online|ai|ai_guided|manual)$")
    lyrics_offset_ms: int = Field(default=0, ge=-30000, le=30000)


class TrackLyricsOffsetRequest(BaseModel):
    lyrics_offset_ms: int = Field(..., ge=-30000, le=30000)


class TrackLyricsTextSaveRequest(BaseModel):
    lines: Optional[list[str]] = None
    text: Optional[str] = Field(default=None, max_length=60000)


class ArtistSummary(BaseModel):
    key: str
    name: str
    track_count: int
    total_duration_sec: float
    cover_url: Optional[str] = None


class GenreSummary(BaseModel):
    id: Optional[str] = None
    name: str
    track_count: int
    total_duration_sec: float
    cover_url: Optional[str] = None
    is_curated: bool = True


class GenreCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)


class GenreRenameRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)


class GenreRenameResponse(BaseModel):
    genre: GenreSummary
    previous_name: str
    updated_tracks: int = 0


class GenreDeleteResponse(BaseModel):
    deleted: bool = True
    id: str
    name: str
    cleared_tracks: int = 0
    reassigned_to: Optional[str] = None


class GenresListResponse(BaseModel):
    genres: list[GenreSummary] = Field(default_factory=list)
    manual_correction_count: int = 0
    learned_genres_count: int = 0
    ai_classified_count: int = 0
    embedded_manual_count: int = 0


class GenreClassifyResponse(BaseModel):
    track_id: str
    genre: str
    confidence: float
    source: str
    engine: str


class LibraryClassifyGenresRequest(BaseModel):
    force: bool = False
    reclassify_ai: bool = False


class ChordSegmentResponse(BaseModel):
    bar: int
    beat: int
    start_time: float
    end_time: float
    chord: str


class KeySegmentResponse(BaseModel):
    start_time: float
    end_time: float
    start_bar: int
    end_bar: int
    key: str
    confidence: float


class SingleModeAnalysisResponse(BaseModel):
    mode: str
    bpm: Optional[float] = None
    time_signature: Optional[str] = None
    estimated_key: Optional[str] = None
    key_segments: list[KeySegmentResponse] = Field(default_factory=list)
    beats: list[float] = Field(default_factory=list)
    downbeats: list[float] = Field(default_factory=list)
    chords: list[ChordSegmentResponse] = Field(default_factory=list)
    chord_engine: Optional[str] = None
    beat_engine: Optional[str] = None
    analysis_status: str = "idle"
    analysis_error: Optional[str] = None
    analyzed_at: Optional[str] = None


class TrackAnalysisResponse(BaseModel):
    track_id: str
    bpm: Optional[float] = None
    time_signature: Optional[str] = None
    estimated_key: Optional[str] = None
    key_segments: list[KeySegmentResponse] = Field(default_factory=list)
    beats: list[float] = Field(default_factory=list)
    downbeats: list[float] = Field(default_factory=list)
    chords: list[ChordSegmentResponse] = Field(default_factory=list)
    chord_mode: str = "normal"
    chord_engine: Optional[str] = None
    beat_engine: Optional[str] = None
    analysis_status: str = "idle"
    analysis_error: Optional[str] = None
    analyzed_at: Optional[str] = None
    active_mode: str = "normal"
    available_modes: list[str] = Field(default_factory=list)
    analyses: dict[str, Optional[SingleModeAnalysisResponse]] = Field(
        default_factory=lambda: {"normal": None, "detailed": None}
    )


class TransposeRequest(BaseModel):
    semitones: int = Field(..., ge=-12, le=12)


class TransposeResponse(BaseModel):
    track_id: str
    semitones: int
    stream_url: str
    cached: bool
    engine: str


class CacheStatsResponse(BaseModel):
    total_bytes: int
    total_mb: float
    transposed_bytes: int
    transposed_files: int
    stems_bytes: int
    stems_files: int
    mixer_stems_bytes: int = 0
    mixer_stems_mb: float = 0.0
    mixer_stems_tracks: int = 0
    mixer_stems_files: int = 0


class CacheClearResponse(BaseModel):
    cleared_files: int
    freed_bytes: int
    freed_mb: float


class MixerStemsClearResponse(BaseModel):
    cleared_files: int
    cleared_tracks: int
    freed_bytes: int
    freed_mb: float


class AnalysisJobCreateResponse(BaseModel):
    job_id: str
    track_id: str
    job_type: str
    status: str
    message: str


class TranscribeLyricsRequest(BaseModel):
    model_size: Optional[str] = Field(default=None, pattern="^(tiny|base|small|medium|large-v3)$")
    language: Optional[str] = Field(default=None, max_length=16)
    reference_lyrics: Optional[str] = Field(default=None, max_length=40000)
    strict_reference: bool = True
    engine: str = Field(default="studio_syllable", pattern="^(studio_syllable|classic)$")


class StemInfoResponse(BaseModel):
    name: str
    label: str
    bytes: int
    mb: float
    format: str = "flac"
    stream_url: str


class TrackStemsResponse(BaseModel):
    track_id: str
    model_name: str = "htdemucs_6s"
    separation_quality: str = "clean"
    pipeline_label: Optional[str] = None
    status: str = "idle"
    error: Optional[str] = None
    stems: list[StemInfoResponse] = Field(default_factory=list)
    total_bytes: int = 0
    total_mb: float = 0.0
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class SeparateStemsRequest(BaseModel):
    quality: str = Field(default="clean", pattern="^(clean|fast)$")
    force: bool = False


class StemDownloadRequest(BaseModel):
    stems: list[str] = Field(..., min_length=1, max_length=6)
    mode: str = Field(default="separate", pattern="^(separate|merged)$")
    format: str = Field(default="mp3", pattern="^(mp3|wav)$")


class TrackSheetItemResponse(BaseModel):
    id: str
    track_id: str
    instrument: str
    instrument_label: str
    engine: str
    clef_layout: str
    musicxml_url: str
    midi_url: str
    musicxml_bytes: int = 0
    midi_bytes: int = 0
    created_at: str


class TrackSheetsListResponse(BaseModel):
    track_id: str
    sheets: list[TrackSheetItemResponse] = Field(default_factory=list)


class GenerateSheetRequest(BaseModel):
    instrument: str = Field(..., pattern="^(piano|vocals|guitar|bass|other|full_mix)$")
    force: bool = False


class CleanTitlesResponse(BaseModel):
    updated_count: int = 0
    total_scanned: int = 0
    updated_titles: list[dict[str, str]] = Field(default_factory=list)


class DuplicateTrackItem(BaseModel):
    id: str
    title: str
    artist: str
    duration_sec: float = 0.0
    source_type: str = "upload"
    is_liked: bool = False
    created_at: str = ""


class DuplicateGroupResponse(BaseModel):
    keep: DuplicateTrackItem
    duplicates: list[DuplicateTrackItem] = Field(default_factory=list)


class DuplicatesListResponse(BaseModel):
    groups: list[DuplicateGroupResponse] = Field(default_factory=list)
    duplicate_track_count: int = 0


class DeduplicateResponse(BaseModel):
    groups_merged: int = 0
    tracks_removed: int = 0
    playlists_relinked: int = 0
    bytes_freed: int = 0
