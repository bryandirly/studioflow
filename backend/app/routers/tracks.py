from datetime import datetime, timezone
import hashlib
import logging
from pathlib import Path
import sqlite3
from typing import Optional
import uuid

from fastapi import APIRouter, BackgroundTasks, Body, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse

from app.config import ALLOWED_AUDIO_EXTENSIONS, AUDIO_DIR, STORAGE_DIR, resolve_storage_path
from app.database import db_session
from app.schemas import (
    TrackLikeRequest,
    TrackLikeResponse,
    TrackPeaksResponse,
    TrackResponse,
    TrackUpdateRequest,
    TransposeRequest,
    TransposeResponse,
    UploadResponse,
)
from app.services.artist_parser import artist_matches
from app.services.cache_manager import (
    delete_track_mixer_stems,
    delete_track_peaks,
    touch_transposed_file,
)
from app.services.dedup_service import compute_canonical_key, find_existing_duplicate
from app.services.genre_service import (
    auto_classify_genre_background,
    ensure_track_embedding_background,
    ensure_user_genre_exists,
)
from app.services.lyrics import auto_fetch_lyrics_for_track
from app.services.metadata import extract_audio_metadata
from app.services.peaks import get_or_generate_peaks
from app.services.streaming import build_audio_stream_response
from app.services.title_cleaner import clean_track_metadata
from app.services.transpose import clear_track_caches, render_transposed_audio

router = APIRouter(prefix="/tracks", tags=["Tracks"])
logger = logging.getLogger("studioflow.tracks")

# Explicit slim column projections — NEVER select or serialize `audio_embedding` BLOBs
_TRACK_PUBLIC_FIELDS: tuple[str, ...] = (
    "id",
    "title",
    "artist",
    "album",
    "duration_sec",
    "file_path",
    "cover_path",
    "source_type",
    "source_url",
    "bpm",
    "time_signature",
    "detected_language",
    "is_liked",
    "liked_at",
    "genre",
    "genre_confidence",
    "genre_source",
    "active_chord_mode",
    "created_at",
)
TRACK_PUBLIC_COLUMNS = ", ".join(_TRACK_PUBLIC_FIELDS)
TRACK_PUBLIC_COLUMNS_T = ", ".join(f"t.{col}" for col in _TRACK_PUBLIC_FIELDS)


def _row_get(row: sqlite3.Row, key: str, default: object = None) -> object:
    try:
        return row[key]
    except (KeyError, IndexError):
        return default


def row_to_track_response(row: sqlite3.Row) -> TrackResponse:
    track_id = row["id"]
    cover_path = row["cover_path"]
    raw_mode = _row_get(row, "active_chord_mode", "normal")
    active_mode = "detailed" if str(raw_mode or "").lower() == "detailed" else "normal"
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
        is_liked=bool(_row_get(row, "is_liked", 0)),
        liked_at=_row_get(row, "liked_at", None),  # type: ignore[arg-type]
        genre=_row_get(row, "genre", None),  # type: ignore[arg-type]
        genre_confidence=_row_get(row, "genre_confidence", None),  # type: ignore[arg-type]
        genre_source=_row_get(row, "genre_source", None),  # type: ignore[arg-type]
        active_chord_mode=active_mode,
        created_at=row["created_at"],
    )


@router.get("", response_model=list[TrackResponse])
def list_tracks(
    q: Optional[str] = Query(default=None, description="Search query for title, artist, album, or genre"),
    playlist_id: Optional[str] = Query(default=None, description="Optional playlist ID filter"),
    artist: Optional[str] = Query(default=None, description="Optional exact individual artist filter"),
    liked: Optional[bool] = Query(default=None, description="When true, return only liked tracks"),
    genre: Optional[str] = Query(default=None, description="Optional case-insensitive genre filter"),
) -> list[TrackResponse]:
    with db_session() as conn:
        params: list[object] = []
        where_clauses: list[str] = []

        if playlist_id:
            query = f"""
                SELECT {TRACK_PUBLIC_COLUMNS_T}
                FROM tracks t
                INNER JOIN playlist_tracks pt ON pt.track_id = t.id
            """
            where_clauses.append("pt.playlist_id = ?")
            params.append(playlist_id)
            prefix = "t."
            order_sql = " ORDER BY pt.position ASC, t.created_at DESC"
        else:
            query = f"SELECT {TRACK_PUBLIC_COLUMNS_T} FROM tracks t"
            prefix = "t."
            order_sql = " ORDER BY t.liked_at DESC, t.created_at DESC" if liked else " ORDER BY t.created_at DESC"

        if q and q.strip():
            like = f"%{q.strip()}%"
            where_clauses.append(
                f"({prefix}title LIKE ? OR {prefix}artist LIKE ? OR {prefix}album LIKE ? OR COALESCE({prefix}genre, '') LIKE ?)"
            )
            params.extend([like, like, like, like])

        if liked is True:
            where_clauses.append(f"{prefix}is_liked = 1")
        elif liked is False:
            where_clauses.append(f"{prefix}is_liked = 0")

        if genre and genre.strip():
            where_clauses.append(f"LOWER(TRIM(COALESCE({prefix}genre, ''))) = LOWER(TRIM(?))")
            params.append(genre.strip())

        if where_clauses:
            query += " WHERE " + " AND ".join(where_clauses)
        query += order_sql

        rows = conn.execute(query, params).fetchall()

    if artist and artist.strip():
        rows = [row for row in rows if artist_matches(row["artist"], artist)]

    return [row_to_track_response(row) for row in rows]


