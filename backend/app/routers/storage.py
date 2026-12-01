"""
StudioFlow — Safe Temporary Audio Cache & Storage Management Endpoints.
"""

from typing import Optional

from fastapi import APIRouter, Query

from app.schemas import CacheClearResponse, CacheStatsResponse, MixerStemsClearResponse
from app.services.cache_manager import (
    clear_all_mixer_stems,
    clear_all_temp_cache,
    get_cache_stats,
    release_transposed_cache,
)

router = APIRouter(tags=["Storage & Cache"])


@router.get("/storage/cache", response_model=CacheStatsResponse)
def get_audio_cache_stats() -> CacheStatsResponse:
    stats = get_cache_stats()
    return CacheStatsResponse(**stats)


@router.post("/storage/cache/clear", response_model=CacheClearResponse)
def clear_audio_cache() -> CacheClearResponse:
    result = clear_all_temp_cache(include_active=False)
    return CacheClearResponse(**result)


@router.post("/storage/mixer-stems/clear", response_model=MixerStemsClearResponse)
def clear_saved_mixer_stems() -> MixerStemsClearResponse:
    result = clear_all_mixer_stems()
    return MixerStemsClearResponse(**result)


@router.delete("/cache/transposed", response_model=CacheClearResponse)
def delete_transposed_cache(
    track_id: Optional[str] = Query(default=None),
    keep_semitones: Optional[int] = Query(default=None, ge=-12, le=12),
) -> CacheClearResponse:
    result = release_transposed_cache(track_id=track_id, keep_semitones=keep_semitones)
    return CacheClearResponse(**result)


@router.post("/cache/transposed/release", response_model=CacheClearResponse)
def beacon_release_transposed_cache(
    track_id: Optional[str] = Query(default=None),
    keep_semitones: Optional[int] = Query(default=None, ge=-12, le=12),
) -> CacheClearResponse:
    """POST alias so browser `navigator.sendBeacon()` can release session cache on tab close."""
    result = release_transposed_cache(track_id=track_id, keep_semitones=keep_semitones)
    return CacheClearResponse(**result)
