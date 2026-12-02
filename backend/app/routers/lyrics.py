import json
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Response

from app.database import db_session
from app.schemas import (
    LyricsSearchResponse,
    TrackLyricsOffsetRequest,
    TrackLyricsResponse,
    TrackLyricsSaveRequest,
    TrackLyricsTextSaveRequest,
)
from app.services.lyrics import (
    delete_track_lyrics_db,
    get_track_lyrics_db,
    save_track_lyrics_db,
    search_lrclib_async,
    update_track_lyrics_offset_db,
)
from app.services.lyrics_align import parse_editable_reference_lines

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


def _format_lrc_ts(seconds: float) -> str:
    sec = max(0.0, float(seconds))
    mins = int(sec // 60)
    rem = sec - mins * 60
    return f"[{mins:02d}:{rem:05.2f}]"


@router.patch("/tracks/{track_id}/lyrics/text", response_model=TrackLyricsResponse)
def update_track_lyrics_text_only(
    track_id: str,
    payload: TrackLyricsTextSaveRequest,
) -> TrackLyricsResponse:
    """Instant (<50ms) typo/wording update preserving existing synced timestamps and regenerating romanization."""
    _ensure_track_exists(track_id)
    existing = get_track_lyrics_db(track_id)
    if existing is None or not existing.lines:
        raise HTTPException(
            status_code=404,
            detail="No saved lyrics exist for this track yet. Use Re-sync with AI to detect lyrics first.",
        )

    if payload.lines is not None:
        edited_lines = [ln.strip() for ln in payload.lines if ln and ln.strip()]
    else:
        edited_lines = parse_editable_reference_lines(payload.text)

    if not edited_lines:
        raise HTTPException(status_code=400, detail="Edited lyrics cannot be empty.")

    if existing.has_synced:
        if len(edited_lines) != len(existing.lines):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Line count changed ({len(existing.lines)} → {len(edited_lines)} lines). "
                    'Click "Re-sync with AI" so timestamps realign cleanly to your edits.'
                ),
            )
        lrc_lines: list[str] = []
        segments_list: list[dict[str, object]] = []
        for orig_line, new_text in zip(existing.lines, edited_lines):
            st = float(orig_line.start_time or 0.0)
            lrc_lines.append(f"{_format_lrc_ts(st)} {new_text}")
            seg_item: dict[str, object] = {"start_time": round(st, 3), "text": new_text}
            if orig_line.end_time is not None:
                seg_item["end_time"] = round(float(orig_line.end_time), 3)
            segments_list.append(seg_item)

        return save_track_lyrics_db(
            track_id,
            synced_lyrics="\n".join(lrc_lines),
            plain_lyrics="\n".join(edited_lines),
            segments_json=json.dumps(segments_list, ensure_ascii=False),
            lyrics_source="manual" if existing.lyrics_source == "online" else existing.lyrics_source,
            lyrics_offset_ms=existing.lyrics_offset_ms,
            detected_language=existing.detected_language,
        )

    # Plain unsynced lyrics update
    return save_track_lyrics_db(
        track_id,
        synced_lyrics=None,
        plain_lyrics="\n".join(edited_lines),
        segments_json=None,
        lyrics_source="manual",
        lyrics_offset_ms=existing.lyrics_offset_ms,
        detected_language=existing.detected_language,
    )
