from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
import logging
import os
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import traceback
from typing import Any, Callable, Optional
import uuid

from app.database import db_session

logger = logging.getLogger("studioflow.jobs")

ACTIVE_JOB_STATUSES = ("queued", "downloading", "processing", "running")
TERMINAL_JOB_STATUSES = ("completed", "failed", "canceled")
RETRYABLE_JOB_TYPES = {
    "analyze_chords",
    "detect_lyrics",
    "separate_stems",
    "generate_sheet",
    "download",
    "genre_classify",
}

DEFAULT_TASK_LABELS: dict[str, str] = {
    "analyze_chords": "Chord Analysis",
    "detect_lyrics": "AI Lyrics Sync",
    "separate_stems": "6-Stem Separation",
    "generate_sheet": "Sheet Music Generation",
    "download": "URL Import",
    "genre_classify": "Auto-Classify Genres",
}


class JobCanceledError(RuntimeError):
    """Raised internally by background workers when a job is canceled by the user."""


@dataclass
class _JobControl:
    cancel_event: threading.Event = field(default_factory=threading.Event)
    processes: list[subprocess.Popen[Any]] = field(default_factory=list)
    started_at: float = field(default_factory=time.monotonic)


_executor: Optional[ThreadPoolExecutor] = None
_registry_lock = threading.Lock()
_active_controls: dict[str, _JobControl] = {}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _release_gpu_memory_if_loaded() -> None:
    """Release cached CUDA memory safely without importing PyTorch on cold paths."""
    torch_mod = sys.modules.get("torch")
    if torch_mod is None:
        return
    try:
        if torch_mod.cuda.is_available():
            torch_mod.cuda.empty_cache()
    except Exception:
        pass


def get_executor() -> ThreadPoolExecutor:
    global _executor
    if _executor is None:
        _executor = ThreadPoolExecutor(max_workers=3, thread_name_prefix="studioflow-worker")
    return _executor


def terminate_process_tree(proc: subprocess.Popen[Any]) -> None:
    """Terminate a child subprocess and any spawned descendants cleanly across Linux/Windows."""
    if proc is None:
        return
    try:
        if proc.poll() is not None:
            return
    except Exception:
        return

    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
                timeout=5,
            )
            return
        # POSIX: terminate entire process group when launched with start_new_session=True
        try:
            pgid = os.getpgid(proc.pid)
            if pgid != os.getpgid(0):
                os.killpg(pgid, signal.SIGTERM)
            else:
                proc.terminate()
        except Exception:
            proc.terminate()

        try:
            proc.wait(timeout=2.0)
            return
        except subprocess.TimeoutExpired:
            pass

        try:
            pgid = os.getpgid(proc.pid)
            if pgid != os.getpgid(0):
                os.killpg(pgid, signal.SIGKILL)
            else:
                proc.kill()
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    except Exception as exc:
        logger.debug("Process termination ignored error for pid=%s: %s", getattr(proc, "pid", None), exc)


def shutdown_executor() -> None:
    global _executor
    with _registry_lock:
        controls = list(_active_controls.values())
        _active_controls.clear()
    for ctrl in controls:
        ctrl.cancel_event.set()
        for proc in list(ctrl.processes):
            terminate_process_tree(proc)
    if _executor is not None:
        _executor.shutdown(wait=False, cancel_futures=True)
        _executor = None


def _get_or_create_control(job_id: str) -> _JobControl:
    with _registry_lock:
        ctrl = _active_controls.get(job_id)
        if ctrl is None:
            ctrl = _JobControl()
            _active_controls[job_id] = ctrl
        return ctrl


def register_job_process(job_id: str, proc: subprocess.Popen[Any]) -> None:
    """Attach a spawned child subprocess to `job_id` so Cancel can terminate it immediately."""
    if not job_id:
        return
    with _registry_lock:
        ctrl = _active_controls.get(job_id)
        if ctrl is None:
            ctrl = _JobControl()
            _active_controls[job_id] = ctrl
        already_canceled = ctrl.cancel_event.is_set()
        if not already_canceled:
            ctrl.processes.append(proc)
    if already_canceled:
        terminate_process_tree(proc)
        raise JobCanceledError("Canceled by user.")


