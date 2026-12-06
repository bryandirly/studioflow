from __future__ import annotations

import json
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException, Response

from app.database import db_session
from app.schemas import JobResponse
from app.services.job_queue import (
    ACTIVE_JOB_STATUSES,
    build_job_response_dict,
    cancel_job,
    create_job,
    submit_job,
)

router = APIRouter(prefix="/jobs", tags=["Jobs"])


def _fetch_job_joined(job_id: str) -> dict[str, Any] | None:
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT j.*, t.title AS joined_track_title
            FROM jobs j
            LEFT JOIN tracks t ON t.id = j.track_id
            WHERE j.id = ?
            """,
            (job_id,),
        ).fetchone()
    return dict(row) if row is not None else None


@router.get("", response_model=list[JobResponse])
def list_jobs(limit: int = 50) -> list[JobResponse]:
    clamped = max(1, min(limit, 200))
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT j.*, t.title AS joined_track_title
            FROM jobs j
            LEFT JOIN tracks t ON t.id = j.track_id
            ORDER BY j.created_at DESC
            LIMIT ?
            """,
            (clamped,),
        ).fetchall()
    return [JobResponse(**build_job_response_dict(row)) for row in rows]


@router.delete("/finished", status_code=200)
def clear_finished_jobs() -> dict[str, int]:
    with db_session() as conn:
        cur = conn.execute(
            "DELETE FROM jobs WHERE status IN ('completed', 'failed', 'canceled')"
        )
        deleted = cur.rowcount
    return {"deleted": deleted}


