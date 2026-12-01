from fastapi import APIRouter

from app.database import db_session
from app.routers.tracks import TRACK_PUBLIC_COLUMNS, row_to_track_response
from app.schemas import ArtistSummary, TrackResponse
from app.services.artist_parser import (
    artist_matches,
    choose_preferred_display_name,
    normalize_artist_key,
    normalize_artist_name,
    split_artists,
)

router = APIRouter(prefix="/artists", tags=["Artists"])


@router.get("", response_model=list[ArtistSummary])
def list_artists() -> list[ArtistSummary]:
    """
    Aggregate tracks by individual parsed artists (splitting multi-artist collaborations
    while protecting allowlisted bands/duos like 'Earth, Wind & Fire' and 'Simon & Garfunkel').
    """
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
        individual_artists = split_artists(row["artist"])
        cover_url = f"/api/tracks/{row['id']}/cover" if row["cover_path"] else None
        dur = float(row["duration_sec"] or 0.0)

        for artist_name in individual_artists:
            key = normalize_artist_key(artist_name)
            entry = grouped.get(key)
            if entry is None:
                grouped[key] = {
                    "key": key,
                    "name": artist_name,
                    "track_count": 1,
                    "total_duration_sec": dur,
                    "cover_url": cover_url,
                }
            else:
                entry["name"] = choose_preferred_display_name(str(entry["name"]), artist_name)
                entry["track_count"] = int(entry["track_count"]) + 1
                entry["total_duration_sec"] = float(entry["total_duration_sec"]) + dur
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


@router.get("/{artist_name}/tracks", response_model=list[TrackResponse])
def list_artist_tracks(artist_name: str) -> list[TrackResponse]:
    """Return all tracks where the exact parsed individual artist matches `artist_name`."""
    with db_session() as conn:
        rows = conn.execute(
            f"SELECT {TRACK_PUBLIC_COLUMNS} FROM tracks ORDER BY created_at DESC"
        ).fetchall()
    matched = [row for row in rows if artist_matches(row["artist"], artist_name)]
    return [row_to_track_response(row) for row in matched]


__all__ = [
    "router",
    "normalize_artist_name",
    "normalize_artist_key",
    "split_artists",
    "artist_matches",
]