def unregister_job_process(job_id: str, proc: subprocess.Popen[Any]) -> None:
    if not job_id:
        return
    with _registry_lock:
        ctrl = _active_controls.get(job_id)
        if ctrl is not None:
            ctrl.processes = [p for p in ctrl.processes if p is not proc]


def is_job_canceled(job_id: Optional[str]) -> bool:
    """Check both in-process cancel event and SQLite status (supports subprocess workers)."""
    if not job_id:
        return False
    with _registry_lock:
        ctrl = _active_controls.get(job_id)
        if ctrl is not None and ctrl.cancel_event.is_set():
            return True
    try:
        with db_session() as conn:
            row = conn.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
        return row is not None and str(row["status"]) == "canceled"
    except Exception:
        return False


def check_job_canceled(job_id: Optional[str]) -> None:
    if is_job_canceled(job_id):
        raise JobCanceledError("Canceled by user.")


def _heal_orphaned_track_statuses(
    conn: sqlite3.Connection,
    *,
    track_id: Optional[str] = None,
    mode: Optional[str] = None,
    reset_reason: Optional[str] = None,
    fallback_status: str = "failed",
) -> None:
    """Reset orphaned `running`/`queued` track analysis or stem states cleanly.

    Preserves `completed` status if valid chords or stems were already saved earlier so
    re-analysis cancellations/restarts never wipe previously working data.
    """
    if track_id:
        if mode in ("normal", "detailed"):
            conn.execute(
                """
                UPDATE track_chord_analyses
                SET analysis_status = CASE
                        WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN 'completed'
                        ELSE ?
                    END,
                    analysis_error = CASE
                        WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN NULL
                        ELSE ?
                    END
                WHERE track_id = ? AND mode = ? AND analysis_status IN ('running', 'queued')
                """,
                (fallback_status, reset_reason, track_id, mode),
            )
        else:
            conn.execute(
                """
                UPDATE track_chord_analyses
                SET analysis_status = CASE
                        WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN 'completed'
                        ELSE ?
                    END,
                    analysis_error = CASE
                        WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN NULL
                        ELSE ?
                    END
                WHERE track_id = ? AND analysis_status IN ('running', 'queued')
                """,
                (fallback_status, reset_reason, track_id),
            )
        conn.execute(
            """
            UPDATE track_analysis
            SET analysis_status = CASE
                    WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN 'completed'
                    ELSE ?
                END,
                analysis_error = CASE
                    WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN NULL
                    ELSE ?
                END
            WHERE track_id = ? AND analysis_status IN ('running', 'queued')
            """,
            (fallback_status, reset_reason, track_id),
        )
        conn.execute(
            """
            UPDATE track_stems
            SET status = CASE
                    WHEN stems_json IS NOT NULL AND stems_json != '' AND stems_json != '{}' THEN 'completed'
                    ELSE ?
                END,
                error = CASE
                    WHEN stems_json IS NOT NULL AND stems_json != '' AND stems_json != '{}' THEN NULL
                    ELSE ?
                END
            WHERE track_id = ? AND status IN ('running', 'queued')
            """,
            (fallback_status, reset_reason, track_id),
        )
        return

    # Global startup sweep across all tracks
    conn.execute(
        """
        UPDATE track_chord_analyses
        SET analysis_status = CASE
                WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN 'completed'
                ELSE ?
            END,
            analysis_error = CASE
                WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN NULL
                ELSE ?
            END
        WHERE analysis_status IN ('running', 'queued')
        """,
        (fallback_status, reset_reason),
    )
    conn.execute(
        """
        UPDATE track_analysis
        SET analysis_status = CASE
                WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN 'completed'
                ELSE ?
            END,
            analysis_error = CASE
                WHEN chords_json IS NOT NULL AND chords_json != '' AND chords_json != '[]' THEN NULL
                ELSE ?
            END
        WHERE analysis_status IN ('running', 'queued')
        """,
        (fallback_status, reset_reason),
    )
    conn.execute(
        """
        UPDATE track_stems
        SET status = CASE
                WHEN stems_json IS NOT NULL AND stems_json != '' AND stems_json != '{}' THEN 'completed'
                ELSE ?
            END,
            error = CASE
                WHEN stems_json IS NOT NULL AND stems_json != '' AND stems_json != '{}' THEN NULL
                ELSE ?
            END
        WHERE status IN ('running', 'queued')
        """,
        (fallback_status, reset_reason),
    )


