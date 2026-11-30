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
    created_at: str


class TrackUpdateRequest(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=255)
    artist: Optional[str] = Field(default=None, max_length=255)
    album: Optional[str] = Field(default=None, max_length=255)


class UploadResponse(BaseModel):
    uploaded: list[TrackResponse]
    errors: list[dict[str, str]] = Field(default_factory=list)


class PlaylistCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)


class PlaylistUpdateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)


class PlaylistResponse(BaseModel):
    id: str
    name: str
    track_count: int
    created_at: str


class PlaylistAddTrackRequest(BaseModel):
    track_id: str


class PlaylistReorderRequest(BaseModel):
    track_ids: list[str]


class JobResponse(BaseModel):
    id: str
    track_id: Optional[str] = None
    job_type: str
    status: str
    progress: int
    message: Optional[str] = None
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
