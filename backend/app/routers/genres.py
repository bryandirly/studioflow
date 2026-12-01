"""StudioFlow Phase 5 — Genres & Offline AI Auto-Genre Router."""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool

from app.database import db_session
from app.schemas import (
    AnalysisJobCreateResponse,
    GenreClassifyResponse,
    GenreSummary,
    LibraryClassifyGenresRequest,
)
from app.services.genre_service import (
    CURATED_GENRES,
    classify_track_genre,
    run_library_genre_classification_job,
)
from app.services.job_queue import create_job, submit_job

router = APIRouter(tags=["Genres"])
logger = logging.getLogger("studioflow.genres")


@router.get("/genres", response_model=list[GenreSummary])
def list_genres() -> list[GenreSummary]:
    """Return populated genres with track counts, total duration, and representative artwork."""
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT id, genre, duration_sec, cover_path
            FROM tracks
            WHERE genre IS NOT NULL AND TRIM(genre) != ''
            ORDER BY created_at DESC
            """
        ).fetchall()

    curated_lookup = {g.lower(): g for g in CURATED_GENRES}
    grouped: dict[str, dict[str, object]] = {}

    for row in rows:
        raw_genre = str(row["genre"]).strip()
        if not raw_genre:
            continue
        key = raw_genre.lower()
        canonical = curated_lookup.get(key, raw_genre)
        cover_url = f"/api/tracks/{row['id']}/cover" if row["cover_path"] else None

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
    return summaries


@router.get("/genres/taxonomy", response_model=list[str])
def list_curated_genres() -> list[str]:
    """Return the curated 15-category StudioFlow English genre/mood taxonomy."""
    return list(CURATED_GENRES)


@router.post("/tracks/{track_id}/classify-genre", response_model=GenreClassifyResponse)
async def classify_single_track_genre(
    track_id: str,
    force: bool = True,
) -> GenreClassifyResponse:
    """Classify a single track's genre offline via CLAP + local context (or librosa fallback)."""
    try:
        result = await run_in_threadpool(classify_track_genre, track_id, force=force)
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
    payload: LibraryClassifyGenresRequest | None = None,
) -> AnalysisJobCreateResponse:
    """Queue an asynchronous batch job classifying unclassified tracks (preserving manual edits)."""
    force = bool(payload.force) if payload is not None else False
    job_id = create_job(
        job_type="genre_classify",
        message="Queued offline AI genre classification...",
    )
    submit_job(job_id, run_library_genre_classification_job, job_id, force=force)
    return AnalysisJobCreateResponse(
        job_id=job_id,
        track_id="",
        job_type="genre_classify",
        status="queued",
        message="Offline AI genre classification queued in background.",
    )
