from datetime import datetime, timezone
import logging
from pathlib import Path
import sqlite3
from typing import Optional
import uuid

from fastapi import APIRouter, BackgroundTasks, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from app.config import ALLOWED_AUDIO_EXTENSIONS, AUDIO_DIR, STORAGE_DIR, resolve_storage_path
from app.database import db_session
from app.routers.artists import normalize_artist_key
from app.schemas import (
    TrackResponse,
    TrackUpdateRequest,
    TransposeRequest,
    TransposeResponse,
    UploadResponse,
)
from app.services.cache_manager import delete_track_mixer_stems, touch_transposed_file
from app.services.lyrics import auto_fetch_lyrics_for_track
from app.services.metadata import extract_audio_metadata
from app.services.streaming import build_audio_stream_response
from app.services.transpose import clear_track_caches, render_transposed_audio

router = APIRouter(prefix="/tracks", tags=["Tracks"])
logger = logging.getLogger("studioflow.tracks")


def row_to_track_response(row: sqlite3.Row) -> TrackResponse:
    track_id = row["id"]
    cover_path = row["cover_path"]
    return TrackResponse(
        id=track_id,
        title=row["title"],
        artist=row["artist"],
        album=row["album"],
        duration_sec=float(row["duration_sec"] or 0.0),
        file_path=row["file_path"],
        cover_url=f"/api/tracks/{track_id}/cover" if cover_path else None,
        stream_url=f"/api/tracks/{track_id}/stream",
        source_type=row["source_type"],
        source_url=row["source_url"],
        bpm=row["bpm"],
        time_signature=row["time_signature"],
        detected_language=row["detected_language"],
        created_at=row["created_at"],
    )


@router.get("", response_model=list[TrackResponse])
def list_tracks(
    q: Optional[str] = Query(default=None, description="Search query for title, artist, or album"),
    playlist_id: Optional[str] = Query(default=None, description="Optional playlist ID filter"),
    artist: Optional[str] = Query(default=None, description="Optional normalized artist filter"),
) -> list[TrackResponse]:
    with db_session() as conn:
        params: list[object] = []
        if playlist_id:
            query = """
                SELECT t.*
                FROM tracks t
                INNER JOIN playlist_tracks pt ON pt.track_id = t.id
                WHERE pt.playlist_id = ?
            """
            params.append(playlist_id)
            if q and q.strip():
                like = f"%{q.strip()}%"
                query += " AND (t.title LIKE ? OR t.artist LIKE ? OR t.album LIKE ?)"
                params.extend([like, like, like])
            query += " ORDER BY pt.position ASC, t.created_at DESC"
        else:
            query = "SELECT * FROM tracks"
            if q and q.strip():
                like = f"%{q.strip()}%"
                query += " WHERE title LIKE ? OR artist LIKE ? OR album LIKE ?"
                params.extend([like, like, like])
            query += " ORDER BY created_at DESC"

        rows = conn.execute(query, params).fetchall()

    if artist and artist.strip():
        target_key = normalize_artist_key(artist)
        rows = [row for row in rows if normalize_artist_key(row["artist"]) == target_key]

    return [row_to_track_response(row) for row in rows]


@router.get("/{track_id}", response_model=TrackResponse)
def get_track(track_id: str) -> TrackResponse:
    with db_session() as conn:
        row = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")
    return row_to_track_response(row)


