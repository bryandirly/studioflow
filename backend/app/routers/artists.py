import re
from typing import Optional

from fastapi import APIRouter

from app.database import db_session
from app.schemas import ArtistSummary

router = APIRouter(prefix="/artists", tags=["Artists"])


def normalize_artist_name(artist: Optional[str]) -> str:
    """Collapse internal/edge whitespace and apply 'Unknown Artist' fallback."""
    cleaned = re.sub(r"\s+", " ", (artist or "").strip())
    return cleaned if cleaned else "Unknown Artist"


def normalize_artist_key(artist: Optional[str]) -> str:
    """Return case-insensitive normalized grouping key for an artist name."""
    return normalize_artist_name(artist).lower()


@router.get("", response_model=list[ArtistSummary])
def list_artists() -> list[ArtistSummary]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT id, artist, duration_sec, cover_path
            FROM tracks
            ORDER BY created_at DESC
            """
        ).fetchall()

    grouped: dict[str, dict[str, object]] = {}
    for row in rows:
        display_name = normalize_artist_name(row["artist"])
        key = display_name.lower()
        entry = grouped.get(key)
        cover_url = f"/api/tracks/{row['id']}/cover" if row["cover_path"] else None

        if entry is None:
            grouped[key] = {
                "key": key,
                "name": display_name,
                "track_count": 1,
                "total_duration_sec": float(row["duration_sec"] or 0.0),
                "cover_url": cover_url,
            }
        else:
            entry["track_count"] = int(entry["track_count"]) + 1
            entry["total_duration_sec"] = float(entry["total_duration_sec"]) + float(
                row["duration_sec"] or 0.0
            )
            if not entry["cover_url"] and cover_url:
                entry["cover_url"] = cover_url

    summaries = [
        ArtistSummary(
            key=str(item["key"]),
            name=str(item["name"]),
            track_count=int(item["track_count"]),
            total_duration_sec=float(item["total_duration_sec"]),
            cover_url=item["cover_url"] if isinstance(item["cover_url"], str) else None,
        )
        for item in grouped.values()
    ]

    # Sort alphabetically while keeping "Unknown Artist" neatly at the end
    summaries.sort(key=lambda a: (a.key == "unknown artist", a.key))
    return summaries
