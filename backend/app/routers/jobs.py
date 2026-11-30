from fastapi import APIRouter, HTTPException

from app.database import db_session
from app.schemas import JobResponse

router = APIRouter(prefix="/jobs", tags=["Jobs"])


@router.get("", response_model=list[JobResponse])
def list_jobs(limit: int = 50) -> list[JobResponse]:
    clamped = max(1, min(limit, 200))
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?",
            (clamped,),
        ).fetchall()
    return [JobResponse(**dict(row)) for row in rows]


@router.get("/{job_id}", response_model=JobResponse)
def get_job(job_id: str) -> JobResponse:
    with db_session() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return JobResponse(**dict(row))