def recover_interrupted_jobs() -> int:
    """Recover stale in-progress jobs & orphaned track analysis/stems statuses on startup.

    Preserves each job's `task_label`, `target_title`, `track_id`, and `payload_json`
    so interrupted jobs remain identifiable and directly retryable after reopening the app.
    """
    now = _now_iso()
    reason = "Interrupted when app closed — click Retry to run again."
    with db_session() as conn:
        cur = conn.execute(
            """
            UPDATE jobs
            SET status = 'failed',
                error_message = ?,
                message = ?,
                updated_at = ?
            WHERE status IN ('queued', 'downloading', 'processing', 'running')
            """,
            (reason, reason, now),
        )
        recovered_count = int(cur.rowcount or 0)
        _heal_orphaned_track_statuses(
            conn,
            reset_reason="Interrupted when app closed — click Analyze to retry.",
            fallback_status="failed",
        )
    if recovered_count > 0:
        logger.info("Recovered %d interrupted background job(s) from previous session.", recovered_count)
    return recovered_count


def _parse_payload_dict(payload_json: Optional[str]) -> Optional[dict[str, Any]]:
    if not payload_json:
        return None
    try:
        parsed = json.loads(payload_json)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _is_retryable_job(
    status: str,
    job_type: str,
    payload_json: Optional[str],
    track_id: Optional[str] = None,
) -> bool:
    if status not in ("failed", "canceled"):
        return False
    if job_type not in RETRYABLE_JOB_TYPES:
        return False
    payload = _parse_payload_dict(payload_json)
    if job_type == "genre_classify":
        return True
    if job_type == "download":
        return bool(payload and str(payload.get("url") or "").strip())
    if job_type == "generate_sheet":
        return bool(
            payload
            and str(payload.get("track_id") or track_id or "").strip()
            and str(payload.get("instrument") or "").strip()
        )
    # analyze_chords, detect_lyrics, separate_stems (supports both v1.0.4 payloads and legacy rows with track_id)
    tid = (payload.get("track_id") if payload else None) or track_id
    return bool(str(tid or "").strip())


def build_job_response_dict(
    row: sqlite3.Row | dict[str, Any],
    *,
    track_title_fallback: Optional[str] = None,
) -> dict[str, Any]:
    """Build normalized JobResponse fields with clean fallbacks for legacy pre-v1.0.4 rows."""
    data = dict(row)
    job_type = str(data.get("job_type") or "")
    status = str(data.get("status") or "queued")
    payload_json = data.get("payload_json")
    payload = _parse_payload_dict(payload_json)

    task_label = (data.get("task_label") or "").strip()
    if not task_label:
        if job_type == "analyze_chords" and payload:
            mode = str(payload.get("mode") or "normal")
            task_label = "Chord Analysis (Detailed)" if mode == "detailed" else "Chord Analysis (Normal)"
        elif job_type == "separate_stems" and payload:
            q = str(payload.get("quality") or "clean")
            task_label = "6-Stem Separation (Clean)" if q == "clean" else "6-Stem Separation (Fast)"
        elif job_type == "download" and payload:
            src = str(payload.get("source") or "").capitalize()
            task_label = f"{src} Import" if src else "URL Import"
        else:
            task_label = DEFAULT_TASK_LABELS.get(job_type, job_type.replace("_", " ").title() or "Background Task")

    target_title = (data.get("target_title") or "").strip()
    if not target_title:
        joined_title = (data.get("joined_track_title") or track_title_fallback or "").strip()
        if joined_title:
            target_title = joined_title
        elif job_type == "genre_classify":
            target_title = "Library"
        elif job_type == "download" and payload and payload.get("url"):
            target_title = str(payload["url"])[:80]

    error_message = (data.get("error_message") or "").strip() or None
    message = (data.get("message") or "").strip() or None
    if status in ("failed", "canceled") and not error_message and message:
        error_message = message

    return {
        "id": str(data["id"]),
        "track_id": data.get("track_id"),
        "job_type": job_type,
        "status": status,
        "progress": int(data.get("progress") or 0),
        "task_label": task_label,
        "target_title": target_title or None,
        "message": message,
        "error_message": error_message,
        "can_retry": _is_retryable_job(
            status,
            job_type,
            payload_json,
            track_id=data.get("track_id"),
        ),
        "created_at": str(data["created_at"]),
        "updated_at": str(data["updated_at"]),
    }


