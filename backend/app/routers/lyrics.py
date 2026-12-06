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
        raw_edited = [ln.strip() for ln in payload.lines if ln and ln.strip()]
    else:
        raw_edited = parse_editable_reference_lines(payload.text)

    if not raw_edited:
        raise HTTPException(status_code=400, detail="Edited lyrics cannot be empty.")

    from app.services.lyrics_align import classify_marker_line

    if existing.has_synced:
        if len(raw_edited) != len(existing.lines):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Line count changed ({len(existing.lines)} → {len(raw_edited)} lines). "
                    'Click "Re-sync with AI" so timestamps realign cleanly to your edits.'
                ),
            )
        lrc_lines: list[str] = []
        plain_out: list[str] = []
        segments_list: list[dict[str, object]] = []
        for orig_line, new_raw in zip(existing.lines, raw_edited):
            st = float(orig_line.start_time or 0.0)
            kind, lbl = classify_marker_line(new_raw)
            is_inst = (kind == "instrumental") or bool(orig_line.is_instrumental and kind == "instrumental")
            if is_inst:
                clean_lbl = lbl or orig_line.section_label or "Instrumental"
                display_text = f"♪ {clean_lbl}"
                sec_lbl: Optional[str] = clean_lbl
            else:
                display_text = new_raw
                sec_lbl = orig_line.section_label
            lrc_lines.append(f"{_format_lrc_ts(st)} {display_text}")
            plain_out.append(display_text)
            seg_item: dict[str, object] = {
                "start_time": round(st, 3),
                "text": display_text,
                "is_instrumental": is_inst,
            }
            if orig_line.end_time is not None:
                seg_item["end_time"] = round(float(orig_line.end_time), 3)
            if sec_lbl:
                seg_item["section_label"] = sec_lbl
            # Preserve per-syllable timing on unchanged lines cleanly
            if not is_inst and orig_line.syllables and display_text == orig_line.text:
                seg_item["syllables"] = [s.model_dump() for s in orig_line.syllables]
            segments_list.append(seg_item)

        return save_track_lyrics_db(
            track_id,
            synced_lyrics="\n".join(lrc_lines),
            plain_lyrics="\n".join(plain_out),
            segments_json=json.dumps(segments_list, ensure_ascii=False),
            lyrics_source="manual" if existing.lyrics_source == "online" else existing.lyrics_source,
            lyrics_offset_ms=existing.lyrics_offset_ms,
            detected_language=existing.detected_language,
        )

    # Plain unsynced lyrics update
    return save_track_lyrics_db(
        track_id,
        synced_lyrics=None,
        plain_lyrics="\n".join(raw_edited),
        segments_json=None,
        lyrics_source="manual",
        lyrics_offset_ms=existing.lyrics_offset_ms,
        detected_language=existing.detected_language,
    )
