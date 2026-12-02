"""
StudioFlow Phase 4 — 6-Stem Separation, Streaming, Cleanup & Selective Download Endpoints.
"""

from __future__ import annotations

import logging
from pathlib import Path

from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app.database import db_session
from app.schemas import (
    AnalysisJobCreateResponse,
    CacheClearResponse,
    SeparateStemsRequest,
    StemDownloadRequest,
    TrackStemsResponse,
)
from app.services.cache_manager import remove_stem_temp_dir
from app.services.job_queue import create_job, submit_job, update_job
from app.services.stems import (
    STEM_LABELS,
    delete_track_stems_and_db,
    export_selected_stems,
    get_saved_stem_path,
    get_track_stems_db,
    run_stem_separation_subprocess,
)
from app.services.streaming import build_audio_stream_response

router = APIRouter(prefix="/tracks", tags=["Stems"])
logger = logging.getLogger("studioflow.stems.router")


def _cleanup_export_dir(temp_dir: Path) -> None:
    try:
        remove_stem_temp_dir(temp_dir)
    except Exception as exc:
        logger.warning("Failed to clean temp export dir %s: %s", temp_dir, exc)


@router.get("/{track_id}/stems", response_model=TrackStemsResponse)
def get_track_stems(track_id: str) -> TrackStemsResponse:
    with db_session() as conn:
        exists = conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if exists is None:
        raise HTTPException(status_code=404, detail="Track not found.")
    return get_track_stems_db(track_id)


@router.post("/{track_id}/stems/separate", response_model=AnalysisJobCreateResponse, status_code=202)
def separate_track_stems(
    track_id: str,
    payload: SeparateStemsRequest | None = None,
    quality: Optional[str] = Query(default=None, pattern="^(clean|fast)$"),
    force: Optional[bool] = Query(default=None),
) -> AnalysisJobCreateResponse:
    resolved_quality = quality or (payload.quality if payload is not None else "clean")
    resolved_force = (
        force
        if force is not None
        else (bool(payload.force) if payload is not None else False)
    )
    with db_session() as conn:
        track = conn.execute("SELECT id, title FROM tracks WHERE id = ?", (track_id,)).fetchone()
        if track is None:
            raise HTTPException(status_code=404, detail="Track not found.")

        active_job = conn.execute(
            """
            SELECT id, status FROM jobs
            WHERE track_id = ? AND job_type = 'separate_stems'
              AND status IN ('queued', 'running', 'processing')
            ORDER BY created_at DESC LIMIT 1
            """,
            (track_id,),
        ).fetchone()

    if active_job is not None:
        return AnalysisJobCreateResponse(
            job_id=active_job["id"],
            track_id=track_id,
            job_type="separate_stems",
            status=active_job["status"],
            message="6-stem separation is already running for this track.",
        )

    existing = get_track_stems_db(track_id)
    if (
        not resolved_force
        and existing.status == "completed"
        and len(existing.stems) == 6
        and existing.separation_quality == resolved_quality
    ):
        job_id = create_job(
            job_type="separate_stems",
            message=f'6 stems ({resolved_quality}) are already separated for "{track["title"]}".',
            track_id=track_id,
        )
        update_job(job_id, status="completed", progress=100)
        return AnalysisJobCreateResponse(
            job_id=job_id,
            track_id=track_id,
            job_type="separate_stems",
            status="completed",
            message=f'6 stems are already separated for "{track["title"]}".',
        )

    mode_desc = "Clean 3-Stage" if resolved_quality == "clean" else "Fast"
    task_label = "6-Stem Separation (Clean)" if resolved_quality == "clean" else "6-Stem Separation (Fast)"
    track_title = str(track["title"])
    job_id = create_job(
        job_type="separate_stems",
        message=f'Queued {mode_desc} 6-stem separation for "{track_title}"...',
        track_id=track_id,
        task_label=task_label,
        target_title=track_title,
        payload={"track_id": track_id, "quality": resolved_quality},
    )
    submit_job(job_id, run_stem_separation_subprocess, track_id, resolved_quality)

    return AnalysisJobCreateResponse(
        job_id=job_id,
        track_id=track_id,
        job_type="separate_stems",
        status="queued",
        message=f'Queued {mode_desc} 6-stem separation for "{track["title"]}".',
    )


@router.api_route("/{track_id}/stems/{stem_name}", methods=["GET", "HEAD"])
def stream_track_stem(track_id: str, stem_name: str, request: Request) -> Response:
    clean_stem = stem_name.strip().lower()
    if clean_stem not in STEM_LABELS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown stem '{stem_name}'. Valid stems: {', '.join(STEM_LABELS.keys())}.",
        )
    stem_path = get_saved_stem_path(track_id, clean_stem)
    if stem_path is None:
        raise HTTPException(
            status_code=404,
            detail=f"Separated '{STEM_LABELS[clean_stem]}' stem is not available for this track.",
        )
    return build_audio_stream_response(stem_path, request)


@router.delete("/{track_id}/stems", response_model=CacheClearResponse)
def delete_track_stems(track_id: str) -> CacheClearResponse:
    with db_session() as conn:
        exists = conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if exists is None:
        raise HTTPException(status_code=404, detail="Track not found.")
    result = delete_track_stems_and_db(track_id)
    return CacheClearResponse(**result)


@router.post("/{track_id}/stems/download")
async def download_selected_stems(
    track_id: str,
    payload: StemDownloadRequest,
) -> FileResponse:
    with db_session() as conn:
        track = conn.execute("SELECT id, title FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if track is None:
        raise HTTPException(status_code=404, detail="Track not found.")

    try:
        artifact_path, filename, media_type, temp_dir = await run_in_threadpool(
            export_selected_stems,
            track_id,
            str(track["title"]),
            payload.stems,
            payload.mode,
            payload.format,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Selective stem download failed for track=%s", track_id)
        raise HTTPException(status_code=500, detail=f"Failed to prepare stem download: {exc}") from exc

    return FileResponse(
        path=str(artifact_path),
        filename=filename,
        media_type=media_type,
        background=BackgroundTask(_cleanup_export_dir, temp_dir),
    )