def create_job(
    job_type: str,
    message: str = "Queued",
    track_id: Optional[str] = None,
    *,
    task_label: Optional[str] = None,
    target_title: Optional[str] = None,
    payload: Optional[dict[str, Any]] = None,
) -> str:
    job_id = str(uuid.uuid4())
    now = _now_iso()
    resolved_label = (task_label or "").strip() or DEFAULT_TASK_LABELS.get(
        job_type,
        job_type.replace("_", " ").title(),
    )
    resolved_target = (target_title or "").strip() or None
    payload_json = json.dumps(payload, ensure_ascii=False) if payload is not None else None

    with db_session() as conn:
        if resolved_target is None and track_id:
            trow = conn.execute("SELECT title FROM tracks WHERE id = ?", (track_id,)).fetchone()
            if trow is not None and trow["title"]:
                resolved_target = str(trow["title"]).strip()
        conn.execute(
            """
            INSERT INTO jobs (
                id, track_id, job_type, status, progress, message,
                task_label, target_title, payload_json, error_message,
                created_at, updated_at
            )
            VALUES (?, ?, ?, 'queued', 0, ?, ?, ?, ?, NULL, ?, ?)
            """,
            (
                job_id,
                track_id,
                job_type,
                message,
                resolved_label,
                resolved_target,
                payload_json,
                now,
                now,
            ),
        )
    _get_or_create_control(job_id)
    return job_id


def update_job(
    job_id: str,
    *,
    status: Optional[str] = None,
    progress: Optional[int] = None,
    message: Optional[str] = None,
    error_message: Optional[str] = None,
    task_label: Optional[str] = None,
    target_title: Optional[str] = None,
    track_id: Optional[str] = None,
    allow_overwrite_canceled: bool = False,
) -> None:
    fields: list[str] = ["updated_at = ?"]
    values: list[Any] = [_now_iso()]

    if status is not None:
        fields.append("status = ?")
        values.append(status)
    if progress is not None:
        fields.append("progress = ?")
        values.append(max(0, min(100, int(progress))))
    if message is not None:
        fields.append("message = ?")
        values.append(message)
    if error_message is not None:
        fields.append("error_message = ?")
        values.append(error_message)
    elif status == "failed" and message is not None:
        fields.append("error_message = ?")
        values.append(message)
    if task_label is not None:
        fields.append("task_label = ?")
        values.append(task_label)
    if target_title is not None:
        fields.append("target_title = ?")
        values.append(target_title)
    if track_id is not None:
        fields.append("track_id = ?")
        values.append(track_id)

    values.append(job_id)
    guard = "" if allow_overwrite_canceled else " AND status != 'canceled'"
    sql = f"UPDATE jobs SET {', '.join(fields)} WHERE id = ?{guard}"
    with db_session() as conn:
        conn.execute(sql, values)


