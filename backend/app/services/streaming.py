from pathlib import Path
import re
from typing import Iterator

from fastapi import HTTPException, Request, Response
from fastapi.responses import StreamingResponse

from app.config import AUDIO_MIME_TYPES

CHUNK_SIZE = 65536  # 64 KB chunks
RANGE_HEADER_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def _iter_file_range(file_path: Path, start: int, end: int) -> Iterator[bytes]:
    remaining = end - start + 1
    with file_path.open("rb") as handle:
        handle.seek(start)
        while remaining > 0:
            chunk = handle.read(min(CHUNK_SIZE, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def build_audio_stream_response(file_path: Path, request: Request) -> Response:
    """Serve an audio file with full HTTP Range (206 Partial Content) support."""
    if not file_path.exists() or not file_path.is_file():
        raise HTTPException(status_code=404, detail="Audio file not found on disk.")

    file_size = file_path.stat().st_size
    media_type = AUDIO_MIME_TYPES.get(file_path.suffix.lower(), "application/octet-stream")
    range_header = request.headers.get("range")

    base_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
    }

    if request.method == "HEAD":
        return Response(
            status_code=200,
            media_type=media_type,
            headers={**base_headers, "Content-Length": str(file_size)},
        )

    if not range_header:
        return StreamingResponse(
            _iter_file_range(file_path, 0, max(0, file_size - 1)),
            status_code=200,
            media_type=media_type,
            headers={**base_headers, "Content-Length": str(file_size)},
        )

    match = RANGE_HEADER_RE.match(range_header.strip())
    if not match or file_size == 0:
        raise HTTPException(
            status_code=416,
            detail="Invalid HTTP Range header.",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    start_str, end_str = match.groups()
    if start_str == "" and end_str == "":
        raise HTTPException(
            status_code=416,
            detail="Empty HTTP Range bounds.",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    if start_str == "":
        # Suffix range: bytes=-500 (last 500 bytes)
        suffix_length = int(end_str)
        if suffix_length <= 0:
            raise HTTPException(
                status_code=416,
                detail="Invalid suffix byte length.",
                headers={"Content-Range": f"bytes */{file_size}"},
            )
        start = max(0, file_size - suffix_length)
        end = file_size - 1
    else:
        start = int(start_str)
        end = int(end_str) if end_str != "" else file_size - 1

    if start >= file_size or end < start:
        raise HTTPException(
            status_code=416,
            detail="Requested byte range is outside the audio file size.",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    end = min(end, file_size - 1)
    content_length = end - start + 1

    headers = {
        **base_headers,
        "Content-Range": f"bytes {start}-{end}/{file_size}",
        "Content-Length": str(content_length),
    }

    return StreamingResponse(
        _iter_file_range(file_path, start, end),
        status_code=206,
        media_type=media_type,
        headers=headers,
    )