@router.get("/{track_id}", response_model=TrackResponse)
def get_track(track_id: str) -> TrackResponse:
    with db_session() as conn:
        row = conn.execute(
            f"SELECT {TRACK_PUBLIC_COLUMNS} FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")
    return row_to_track_response(row)


@router.api_route("/{track_id}/like", methods=["POST", "PATCH"], response_model=TrackLikeResponse)
def toggle_track_like(
    track_id: str,
    payload: Optional[TrackLikeRequest] = Body(default=None),
) -> TrackLikeResponse:
    """Toggle or explicitly set a track's Liked Songs status."""
    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, is_liked, liked_at FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Track not found.")

        current = bool(existing["is_liked"])
        if payload is not None and payload.is_liked is not None:
            next_liked = bool(payload.is_liked)
        else:
            next_liked = not current

        next_liked_at = (
            datetime.now(timezone.utc).isoformat()
            if next_liked
            else None
        )
        conn.execute(
            "UPDATE tracks SET is_liked = ?, liked_at = ? WHERE id = ?",
            (1 if next_liked else 0, next_liked_at, track_id),
        )

    return TrackLikeResponse(id=track_id, is_liked=next_liked, liked_at=next_liked_at)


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
    skipped_duplicates: list[dict[str, str]] = []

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
            sha256 = hashlib.sha256()
            with dest_path.open("wb") as out_file:
                while True:
                    chunk = await upload.read(1024 * 1024)  # 1 MB chunks
                    if not chunk:
                        break
                    sha256.update(chunk)
                    out_file.write(chunk)

            if dest_path.stat().st_size == 0:
                dest_path.unlink(missing_ok=True)
                errors.append({"filename": original_name, "error": "Uploaded file is empty."})
                continue

            content_hash = sha256.hexdigest()
            meta = extract_audio_metadata(dest_path, original_name, track_id)
            clean_title, clean_artist = clean_track_metadata(meta.title, meta.artist)
            canonical_key = compute_canonical_key(clean_title, clean_artist)

            with db_session() as conn:
                dup = find_existing_duplicate(
                    conn,
                    title=clean_title,
                    artist=clean_artist,
                    duration_sec=meta.duration_sec,
                    content_hash=content_hash,
                )
                if dup is not None:
                    # Clean up the temporary audio & extracted cover files without creating a duplicate row
                    dest_path.unlink(missing_ok=True)
                    if meta.cover_rel_path:
                        try:
                            resolve_storage_path(meta.cover_rel_path).unlink(missing_ok=True)
                        except Exception:
                            pass
                    skipped_duplicates.append(
                        {
                            "filename": original_name,
                            "existing_track_id": dup.track_id,
                            "title": dup.title,
                            "artist": dup.artist,
                            "reason": dup.reason,
                            "message": f"Already in your library: {dup.title}",
                        }
                    )
                    continue

                rel_audio_path = dest_path.relative_to(STORAGE_DIR).as_posix()
                created_at = datetime.now(timezone.utc).isoformat()
                conn.execute(
                    """
                    INSERT INTO tracks (
                        id, title, artist, album, duration_sec, file_path, cover_path,
                        source_type, source_url, content_hash, canonical_key, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'upload', NULL, ?, ?, ?)
                    """,
                    (
                        track_id,
                        clean_title,
                        clean_artist,
                        meta.album,
                        meta.duration_sec,
                        rel_audio_path,
                        meta.cover_rel_path,
                        content_hash,
                        canonical_key,
                        created_at,
                    ),
                )
                row = conn.execute(
                    f"SELECT {TRACK_PUBLIC_COLUMNS} FROM tracks WHERE id = ?",
                    (track_id,),
                ).fetchone()

            if row is not None:
                uploaded_tracks.append(row_to_track_response(row))
                # Best-effort non-blocking LRCLIB lyrics lookup when title & artist metadata exist
                if clean_title and clean_artist and clean_artist != "Unknown Artist":
                    background_tasks.add_task(
                        auto_fetch_lyrics_for_track,
                        track_id,
                        clean_title,
                        clean_artist,
                        meta.album,
                        meta.duration_sec,
                    )
                # Non-blocking offline AI genre/mood classification
                background_tasks.add_task(auto_classify_genre_background, track_id)
        except Exception as exc:
            logger.exception("Failed to process uploaded file '%s'", original_name)
            dest_path.unlink(missing_ok=True)
            errors.append({"filename": original_name, "error": f"Failed to process audio file: {exc}"})
        finally:
            await upload.close()

    if not uploaded_tracks and not skipped_duplicates and errors:
        raise HTTPException(status_code=400, detail=errors[0]["error"])

    return UploadResponse(
        uploaded=uploaded_tracks,
        errors=errors,
        skipped_duplicates=skipped_duplicates,
    )


