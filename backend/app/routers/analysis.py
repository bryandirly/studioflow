from typing import Optional

from fastapi import APIRouter, Body, HTTPException, Query

from app.database import db_session
from app.schemas import (
    AnalysisJobCreateResponse,
    TrackAnalysisResponse,
    TranscribeLyricsRequest,
)
from app.services.analysis import (
    get_track_analysis_db,
    run_chord_analysis_subprocess,
    set_active_chord_mode_db,
)
from app.services.job_queue import cancel_track_chord_analysis, create_job, submit_job
from app.services.whisper_lyrics import run_whisper_transcription_job

router = APIRouter(prefix="/tracks", tags=["Analysis & AI"])


def _get_track_or_404(track_id: str) -> str:
    with db_session() as conn:
        row = conn.execute("SELECT title FROM tracks WHERE id = ?", (track_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")
    return str(row["title"])


@router.get("/{track_id}/analysis", response_model=TrackAnalysisResponse)
def get_track_analysis(
    track_id: str,
    mode: Optional[str] = Query(default=None, pattern="^(normal|detailed)$"),
) -> TrackAnalysisResponse:
    _get_track_or_404(track_id)
    return get_track_analysis_db(track_id, requested_mode=mode)


@router.patch("/{track_id}/analysis/mode", response_model=TrackAnalysisResponse)
def switch_active_chord_mode(
    track_id: str,
    mode: str = Query(..., pattern="^(normal|detailed)$"),
) -> TrackAnalysisResponse:
    """Persist the user's selected Normal/Detailed view mode and return dual-mode analysis."""
    _get_track_or_404(track_id)
    set_active_chord_mode_db(track_id, mode)
    return get_track_analysis_db(track_id, requested_mode=mode)


@router.post("/{track_id}/analyze-chords", response_model=AnalysisJobCreateResponse, status_code=202)
def start_chord_analysis(
    track_id: str,
    mode: str = Query(
        default="normal",
        pattern="^(normal|detailed)$",
        description="Chord detection mode: 'normal' (fast BTC 170-class) or 'detailed' (hybrid stem + bass & extended chord pipeline)",
    ),
    force: bool = Query(default=False, description="Force re-analysis even if cached analysis exists"),
) -> AnalysisJobCreateResponse:
    title = _get_track_or_404(track_id)

    # Check if an analysis job is already active for this track
    with db_session() as conn:
        active = conn.execute(
            """
            SELECT id, status, message
            FROM jobs
            WHERE track_id = ? AND job_type = 'analyze_chords'
              AND status IN ('queued', 'running', 'processing')
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (track_id,),
        ).fetchone()
    if active is not None:
        return AnalysisJobCreateResponse(
            job_id=str(active["id"]),
            track_id=track_id,
            job_type="analyze_chords",
            status=str(active["status"]),
            message=str(active["message"] or f'Chord analysis already running for "{title}".'),
        )

    existing = get_track_analysis_db(track_id, requested_mode=mode)
    existing_mode = existing.analyses.get(mode)
    if (
        not force
        and existing_mode is not None
        and existing_mode.analysis_status == "completed"
        and len(existing_mode.chords) > 0
    ):
        set_active_chord_mode_db(track_id, mode)
        return AnalysisJobCreateResponse(
            job_id="",
            track_id=track_id,
            job_type="analyze_chords",
            status="completed",
            message=f'Using cached {mode} BPM & chord analysis for "{title}". Pass force=true to re-analyze.',
        )

    mode_label = "Detailed hybrid" if mode == "detailed" else "Normal BTC"
    task_label = "Chord Analysis (Detailed)" if mode == "detailed" else "Chord Analysis (Normal)"
    job_id = create_job(
        job_type="analyze_chords",
        message=f'Queued {mode_label} chord & modulation analysis for "{title}"...',
        track_id=track_id,
        task_label=task_label,
        target_title=title,
        payload={"track_id": track_id, "mode": mode},
    )
    submit_job(job_id, run_chord_analysis_subprocess, track_id, mode)

    return AnalysisJobCreateResponse(
        job_id=job_id,
        track_id=track_id,
        job_type="analyze_chords",
        status="queued",
        message=f'Started {mode_label} BPM, key modulation & chord analysis for "{title}".',
    )


@router.post("/{track_id}/cancel-analysis", status_code=200)
def cancel_chord_analysis(track_id: str) -> dict:
    """Cancel any active chord analysis job for this track and unlock UI state immediately."""
    _get_track_or_404(track_id)
    return cancel_track_chord_analysis(track_id)


def _queue_lyrics_transcription(
    track_id: str,
    payload: Optional[TranscribeLyricsRequest],
) -> AnalysisJobCreateResponse:
    title = _get_track_or_404(track_id)

    with db_session() as conn:
        active = conn.execute(
            """
            SELECT id, status, message
            FROM jobs
            WHERE track_id = ? AND job_type = 'detect_lyrics'
              AND status IN ('queued', 'running', 'processing')
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (track_id,),
        ).fetchone()
    if active is not None:
        return AnalysisJobCreateResponse(
            job_id=str(active["id"]),
            track_id=track_id,
            job_type="detect_lyrics",
            status=str(active["status"]),
            message=str(active["message"] or f'AI lyrics transcription already running for "{title}".'),
        )

    model_size = payload.model_size if payload else None
    language = payload.language if payload else None
    reference_lyrics = (
        payload.reference_lyrics.strip()
        if payload and payload.reference_lyrics and payload.reference_lyrics.strip()
        else None
    )
    strict_reference = bool(payload.strict_reference) if payload is not None else True
    engine = (
        "classic"
        if payload is not None and str(payload.engine or "").lower() == "classic"
        else "studio_syllable"
    )
    engine_label = "Classic Sync" if engine == "classic" else "Studio Syllable"
    task_label = (
        f"AI Lyrics Re-Sync ({engine_label})"
        if reference_lyrics
        else f"AI Lyrics ({engine_label})"
    )

    job_id = create_job(
        job_type="detect_lyrics",
        message=(
            f'Queued {engine_label} lyrics re-sync from your edits for "{title}"...'
            if reference_lyrics
            else f'Queued {engine_label} AI lyrics detection for "{title}"...'
        ),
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
        job_id,
        run_whisper_transcription_job,
        track_id,
        model_size,
        language,
        reference_lyrics,
        strict_reference,
        engine=engine,
    )

    return AnalysisJobCreateResponse(
        job_id=job_id,
        track_id=track_id,
        job_type="detect_lyrics",
        status="queued",
        message=(
            f'Started AI lyrics detection & alignment for "{title}".'
            if reference_lyrics
            else f'Started AI lyrics transcription for "{title}".'
        ),
    )


@router.post("/{track_id}/transcribe-lyrics", response_model=AnalysisJobCreateResponse, status_code=202)
def transcribe_track_lyrics(
    track_id: str,
    payload: Optional[TranscribeLyricsRequest] = Body(default=None),
) -> AnalysisJobCreateResponse:
    return _queue_lyrics_transcription(track_id, payload)


@router.post("/{track_id}/detect-lyrics", response_model=AnalysisJobCreateResponse, status_code=202)
def detect_track_lyrics_alias(
    track_id: str,
    payload: Optional[TranscribeLyricsRequest] = Body(default=None),
) -> AnalysisJobCreateResponse:
    return _queue_lyrics_transcription(track_id, payload)
