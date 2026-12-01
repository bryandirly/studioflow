"""StudioFlow Phase 5+ — Genres & Adaptive Offline AI Auto-Genre Router."""

from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Body, HTTPException, Query
from fastapi.concurrency import run_in_threadpool

from app.database import db_session
from app.schemas import (
    AnalysisJobCreateResponse,
    GenreClassifyResponse,
    GenresListResponse,
    GenreSummary,
    LibraryClassifyGenresRequest,
)
from app.services.genre_service import (
    CURATED_GENRES,
    canonicalize_genre_name,
    classify_track_genre,
    run_library_genre_classification_job,
)
from app.services.job_queue import create_job, submit_job

router = APIRouter(tags=["Genres"])
logger = logging.getLogger("studioflow.genres")


@router.get("/genres", response_model=GenresListResponse)
def list_genres() -> GenresListResponse:
    """
    Return populated genres (with counts & durations) plus lightweight adaptive
    learning stats (`manual_correction_count`, `learned_genres_count`, `ai_classified_count`).
    """
    with db_session() as conn:
        rows = conn.execute(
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

    manual_correction_count = 0
    embedded_manual_count = 0
    ai_classified_count = 0
    learned_genre_keys: set[str] = set()

    for row in rows:
        canonical = canonicalize_genre_name(row["genre"])
        if not canonical:
            continue
        key = canonical.lower()
        cover_url = f"/api/tracks/{row['id']}/cover" if row["cover_path"] else None

        source = (row["genre_source"] or "").strip().lower()
        if source == "manual":
            manual_correction_count += 1
            learned_genre_keys.add(key)
            if bool(row["has_embedding"]):
                embedded_manual_count += 1
        else:
            ai_classified_count += 1

        entry = grouped.get(key)
        if entry is None:
            grouped[key] = {
                "name": canonical,
                "track_count": 1,
                "total_duration_sec": float(row["duration_sec"] or 0.0),
                "cover_url": cover_url,
                "is_curated": key in curated_lookup,
            }
        else:
            entry["track_count"] = int(entry["track_count"]) + 1
            entry["total_duration_sec"] = float(entry["total_duration_sec"]) + float(row["duration_sec"] or 0.0)
            if not entry["cover_url"] and cover_url:
                entry["cover_url"] = cover_url

    summaries = [
        GenreSummary(
            name=str(item["name"]),
            track_count=int(item["track_count"]),
            total_duration_sec=float(item["total_duration_sec"]),
            cover_url=item["cover_url"] if isinstance(item["cover_url"], str) else None,
            is_curated=bool(item["is_curated"]),
        )
        for item in grouped.values()
    ]
    summaries.sort(key=lambda g: (-g.track_count, g.name.lower()))

    return GenresListResponse(
        genres=summaries,
        manual_correction_count=manual_correction_count,
        learned_genres_count=len(learned_genre_keys),
        ai_classified_count=ai_classified_count,
        embedded_manual_count=embedded_manual_count,
    )


@router.get("/genres/taxonomy", response_model=list[str])
def list_curated_genres() -> list[str]:
    """Return the curated 15-category StudioFlow English genre/mood taxonomy."""
    return list(CURATED_GENRES)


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
