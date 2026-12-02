from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException

from app.schemas import DownloadCreateRequest, DownloadCreateResponse
from app.services.downloader import detect_url_source, run_download_job
from app.services.job_queue import create_job, submit_job

router = APIRouter(prefix="/downloads", tags=["Downloads"])


@router.post("", response_model=DownloadCreateResponse, status_code=202)
def enqueue_download(payload: DownloadCreateRequest) -> DownloadCreateResponse:
    url = payload.url.strip()
    try:
        source, kind = detect_url_source(url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    label = f"{source.capitalize()} {kind}"
    task_label = f"{source.capitalize()} Import"
    host = urlparse(url).netloc or url[:60]
    initial_msg = f"Queued {label} download..."
    job_id = create_job(
        job_type="download",
        message=initial_msg,
        task_label=task_label,
        target_title=host,
        payload={"url": url, "source": source, "kind": kind},
    )
    submit_job(job_id, run_download_job, url, source, kind)

    return DownloadCreateResponse(
        job_id=job_id,
        source=source,
        kind=kind,
        status="queued",
        message=initial_msg,
    )
