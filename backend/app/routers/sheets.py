"""
StudioFlow Phase 4 — On-Demand Instrument Sheet Music Endpoints (MusicXML & MIDI).
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.responses import FileResponse

from app.database import db_session
from app.schemas import (
    AnalysisJobCreateResponse,
    GenerateSheetRequest,
    TrackSheetsListResponse,
)
from app.services.job_queue import create_job, submit_job, update_job
from app.services.sheets import (
    INSTRUMENT_SPECS,
    delete_track_sheet,
    get_track_sheet_files,
    list_track_sheets_db,
    run_sheet_generation_job,
)
from app.services.stems import sanitize_filename

router = APIRouter(prefix="/tracks", tags=["Sheet Music"])


@router.get("/{track_id}/sheets", response_model=TrackSheetsListResponse)
def list_track_sheets(track_id: str) -> TrackSheetsListResponse:
    with db_session() as conn:
        exists = conn.execute("SELECT id FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if exists is None:
        raise HTTPException(status_code=404, detail="Track not found.")
    return list_track_sheets_db(track_id)


@router.post("/{track_id}/sheets/generate", response_model=AnalysisJobCreateResponse, status_code=202)
def generate_track_sheet(
    track_id: str,
    payload: GenerateSheetRequest,
) -> AnalysisJobCreateResponse:
    instrument = payload.instrument.strip().lower()
    spec = INSTRUMENT_SPECS.get(instrument)
    if spec is None:
        raise HTTPException(status_code=400, detail=f"Unsupported instrument '{instrument}'.")

    with db_session() as conn:
        track = conn.execute("SELECT id, title FROM tracks WHERE id = ?", (track_id,)).fetchone()
        if track is None:
            raise HTTPException(status_code=404, detail="Track not found.")

        active_job = conn.execute(
            """
            SELECT id, status FROM jobs
            WHERE track_id = ? AND job_type = 'generate_sheet'
              AND status IN ('queued', 'running', 'processing')
            ORDER BY created_at DESC LIMIT 1
            """,
            (track_id,),
        ).fetchone()

    if active_job is not None:
        return AnalysisJobCreateResponse(
            job_id=active_job["id"],
            track_id=track_id,
            job_type="generate_sheet",
            status=active_job["status"],
            message="Sheet music generation is already running for this track.",
        )

    if not payload.force:
        existing_files = get_track_sheet_files(track_id, instrument)
        if existing_files is not None and existing_files[0].exists() and existing_files[1].exists():
            job_id = create_job(
                job_type="generate_sheet",
                message=f'{spec.label} sheet music is already generated for "{track["title"]}".',
                track_id=track_id,
            )
            update_job(job_id, status="completed", progress=100)
            return AnalysisJobCreateResponse(
                job_id=job_id,
                track_id=track_id,
                job_type="generate_sheet",
                status="completed",
                message=f'{spec.label} sheet music is already ready.',
            )

    track_title = str(track["title"])
    job_id = create_job(
        job_type="generate_sheet",
        message=f'Queued {spec.label} sheet music generation for "{track_title}"...',
        track_id=track_id,
        task_label=f"Sheet Music ({spec.label})",
        target_title=track_title,
        payload={"track_id": track_id, "instrument": instrument},
    )
    submit_job(job_id, run_sheet_generation_job, track_id, instrument)

    return AnalysisJobCreateResponse(
        job_id=job_id,
        track_id=track_id,
        job_type="generate_sheet",
        status="queued",
        message=f'Queued {spec.label} sheet music generation for "{track["title"]}".',
    )


@router.get("/{track_id}/sheets/{instrument}/musicxml")
def get_sheet_musicxml(
    track_id: str,
    instrument: str,
    download: bool = Query(default=False),
) -> FileResponse:
    clean = instrument.strip().lower()
    spec = INSTRUMENT_SPECS.get(clean)
    if spec is None:
        raise HTTPException(status_code=400, detail=f"Unsupported instrument '{instrument}'.")

    with db_session() as conn:
        track = conn.execute("SELECT title FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if track is None:
        raise HTTPException(status_code=404, detail="Track not found.")

    files = get_track_sheet_files(track_id, clean)
    if files is None or not files[0].exists():
        raise HTTPException(
            status_code=404,
            detail=f"{spec.label} sheet music has not been generated for this track yet.",
        )

    safe_title = sanitize_filename(str(track["title"]))
    filename = f"{safe_title} - {spec.label}.musicxml"
    if download:
        return FileResponse(
            path=str(files[0]),
            filename=filename,
            media_type="application/vnd.recordare.musicxml+xml",
        )
    return FileResponse(
        path=str(files[0]),
        media_type="application/vnd.recordare.musicxml+xml",
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/{track_id}/sheets/{instrument}/midi")
def download_sheet_midi(track_id: str, instrument: str) -> FileResponse:
    clean = instrument.strip().lower()
    spec = INSTRUMENT_SPECS.get(clean)
    if spec is None:
        raise HTTPException(status_code=400, detail=f"Unsupported instrument '{instrument}'.")

    with db_session() as conn:
        track = conn.execute("SELECT title FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if track is None:
        raise HTTPException(status_code=404, detail="Track not found.")

    files = get_track_sheet_files(track_id, clean)
    if files is None or not files[1].exists():
        raise HTTPException(
            status_code=404,
            detail=f"{spec.label} MIDI file has not been generated for this track yet.",
        )

    safe_title = sanitize_filename(str(track["title"]))
    filename = f"{safe_title} - {spec.label}.mid"
    return FileResponse(
        path=str(files[1]),
        filename=filename,
        media_type="audio/midi",
    )


@router.delete("/{track_id}/sheets/{instrument}", status_code=204)
def remove_track_sheet(track_id: str, instrument: str) -> Response:
    clean = instrument.strip().lower()
    if clean not in INSTRUMENT_SPECS:
        raise HTTPException(status_code=400, detail=f"Unsupported instrument '{instrument}'.")
    deleted = delete_track_sheet(track_id, clean)
    if not deleted:
        raise HTTPException(status_code=404, detail="Sheet music not found for this track.")
    return Response(status_code=204)
