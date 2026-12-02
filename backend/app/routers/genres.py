"""StudioFlow — Customizable User Genres & Adaptive Offline AI Auto-Genre Router."""

from __future__ import annotations

from datetime import datetime, timezone
import logging
from typing import Optional
import uuid

from fastapi import APIRouter, Body, HTTPException, Query
from fastapi.concurrency import run_in_threadpool

from app.database import db_session
from app.schemas import (
    AnalysisJobCreateResponse,
    GenreClassifyResponse,
    GenreCreateRequest,
    GenreDeleteResponse,
    GenreRenameRequest,
    GenreRenameResponse,
    GenresListResponse,
    GenreSummary,
    LibraryClassifyGenresRequest,
)
from app.services.genre_service import (
    CURATED_GENRES,
    canonicalize_genre_name,
    classify_track_genre,
    get_active_user_genres,
    run_library_genre_classification_job,
)
from app.services.job_queue import create_job, submit_job

router = APIRouter(tags=["Genres"])
logger = logging.getLogger("studioflow.genres")


@router.get("/genres", response_model=GenresListResponse)
def list_genres() -> GenresListResponse:
    """
    Return the user's active customizable genre taxonomy (with track counts & durations,
    populated genres first) plus lightweight adaptive learning stats.
    """
    with db_session() as conn:
        user_genre_rows = conn.execute(
            """
            SELECT id, name, is_curated, sort_order
            FROM user_genres
            WHERE name IS NOT NULL AND TRIM(name) != ''
            ORDER BY sort_order ASC, LOWER(name) ASC
            """
        ).fetchall()

        track_rows = conn.execute(
            """
            SELECT id, genre, duration_sec, cover_path, genre_source,
                   (audio_embedding IS NOT NULL AND embedding_model IS NOT NULL) AS has_embedding
            FROM tracks
            WHERE genre IS NOT NULL AND TRIM(genre) != ''
            ORDER BY created_at DESC
            """
        ).fetchall()

    curated_lookup = {g.lower(): g for g in CURATED_GENRES}
    grouped: dict[str, dict[str, object]] = {}

    for urow in user_genre_rows:
        name = str(urow["name"]).strip()
        if not name:
            continue
        key = name.lower()
        grouped[key] = {
            "id": str(urow["id"]),
            "name": name,
            "track_count": 0,
            "total_duration_sec": 0.0,
            "cover_url": None,
            "is_curated": bool(urow["is_curated"]),
            "sort_order": int(urow["sort_order"] or 0),
        }

    manual_correction_count = 0
    embedded_manual_count = 0
    ai_classified_count = 0
    learned_genre_keys: set[str] = set()

    for row in track_rows:
        raw_name = str(row["genre"] or "").strip()
        if not raw_name:
            continue
        key = raw_name.lower()
        if key not in grouped:
            canonical = canonicalize_genre_name(raw_name) or raw_name
            key = canonical.lower()
            grouped.setdefault(
                key,
                {
                    "id": None,
                    "name": canonical,
                    "track_count": 0,
                    "total_duration_sec": 0.0,
                    "cover_url": None,
                    "is_curated": key in curated_lookup,
                    "sort_order": 9999,
                },
            )

        cover_url = f"/api/tracks/{row['id']}/cover" if row["cover_path"] else None

        source = (row["genre_source"] or "").strip().lower()
        if source == "manual":
            manual_correction_count += 1
            learned_genre_keys.add(key)
            if bool(row["has_embedding"]):
                embedded_manual_count += 1
        else:
            ai_classified_count += 1

        entry = grouped[key]
        entry["track_count"] = int(entry["track_count"]) + 1
        entry["total_duration_sec"] = float(entry["total_duration_sec"]) + float(row["duration_sec"] or 0.0)
        if not entry["cover_url"] and cover_url:
            entry["cover_url"] = cover_url

    ordered = sorted(
        grouped.values(),
        key=lambda item: (
            -int(item["track_count"]),
            int(item["sort_order"]),
            str(item["name"]).lower(),
        ),
    )

    summaries = [
        GenreSummary(
            id=str(item["id"]) if item["id"] is not None else None,
            name=str(item["name"]),
            track_count=int(item["track_count"]),
            total_duration_sec=float(item["total_duration_sec"]),
            cover_url=item["cover_url"] if isinstance(item["cover_url"], str) else None,
            is_curated=bool(item["is_curated"]),
        )
        for item in ordered
    ]

    return GenresListResponse(
        genres=summaries,
        manual_correction_count=manual_correction_count,
        learned_genres_count=len(learned_genre_keys),
        ai_classified_count=ai_classified_count,
        embedded_manual_count=embedded_manual_count,
    )


@router.get("/genres/taxonomy", response_model=list[str])
def list_active_genre_taxonomy() -> list[str]:
    """Return the user's active genre taxonomy names strictly from `user_genres`."""
    return get_active_user_genres()