@router.get("/{job_id}", response_model=JobResponse)
def get_job(job_id: str) -> JobResponse:
    row = _fetch_job_joined(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return JobResponse(**build_job_response_dict(row))


@router.post("/{job_id}/cancel", response_model=JobResponse)
def cancel_background_job(job_id: str) -> JobResponse:
    result = cancel_job(job_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return JobResponse(**result)


@router.post("/{job_id}/retry", response_model=JobResponse, status_code=202)
def retry_background_job(job_id: str) -> JobResponse:
    """Re-dispatch a failed or canceled job using its persisted parameters."""
    row = _fetch_job_joined(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")

    status = str(row["status"])
    if status in ACTIVE_JOB_STATUSES:
        raise HTTPException(status_code=400, detail="Job is already running.")
    if status not in ("failed", "canceled"):
        raise HTTPException(status_code=400, detail="Only failed or canceled jobs can be retried.")

    job_type = str(row["job_type"])
    raw_payload = row.get("payload_json")
    try:
        payload = json.loads(raw_payload) if raw_payload else None
    except Exception:
        payload = None
    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=400,
            detail="This legacy job cannot be retried automatically. Please start it again from the track view.",
        )

    def _require_track_title(tid: str) -> str:
        with db_session() as conn:
            trow = conn.execute("SELECT title FROM tracks WHERE id = ?", (tid,)).fetchone()
        if trow is None:
            raise HTTPException(status_code=404, detail="Target track no longer exists in your library.")
        return str(trow["title"])

    new_job_id: str

    if job_type == "analyze_chords":
        track_id = str(payload.get("track_id") or row.get("track_id") or "").strip()
        if not track_id:
            raise HTTPException(status_code=400, detail="Missing track reference for chord analysis retry.")
        title = _require_track_title(track_id)
        mode = "detailed" if str(payload.get("mode") or "normal") == "detailed" else "normal"
        task_label = "Chord Analysis (Detailed)" if mode == "detailed" else "Chord Analysis (Normal)"
        from app.services.analysis import run_chord_analysis_subprocess

        new_job_id = create_job(
            job_type="analyze_chords",
            message=f'Retrying {task_label} for "{title}"...',
            track_id=track_id,
            task_label=task_label,
            target_title=title,
            payload={"track_id": track_id, "mode": mode},
        )
        submit_job(new_job_id, run_chord_analysis_subprocess, track_id, mode)

    elif job_type == "detect_lyrics":
        track_id = str(payload.get("track_id") or row.get("track_id") or "").strip()
        if not track_id:
            raise HTTPException(status_code=400, detail="Missing track reference for AI lyrics retry.")
        title = _require_track_title(track_id)
        model_size = payload.get("model_size")
        language = payload.get("language")
        reference_lyrics = payload.get("reference_lyrics")
        strict_reference = bool(payload.get("strict_reference", True))
        engine = (
            "classic"
            if str(payload.get("engine") or "").lower() == "classic"
            else "studio_syllable"
        )
        engine_label = "Classic Sync" if engine == "classic" else "Studio Syllable"
        task_label = (
            f"AI Lyrics Re-Sync ({engine_label})"
            if reference_lyrics
            else f"AI Lyrics ({engine_label})"
        )
        from app.services.whisper_lyrics import run_whisper_transcription_job

        new_job_id = create_job(
            job_type="detect_lyrics",
            message=f'Retrying {task_label} for "{title}"...',
            track_id=track_id,
            task_label=task_label,
            target_title=title,
            payload={
                "track_id": track_id,
                "model_size": model_size,
                "language": language,
                "reference_lyrics": reference_lyrics,
                "strict_reference": strict_reference,
                "engine": engine,
            },
        )
        submit_job(
            new_job_id,
            run_whisper_transcription_job,
            track_id,
            model_size,
            language,
            reference_lyrics,
            strict_reference,
            engine=engine,
        )

    elif job_type == "separate_stems":
        track_id = str(payload.get("track_id") or row.get("track_id") or "").strip()
        if not track_id:
            raise HTTPException(status_code=400, detail="Missing track reference for stem separation retry.")
        title = _require_track_title(track_id)
        quality = "fast" if str(payload.get("quality") or "clean") == "fast" else "clean"
        task_label = "6-Stem Separation (Clean)" if quality == "clean" else "6-Stem Separation (Fast)"
        from app.services.stems import run_stem_separation_subprocess

        new_job_id = create_job(
            job_type="separate_stems",
            message=f'Retrying {task_label} for "{title}"...',
            track_id=track_id,
            task_label=task_label,
            target_title=title,
            payload={"track_id": track_id, "quality": quality},
        )
        submit_job(new_job_id, run_stem_separation_subprocess, track_id, quality)

    elif job_type == "generate_sheet":
        track_id = str(payload.get("track_id") or row.get("track_id") or "").strip()
        instrument = str(payload.get("instrument") or "").strip().lower()
        if not track_id or not instrument:
            raise HTTPException(status_code=400, detail="Missing parameters for sheet music retry.")
        title = _require_track_title(track_id)
        from app.services.sheets import INSTRUMENT_SPECS, run_sheet_generation_job

        spec = INSTRUMENT_SPECS.get(instrument)
        if spec is None:
            raise HTTPException(status_code=400, detail=f"Unsupported instrument '{instrument}'.")
        task_label = f"Sheet Music ({spec.label})"
        new_job_id = create_job(
            job_type="generate_sheet",
            message=f'Retrying {spec.label} sheet music for "{title}"...',
            track_id=track_id,
            task_label=task_label,
            target_title=title,
            payload={"track_id": track_id, "instrument": instrument},
        )
        submit_job(new_job_id, run_sheet_generation_job, track_id, instrument)

    elif job_type == "download":
        url = str(payload.get("url") or "").strip()
        if not url:
            raise HTTPException(status_code=400, detail="Missing URL for download retry.")
        from app.services.downloader import detect_url_source, run_download_job

        try:
            source, kind = detect_url_source(url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        task_label = f"{source.capitalize()} Import"
        host = urlparse(url).netloc or url[:60]
        target_title = str(row.get("target_title") or host)
        new_job_id = create_job(
            job_type="download",
            message=f"Retrying {source.capitalize()} {kind} import...",
            task_label=task_label,
            target_title=target_title,
            payload={"url": url, "source": source, "kind": kind},
        )
        submit_job(new_job_id, run_download_job, url, source, kind)

    elif job_type == "genre_classify":
        force = bool(payload.get("force", False))
        from app.services.genre_service import run_library_genre_classification_job

        new_job_id = create_job(
            job_type="genre_classify",
            message="Retrying offline AI genre classification...",
            task_label="Auto-Classify Genres",
            target_title="Library",
            payload={"force": force},
        )
        submit_job(new_job_id, run_library_genre_classification_job, force=force)

    else:
        raise HTTPException(status_code=400, detail=f"Retry is not supported for job type '{job_type}'.")

    # Remove the replaced stale failed/canceled job card cleanly so duplicates do not pile up
    with db_session() as conn:
        conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))

    created = _fetch_job_joined(new_job_id)
    assert created is not None
    return JobResponse(**build_job_response_dict(created))


@router.delete("/{job_id}", status_code=204)
def delete_job(job_id: str) -> Response:
    with db_session() as conn:
        row = conn.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Job not found.")
        if row["status"] in ACTIVE_JOB_STATUSES:
            raise HTTPException(status_code=400, detail="Cannot delete a job that is still running. Cancel it first.")
        conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
    return Response(status_code=204)