@router.post("/upload", response_model=UploadResponse, status_code=201)
async def upload_tracks(
    background_tasks: BackgroundTasks,
    files: Optional[list[UploadFile]] = File(default=None),
    file: Optional[UploadFile] = File(default=None),
) -> UploadResponse:
    incoming: list[UploadFile] = []
    if files:
        incoming.extend(files)
    if file is not None:
        incoming.append(file)

    if not incoming:
        raise HTTPException(status_code=400, detail="No audio files were provided for upload.")

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    uploaded_tracks: list[TrackResponse] = []
    errors: list[dict[str, str]] = []

    for upload in incoming:
        original_name = upload.filename or "untitled"
        ext = Path(original_name).suffix.lower()

        if ext not in ALLOWED_AUDIO_EXTENSIONS:
            supported = ", ".join(sorted(ALLOWED_AUDIO_EXTENSIONS))
            errors.append(
                {
                    "filename": original_name,
                    "error": f"Unsupported audio format '{ext or 'none'}'. Supported formats: {supported}.",
                }
            )
            await upload.close()
            continue

        track_id = str(uuid.uuid4())
        dest_path = AUDIO_DIR / f"{track_id}{ext}"

        try:
            with dest_path.open("wb") as out_file:
                while True:
                    chunk = await upload.read(1024 * 1024)  # 1 MB chunks
                    if not chunk:
                        break
                    out_file.write(chunk)

            if dest_path.stat().st_size == 0:
                dest_path.unlink(missing_ok=True)
                errors.append({"filename": original_name, "error": "Uploaded file is empty."})
                continue

            meta = extract_audio_metadata(dest_path, original_name, track_id)
            rel_audio_path = dest_path.relative_to(STORAGE_DIR).as_posix()
            created_at = datetime.now(timezone.utc).isoformat()

            with db_session() as conn:
                conn.execute(
                    """
                    INSERT INTO tracks (
                        id, title, artist, album, duration_sec, file_path, cover_path,
                        source_type, source_url, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'upload', NULL, ?)
                    """,
                    (
                        track_id,
                        meta.title,
                        meta.artist,
                        meta.album,
                        meta.duration_sec,
                        rel_audio_path,
                        meta.cover_rel_path,
                        created_at,
                    ),
                )
                row = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()

            if row is not None:
                uploaded_tracks.append(row_to_track_response(row))
                # Best-effort non-blocking LRCLIB lyrics lookup when title & artist metadata exist
                if meta.title and meta.artist and meta.artist != "Unknown Artist":
                    background_tasks.add_task(
                        auto_fetch_lyrics_for_track,
                        track_id,
                        meta.title,
                        meta.artist,
                        meta.album,
                        meta.duration_sec,
                    )
        except Exception as exc:
            logger.exception("Failed to process uploaded file '%s'", original_name)
            dest_path.unlink(missing_ok=True)
            errors.append({"filename": original_name, "error": f"Failed to process audio file: {exc}"})
        finally:
            await upload.close()

    if not uploaded_tracks and errors:
        raise HTTPException(status_code=400, detail=errors[0]["error"])

    return UploadResponse(uploaded=uploaded_tracks, errors=errors)


@router.patch("/{track_id}", response_model=TrackResponse)
def update_track(track_id: str, payload: TrackUpdateRequest) -> TrackResponse:
    with db_session() as conn:
        existing = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Track not found.")

        new_title = payload.title.strip() if payload.title is not None else existing["title"]
        if not new_title:
            raise HTTPException(status_code=400, detail="Track title cannot be empty.")

        new_artist = (
            (payload.artist.strip() or "Unknown Artist")
            if payload.artist is not None
            else existing["artist"]
        )
        new_album = (
            (payload.album.strip() or "Unknown Album")
            if payload.album is not None
            else existing["album"]
        )

        conn.execute(
            "UPDATE tracks SET title = ?, artist = ?, album = ? WHERE id = ?",
            (new_title, new_artist, new_album, track_id),
        )
        updated = conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()

    return row_to_track_response(updated)