@router.post("/genres", response_model=GenreSummary, status_code=201)
def create_user_genre(payload: GenreCreateRequest) -> GenreSummary:
    """Create a new custom genre in the user's active taxonomy."""
    cleaned = payload.name.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Genre name cannot be empty.")

    curated_low = {g.lower(): g for g in CURATED_GENRES}
    canonical = curated_low.get(cleaned.lower(), cleaned)

    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, name FROM user_genres WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1",
            (canonical,),
        ).fetchone()
        if existing is not None:
            raise HTTPException(
                status_code=409,
                detail=f'Genre "{existing["name"]}" already exists.',
            )

        max_order_row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM user_genres"
        ).fetchone()
        next_order = int(max_order_row["max_order"] if max_order_row is not None else -1) + 1
        genre_id = str(uuid.uuid4())
        is_curated = 1 if canonical.lower() in curated_low else 0
        now_iso = datetime.now(timezone.utc).isoformat()

        conn.execute(
            """
            INSERT INTO user_genres (id, name, is_curated, sort_order, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (genre_id, canonical, is_curated, next_order, now_iso),
        )

        stats = conn.execute(
            """
            SELECT COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0.0) AS dur
            FROM tracks
            WHERE LOWER(TRIM(COALESCE(genre, ''))) = LOWER(TRIM(?))
            """,
            (canonical,),
        ).fetchone()

    return GenreSummary(
        id=genre_id,
        name=canonical,
        track_count=int(stats["cnt"] if stats else 0),
        total_duration_sec=float(stats["dur"] if stats else 0.0),
        cover_url=None,
        is_curated=bool(is_curated),
    )


@router.patch("/genres/{genre_id}", response_model=GenreRenameResponse)
def rename_user_genre(genre_id: str, payload: GenreRenameRequest) -> GenreRenameResponse:
    """
    Rename an active genre and update all assigned tracks cleanly while preserving
    manual genre locks (`genre_source`) and cached audio embeddings.
    """
    new_name = payload.name.strip()
    if not new_name:
        raise HTTPException(status_code=400, detail="Genre name cannot be empty.")

    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, name, is_curated FROM user_genres WHERE id = ?",
            (genre_id,),
        ).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Genre not found.")

        old_name = str(existing["name"]).strip()
        if old_name == new_name:
            stats = conn.execute(
                """
                SELECT COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0.0) AS dur
                FROM tracks
                WHERE LOWER(TRIM(COALESCE(genre, ''))) = LOWER(TRIM(?))
                """,
                (old_name,),
            ).fetchone()
            return GenreRenameResponse(
                genre=GenreSummary(
                    id=genre_id,
                    name=old_name,
                    track_count=int(stats["cnt"] if stats else 0),
                    total_duration_sec=float(stats["dur"] if stats else 0.0),
                    cover_url=None,
                    is_curated=bool(existing["is_curated"]),
                ),
                previous_name=old_name,
                updated_tracks=0,
            )

        conflict = conn.execute(
            "SELECT id, name FROM user_genres WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? LIMIT 1",
            (new_name, genre_id),
        ).fetchone()
        if conflict is not None:
            raise HTTPException(
                status_code=409,
                detail=f'Genre "{conflict["name"]}" already exists.',
            )

        conn.execute(
            "UPDATE user_genres SET name = ? WHERE id = ?",
            (new_name, genre_id),
        )
        cur = conn.execute(
            """
            UPDATE tracks
            SET genre = ?
            WHERE LOWER(TRIM(COALESCE(genre, ''))) = LOWER(TRIM(?))
            """,
            (new_name, old_name),
        )
        updated_tracks = int(cur.rowcount or 0)
        stats = conn.execute(
            """
            SELECT COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0.0) AS dur
            FROM tracks
            WHERE LOWER(TRIM(COALESCE(genre, ''))) = LOWER(TRIM(?))
            """,
            (new_name,),
        ).fetchone()

    return GenreRenameResponse(
        genre=GenreSummary(
            id=genre_id,
            name=new_name,
            track_count=int(stats["cnt"] if stats else 0),
            total_duration_sec=float(stats["dur"] if stats else 0.0),
            cover_url=None,
            is_curated=bool(existing["is_curated"]),
        ),
        previous_name=old_name,
        updated_tracks=updated_tracks,
    )


@router.delete("/genres/{genre_id}", response_model=GenreDeleteResponse)
def delete_user_genre(
    genre_id: str,
    reassign_to: Optional[str] = Query(
        default=None,
        description="Optional active genre name to move affected tracks into instead of clearing genre",
    ),
) -> GenreDeleteResponse:
    """
    Remove a genre from the user's active taxonomy without deleting any audio tracks.
    Affected tracks are reassigned to `reassign_to` (if provided) or cleared to unclassified.
    """
    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, name FROM user_genres WHERE id = ?",
            (genre_id,),
        ).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Genre not found.")

        count_row = conn.execute("SELECT COUNT(*) AS cnt FROM user_genres").fetchone()
        if int(count_row["cnt"] if count_row else 0) <= 1:
            raise HTTPException(
                status_code=400,
                detail="At least one genre must remain in your taxonomy.",
            )

        old_name = str(existing["name"]).strip()
        target_name: Optional[str] = None
        if reassign_to and reassign_to.strip():
            target_row = conn.execute(
                "SELECT name FROM user_genres WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? LIMIT 1",
                (reassign_to.strip(), genre_id),
            ).fetchone()
            if target_row is None:
                raise HTTPException(
                    status_code=400,
                    detail=f'Reassignment target genre "{reassign_to.strip()}" was not found.',
                )
            target_name = str(target_row["name"]).strip()

        if target_name:
            cur = conn.execute(
                """
                UPDATE tracks
                SET genre = ?
                WHERE LOWER(TRIM(COALESCE(genre, ''))) = LOWER(TRIM(?))
                """,
                (target_name, old_name),
            )
        else:
            cur = conn.execute(
                """
                UPDATE tracks
                SET genre = NULL, genre_confidence = NULL, genre_source = NULL
                WHERE LOWER(TRIM(COALESCE(genre, ''))) = LOWER(TRIM(?))
                """,
                (old_name,),
            )
        affected_tracks = int(cur.rowcount or 0)
        conn.execute("DELETE FROM user_genres WHERE id = ?", (genre_id,))

    return GenreDeleteResponse(
        deleted=True,
        id=genre_id,
        name=old_name,
        cleared_tracks=affected_tracks,
        reassigned_to=target_name,
    )


@router.post("/tracks/{track_id}/classify-genre", response_model=GenreClassifyResponse)
async def classify_single_track_genre(
    track_id: str,
    force: bool = True,
) -> GenreClassifyResponse:
    """Classify a single track's genre offline via CLAP + adaptive memory (or librosa fallback)."""
    try:
        result = await run_in_threadpool(
            classify_track_genre,
            track_id,
            force=force,
            protect_manual=not force,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Single-track genre classification failed for track=%s", track_id)
        raise HTTPException(status_code=500, detail=f"Genre classification failed: {exc}") from exc

    return GenreClassifyResponse(
        track_id=result["track_id"],
        genre=result["genre"],
        confidence=float(result["confidence"]),
        source=result["source"],
        engine=result["engine"],
    )


@router.post("/library/classify-genres", response_model=AnalysisJobCreateResponse, status_code=202)
def start_library_genre_classification(
    force: bool = Query(default=False, description="When true, re-classify all non-manual tracks using learned memory"),
    reclassify_ai: bool = Query(default=False, description="Alias for force=true (re-classify AI tracks only)"),
    payload: Optional[LibraryClassifyGenresRequest] = Body(default=None),
) -> AnalysisJobCreateResponse:
    """
    Queue an asynchronous batch job classifying tracks offline:
    - Default (`force=false`): classifies untagged tracks only.
    - Re-classify AI (`force=true` / `reclassify_ai=true`): re-evaluates all non-manual
      tracks using Few-Shot Audio Embedding Memory & Artist Affinity while strictly
      preserving every `genre_source == 'manual'` track untouched.
    """
    effective_force = bool(
        force
        or reclassify_ai
        or (payload.force if payload is not None else False)
        or (payload.reclassify_ai if payload is not None else False)
    )

    # Reuse an already-running batch classification job cleanly instead of overlapping workers
    with db_session() as conn:
        active = conn.execute(
            """
            SELECT id, status, message
            FROM jobs
            WHERE job_type = 'genre_classify'
              AND status IN ('queued', 'running', 'processing')
            ORDER BY created_at DESC
            LIMIT 1
            """
        ).fetchone()
    if active is not None:
        return AnalysisJobCreateResponse(
            job_id=str(active["id"]),
            track_id="",
            job_type="genre_classify",
            status=str(active["status"]),
            message=str(active["message"] or "Offline AI genre classification is already running."),
        )

    queue_msg = (
        "Queued AI genre re-classification using your manual corrections..."
        if effective_force
        else "Queued offline AI genre classification..."
    )
    job_id = create_job(
        job_type="genre_classify",
        message=queue_msg,
        task_label="Auto-Classify Genres",
        target_title="Library",
        payload={"force": effective_force},
    )
    # Note: submit_job() automatically passes `job_id` as the first positional argument
    submit_job(job_id, run_library_genre_classification_job, force=effective_force)
    return AnalysisJobCreateResponse(
        job_id=job_id,
        track_id="",
        job_type="genre_classify",
        status="queued",
        message=queue_msg,
    )