def cancel_job(job_id: str, reason: str = "Canceled by user.") -> Optional[dict[str, Any]]:
    """Cancel an active job immediately, terminate child processes, and unlock track UI state."""
    with _registry_lock:
        ctrl = _active_controls.get(job_id)
        if ctrl is None:
            ctrl = _JobControl()
            _active_controls[job_id] = ctrl
        ctrl.cancel_event.set()
        procs_to_kill = list(ctrl.processes)

    now = _now_iso()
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
        if row is None:
            return None

        current_status = str(row["status"])
        if current_status in ACTIVE_JOB_STATUSES:
            conn.execute(
                """
                UPDATE jobs
                SET status = 'canceled',
                    error_message = ?,
                    message = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (reason, reason, now, job_id),
            )
            payload = _parse_payload_dict(row["payload_json"])
            mode = str(payload.get("mode")) if payload and payload.get("mode") else None
            if row["track_id"]:
                _heal_orphaned_track_statuses(
                    conn,
                    track_id=str(row["track_id"]),
                    mode=mode if row["job_type"] == "analyze_chords" else None,
                    reset_reason=None,
                    fallback_status="idle",
                )

        updated = conn.execute(
            """
            SELECT j.*, t.title AS joined_track_title
            FROM jobs j
            LEFT JOIN tracks t ON t.id = j.track_id
            WHERE j.id = ?
            """,
            (job_id,),
        ).fetchone()

    for proc in procs_to_kill:
        terminate_process_tree(proc)

    return build_job_response_dict(updated) if updated is not None else None


def cancel_track_chord_analysis(track_id: str) -> dict[str, Any]:
    """Cancel any active chord analysis job for `track_id` and heal orphaned DB states."""
    canceled_ids: list[str] = []
    with db_session() as conn:
        active_rows = conn.execute(
            """
            SELECT id FROM jobs
            WHERE track_id = ? AND job_type = 'analyze_chords'
              AND status IN ('queued', 'downloading', 'processing', 'running')
            """,
            (track_id,),
        ).fetchall()

    for row in active_rows:
        jid = str(row["id"])
        if cancel_job(jid) is not None:
            canceled_ids.append(jid)

    # Always heal any orphaned running/queued status in track_chord_analyses even if no job existed
    with db_session() as conn:
        _heal_orphaned_track_statuses(
            conn,
            track_id=track_id,
            reset_reason=None,
            fallback_status="idle",
        )

    return {"track_id": track_id, "canceled_job_ids": canceled_ids}


def submit_job(job_id: str, fn: Callable[..., None], *args: Any, **kwargs: Any) -> None:
    """Execute a background task in a worker thread with cancellation & BaseException safety."""
    _get_or_create_control(job_id)

    def _runner() -> None:
        try:
            check_job_canceled(job_id)
            fn(job_id, *args, **kwargs)
        except JobCanceledError:
            logger.info("Background job %s canceled cleanly.", job_id)
            try:
                update_job(
                    job_id,
                    status="canceled",
                    message="Canceled by user.",
                    error_message="Canceled by user.",
                    allow_overwrite_canceled=True,
                )
            except Exception:
                logger.debug("Failed to update canceled state for %s", job_id)
        except BaseException as exc:
            if is_job_canceled(job_id):
                logger.info("Background job %s exited after cancellation (%s).", job_id, exc)
                return
            logger.error("Background job %s failed:\n%s", job_id, traceback.format_exc())
            clean_msg = str(exc).strip() or "Background task failed unexpectedly. Check backend logs."
            if len(clean_msg) > 400:
                clean_msg = clean_msg[:397] + "..."
            try:
                update_job(
                    job_id,
                    status="failed",
                    message=clean_msg,
                    error_message=clean_msg,
                )
            except Exception:
                logger.exception("Failed to record job failure state for %s", job_id)
        finally:
            _release_gpu_memory_if_loaded()
            with _registry_lock:
                _active_controls.pop(job_id, None)

    get_executor().submit(_runner)