@router.delete("/{track_id}", status_code=204)
def delete_track(track_id: str) -> Response:
    with db_session() as conn:
        row = conn.execute("SELECT file_path, cover_path FROM tracks WHERE id = ?", (track_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Track not found.")

        file_path = row["file_path"]
        cover_path = row["cover_path"]
        conn.execute("DELETE FROM tracks WHERE id = ?", (track_id,))

    for rel_path in (file_path, cover_path):
        if rel_path:
            try:
                resolved = resolve_storage_path(rel_path)
                resolved.unlink(missing_ok=True)
            except Exception as exc:
                logger.warning("Could not delete stored file '%s': %s", rel_path, exc)

    clear_track_caches(track_id)
    try:
        delete_track_mixer_stems(track_id)
    except Exception as exc:
        logger.warning("Could not delete mixer stems for deleted track '%s': %s", track_id, exc)
    try:
        from app.config import SHEETS_DIR
        import shutil

        sheet_dir = (SHEETS_DIR / track_id).resolve()
        if sheet_dir.is_relative_to(SHEETS_DIR.resolve()) and sheet_dir.exists():
            shutil.rmtree(sheet_dir, ignore_errors=True)
    except Exception as exc:
        logger.warning("Could not delete sheets for deleted track '%s': %s", track_id, exc)
    return Response(status_code=204)


@router.api_route("/{track_id}/stream", methods=["GET", "HEAD"])
def stream_track(track_id: str, request: Request) -> Response:
    with db_session() as conn:
        row = conn.execute("SELECT file_path FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")

    audio_path = resolve_storage_path(row["file_path"])
    return build_audio_stream_response(audio_path, request)


@router.post("/{track_id}/transpose", response_model=TransposeResponse)
async def transpose_track(track_id: str, payload: TransposeRequest) -> TransposeResponse:
    with db_session() as conn:
        row = conn.execute("SELECT file_path FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")

    semitones = int(payload.semitones)
    if semitones == 0:
        return TransposeResponse(
            track_id=track_id,
            semitones=0,
            stream_url=f"/api/tracks/{track_id}/stream",
            cached=True,
            engine="original",
        )

    source_path = resolve_storage_path(row["file_path"])
    try:
        _, was_cached, engine = await run_in_threadpool(
            render_transposed_audio,
            track_id,
            source_path,
            semitones,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Transpose failed for track=%s (%+d st)", track_id, semitones)
        raise HTTPException(status_code=500, detail=f"Pitch transpose failed: {exc}") from exc

    return TransposeResponse(
        track_id=track_id,
        semitones=semitones,
        stream_url=f"/api/tracks/{track_id}/transposed/{semitones}",
        cached=was_cached,
        engine=engine,
    )


@router.api_route("/{track_id}/transposed/{semitones}", methods=["GET", "HEAD"])
async def stream_transposed_track(
    track_id: str,
    semitones: int,
    request: Request,
) -> Response:
    if semitones < -12 or semitones > 12:
        raise HTTPException(status_code=400, detail="Semitones must be between -12 and +12.")

    with db_session() as conn:
        row = conn.execute("SELECT file_path FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")

    source_path = resolve_storage_path(row["file_path"])
    if semitones == 0:
        return build_audio_stream_response(source_path, request)

    try:
        out_path, _, _ = await run_in_threadpool(
            render_transposed_audio,
            track_id,
            source_path,
            semitones,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Transposed stream render failed for track=%s (%+d st)", track_id, semitones)
        raise HTTPException(status_code=500, detail=f"Pitch transpose failed: {exc}") from exc

    touch_transposed_file(out_path)
    return build_audio_stream_response(out_path, request)


@router.get("/{track_id}/cover")
def get_track_cover(track_id: str) -> FileResponse:
    with db_session() as conn:
        row = conn.execute("SELECT cover_path FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if row is None or not row["cover_path"]:
        raise HTTPException(status_code=404, detail="Cover art not available for this track.")

    cover_path = resolve_storage_path(row["cover_path"])
    if not cover_path.exists():
        raise HTTPException(status_code=404, detail="Cover art file not found on disk.")

    return FileResponse(
        path=str(cover_path),
        headers={"Cache-Control": "public, max-age=86400"},
    )
