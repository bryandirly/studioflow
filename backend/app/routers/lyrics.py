from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Response

from app.database import db_session
from app.schemas import (
    LyricsSearchResponse,
    TrackLyricsOffsetRequest,
    TrackLyricsResponse,
    TrackLyricsSaveRequest,
)
from app.services.lyrics import (
    delete_track_lyrics_db,
    get_track_lyrics_db,
    save_track_lyrics_db,
    search_lrclib_async,
    update_track_lyrics_offset_db,
)

router = APIRouter(tags=["Lyrics"])


def _ensure_track_exists(track_id: str) -> None:
    with db_session() as conn:
        row = conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")


@router.get("/lyrics/search", response_model=LyricsSearchResponse)
async def search_online_lyrics(
    q: Optional[str] = Query(default=None, description="Free-text song title / artist search query"),
    track_name: Optional[str] = Query(default=None, description="Track title"),
    artist_name: Optional[str] = Query(default=None, description="Artist name"),
    duration: Optional[float] = Query(default=None, description="Optional target duration in seconds"),
) -> LyricsSearchResponse:
    return await search_lrclib_async(
        q=q,
        track_name=track_name,
        artist_name=artist_name,
        target_duration=duration,
    )


@router.get("/tracks/{track_id}/lyrics", response_model=TrackLyricsResponse)
def get_track_lyrics(track_id: str) -> TrackLyricsResponse:
    _ensure_track_exists(track_id)
    record = get_track_lyrics_db(track_id)
    if record is None:
        raise HTTPException(status_code=404, detail="No lyrics saved for this track.")
    return record


@router.put("/tracks/{track_id}/lyrics", response_model=TrackLyricsResponse)
def save_track_lyrics(track_id: str, payload: TrackLyricsSaveRequest) -> TrackLyricsResponse:
    _ensure_track_exists(track_id)
    synced = (payload.synced_lyrics or "").strip() or None
    plain = (payload.plain_lyrics or "").strip() or None
    if not synced and not plain:
        raise HTTPException(
            status_code=400,
            detail="Provide synced or plain lyrics content to save.",
        )
    return save_track_lyrics_db(
        track_id,
        synced_lyrics=synced,
        plain_lyrics=plain,
        lyrics_source=payload.lyrics_source,
        lyrics_offset_ms=payload.lyrics_offset_ms,
    )


@router.delete("/tracks/{track_id}/lyrics", status_code=204)
def delete_track_lyrics(track_id: str) -> Response:
    _ensure_track_exists(track_id)
    delete_track_lyrics_db(track_id)
    return Response(status_code=204)


@router.patch("/tracks/{track_id}/lyrics/offset", response_model=TrackLyricsResponse)
def update_track_lyrics_offset(
    track_id: str,
    payload: TrackLyricsOffsetRequest,
) -> TrackLyricsResponse:
    _ensure_track_exists(track_id)
    updated = update_track_lyrics_offset_db(track_id, payload.lyrics_offset_ms)
    if updated is None:
        raise HTTPException(
            status_code=404,
            detail="No lyrics saved for this track yet. Save lyrics before adjusting sync offset.",
        )
    return updated
