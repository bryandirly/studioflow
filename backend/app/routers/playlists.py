from datetime import datetime, timezone
import uuid

from fastapi import APIRouter, HTTPException, Response

from app.database import db_session
from app.routers.tracks import row_to_track_response
from app.schemas import (
    PlaylistAddTrackRequest,
    PlaylistCreateRequest,
    PlaylistReorderRequest,
    PlaylistResponse,
    PlaylistUpdateRequest,
    TrackResponse,
)

router = APIRouter(prefix="/playlists", tags=["Playlists"])


@router.get("", response_model=list[PlaylistResponse])
def list_playlists() -> list[PlaylistResponse]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT p.id, p.name, p.created_at, COUNT(pt.track_id) AS track_count
            FROM playlists p
            LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
            GROUP BY p.id
            ORDER BY p.created_at ASC
            """
        ).fetchall()
    return [
        PlaylistResponse(
            id=row["id"],
            name=row["name"],
            track_count=int(row["track_count"]),
            created_at=row["created_at"],
        )
        for row in rows
    ]


@router.post("", response_model=PlaylistResponse, status_code=201)
def create_playlist(payload: PlaylistCreateRequest) -> PlaylistResponse:
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Playlist name cannot be empty.")

    playlist_id = str(uuid.uuid4())
    created_at = datetime.now(timezone.utc).isoformat()
    with db_session() as conn:
        conn.execute(
            "INSERT INTO playlists (id, name, created_at) VALUES (?, ?, ?)",
            (playlist_id, name, created_at),
        )
    return PlaylistResponse(id=playlist_id, name=name, track_count=0, created_at=created_at)


@router.patch("/{playlist_id}", response_model=PlaylistResponse)
def update_playlist(playlist_id: str, payload: PlaylistUpdateRequest) -> PlaylistResponse:
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Playlist name cannot be empty.")

    with db_session() as conn:
        existing = conn.execute("SELECT id, created_at FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        conn.execute("UPDATE playlists SET name = ? WHERE id = ?", (name, playlist_id))
        count_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM playlist_tracks WHERE playlist_id = ?",
            (playlist_id,),
        ).fetchone()

    return PlaylistResponse(
        id=playlist_id,
        name=name,
        track_count=int(count_row["cnt"]),
        created_at=existing["created_at"],
    )


@router.delete("/{playlist_id}", status_code=204)
def delete_playlist(playlist_id: str) -> Response:
    with db_session() as conn:
        existing = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")
        conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))
    return Response(status_code=204)


@router.get("/{playlist_id}/tracks", response_model=list[TrackResponse])
def list_playlist_tracks(playlist_id: str) -> list[TrackResponse]:
    with db_session() as conn:
        existing = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        rows = conn.execute(
            """
            SELECT t.*
            FROM tracks t
            INNER JOIN playlist_tracks pt ON pt.track_id = t.id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC
            """,
            (playlist_id,),
        ).fetchall()
    return [row_to_track_response(row) for row in rows]


@router.post("/{playlist_id}/tracks", status_code=201)
def add_track_to_playlist(playlist_id: str, payload: PlaylistAddTrackRequest) -> dict[str, str]:
    with db_session() as conn:
        playlist = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if playlist is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        track = conn.execute("SELECT id FROM tracks WHERE id = ?", (payload.track_id,)).fetchone()
        if track is None:
            raise HTTPException(status_code=404, detail="Track not found.")

        already = conn.execute(
            "SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?",
            (playlist_id, payload.track_id),
        ).fetchone()
        if already is not None:
            return {"status": "already_in_playlist"}

        max_pos_row = conn.execute(
            "SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_tracks WHERE playlist_id = ?",
            (playlist_id,),
        ).fetchone()
        next_pos = int(max_pos_row["max_pos"]) + 1

        conn.execute(
            "INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)",
            (playlist_id, payload.track_id, next_pos),
        )
    return {"status": "added"}


@router.delete("/{playlist_id}/tracks/{track_id}", status_code=204)
def remove_track_from_playlist(playlist_id: str, track_id: str) -> Response:
    with db_session() as conn:
        playlist = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if playlist is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?",
            (playlist_id, track_id),
        )
        # Re-normalize remaining track positions cleanly
        remaining = conn.execute(
            "SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC",
            (playlist_id,),
        ).fetchall()
        for idx, row in enumerate(remaining):
            conn.execute(
                "UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?",
                (idx, playlist_id, row["track_id"]),
            )
    return Response(status_code=204)


@router.put("/{playlist_id}/reorder", response_model=list[TrackResponse])
def reorder_playlist_tracks(playlist_id: str, payload: PlaylistReorderRequest) -> list[TrackResponse]:
    with db_session() as conn:
        playlist = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if playlist is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        existing_rows = conn.execute(
            "SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC",
            (playlist_id,),
        ).fetchall()
        existing_ids = [r["track_id"] for r in existing_rows]

        # Keep valid provided order, append any omitted existing tracks to avoid accidental data loss
        seen: set[str] = set()
        new_order: list[str] = []
        for tid in payload.track_ids:
            if tid in existing_ids and tid not in seen:
                new_order.append(tid)
                seen.add(tid)
        for tid in existing_ids:
            if tid not in seen:
                new_order.append(tid)

        for idx, tid in enumerate(new_order):
            conn.execute(
                "UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?",
                (idx, playlist_id, tid),
            )

        rows = conn.execute(
            """
            SELECT t.*
            FROM tracks t
            INNER JOIN playlist_tracks pt ON pt.track_id = t.id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC
            """,
            (playlist_id,),
        ).fetchall()
    return [row_to_track_response(row) for row in rows]