@router.patch("/{track_id}", response_model=TrackResponse)
def update_track(
    track_id: str,
    payload: TrackUpdateRequest,
    background_tasks: BackgroundTasks,
) -> TrackResponse:
    needs_embedding_extract = False
    with db_session() as conn:
        existing = conn.execute(
            f"""
            SELECT {TRACK_PUBLIC_COLUMNS},
                   (audio_embedding IS NOT NULL AND embedding_model IS NOT NULL) AS has_embedding
            FROM tracks
            WHERE id = ?
            """,
            (track_id,),
        ).fetchone()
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

        new_genre = _row_get(existing, "genre", None)
        new_genre_conf = _row_get(existing, "genre_confidence", None)
        new_genre_source = _row_get(existing, "genre_source", None)

        if payload.genre is not None:
            cleaned_genre = payload.genre.strip()
            if cleaned_genre:
                canonical_genre = ensure_user_genre_exists(conn, cleaned_genre) or cleaned_genre
                new_genre = canonical_genre
                new_genre_conf = 1.0
                new_genre_source = "manual"
                if not bool(_row_get(existing, "has_embedding", 0)):
                    needs_embedding_extract = True
            else:
                new_genre = None
                new_genre_conf = None
                new_genre_source = None

        title_was_manually_edited = (
            payload.title is not None and new_title != str(existing["title"] or "")
        )
        new_canonical_key = compute_canonical_key(new_title, new_artist)
        conn.execute(
            """
            UPDATE tracks
            SET title = ?, artist = ?, album = ?, genre = ?, genre_confidence = ?,
                genre_source = ?, canonical_key = ?,
                title_manual = CASE WHEN ? THEN 1 ELSE title_manual END
            WHERE id = ?
            """,
            (
                new_title,
                new_artist,
                new_album,
                new_genre,
                new_genre_conf,
                new_genre_source,
                new_canonical_key,
                1 if title_was_manually_edited else 0,
                track_id,
            ),
        )
        updated = conn.execute(
            f"SELECT {TRACK_PUBLIC_COLUMNS} FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()

    if needs_embedding_extract:
        # Non-blocking background extraction so the user's manual correction enters
        # Few-Shot Audio Embedding Memory immediately without delaying PATCH.
        background_tasks.add_task(ensure_track_embedding_background, track_id)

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
    delete_track_peaks(track_id)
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


@router.get("/{track_id}/peaks", response_model=TrackPeaksResponse)
async def get_track_peaks(track_id: str) -> JSONResponse:
    """Return cached ~1000-point waveform peaks for instant WaveSurfer.js rendering."""
    with db_session() as conn:
        row = conn.execute(
            "SELECT file_path, duration_sec FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")

    audio_path = resolve_storage_path(row["file_path"])
    if not audio_path.exists():
        raise HTTPException(status_code=404, detail="Audio file not found on disk.")

    try:
        data = await run_in_threadpool(
            get_or_generate_peaks,
            track_id,
            audio_path,
            float(row["duration_sec"] or 0.0),
        )
    except Exception as exc:
        logger.exception("Waveform peak extraction failed for track=%s", track_id)
        raise HTTPException(status_code=500, detail=f"Could not extract waveform peaks: {exc}") from exc

    return JSONResponse(
        content=data,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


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
def get_track_cover(track_id: str, request: Request) -> Response:
    with db_session() as conn:
        row = conn.execute("SELECT cover_path FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if row is None or not row["cover_path"]:
        raise HTTPException(status_code=404, detail="Cover art not available for this track.")

    cover_path = resolve_storage_path(row["cover_path"])
    if not cover_path.exists():
        raise HTTPException(status_code=404, detail="Cover art file not found on disk.")

    stat = cover_path.stat()
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    headers = {
        "ETag": etag,
        "Cache-Control": "public, max-age=604800, stale-while-revalidate=86400",
    }

    if_none_match = request.headers.get("if-none-match")
    if if_none_match and etag in {tag.strip() for tag in if_none_match.split(",")}:
        return Response(status_code=304, headers=headers)

    return FileResponse(path=str(cover_path), headers=headers)
