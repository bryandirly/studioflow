from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import logging
import traceback
from typing import Any, Callable, Optional
import uuid

from app.database import db_session

logger = logging.getLogger("studioflow.jobs")

_executor: Optional[ThreadPoolExecutor] = None


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_executor() -> ThreadPoolExecutor:
    global _executor
    if _executor is None:
        _executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="studioflow-worker")
    return _executor


def shutdown_executor() -> None:
    global _executor
    if _executor is not None:
        _executor.shutdown(wait=False, cancel_futures=True)
        _executor = None


def recover_interrupted_jobs() -> None:
    """Mark stale in-progress jobs from prior server runs as failed."""
    now = _now_iso()
    with db_session() as conn:
        conn.execute(
            """
            UPDATE jobs
            SET status = 'failed',
                message = 'Interrupted because the backend server restarted.',
                updated_at = ?
            WHERE status IN ('queued', 'downloading', 'processing', 'running')
            """,
            (now,),
        )


def create_job(
    job_type: str,
    message: str = "Queued",
    track_id: Optional[str] = None,
) -> str:
    job_id = str(uuid.uuid4())
    now = _now_iso()
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO jobs (id, track_id, job_type, status, progress, message, created_at, updated_at)
            VALUES (?, ?, ?, 'queued', 0, ?, ?, ?)
            """,
            (job_id, track_id, job_type, message, now, now),
        )
    return job_id


def update_job(
    job_id: str,
    *,
    status: Optional[str] = None,
    progress: Optional[int] = None,
    message: Optional[str] = None,
    track_id: Optional[str] = None,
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
    if track_id is not None:
        fields.append("track_id = ?")
        values.append(track_id)

    values.append(job_id)
    sql = f"UPDATE jobs SET {', '.join(fields)} WHERE id = ?"
    with db_session() as conn:
        conn.execute(sql, values)


def submit_job(job_id: str, fn: Callable[..., None], *args: Any, **kwargs: Any) -> None:
    """Execute a background task in a worker thread without blocking FastAPI."""

    def _runner() -> None:
        try:
            fn(job_id, *args, **kwargs)
        except Exception as exc:
            logger.error("Background job %s failed:\n%s", job_id, traceback.format_exc())
            clean_msg = str(exc).strip() or "Download failed unexpectedly. Check backend logs."
            if len(clean_msg) > 400:
                clean_msg = clean_msg[:397] + "..."
            try:
                update_job(job_id, status="failed", message=clean_msg)
            except Exception:
                logger.exception("Failed to record job failure state for %s", job_id)

    get_executor().submit(_runner)
