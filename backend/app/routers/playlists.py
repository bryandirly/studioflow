from datetime import datetime, timezone
import sqlite3
from typing import Optional
import uuid

from fastapi import APIRouter, HTTPException, Response

from app.database import db_session
from app.routers.tracks import TRACK_PUBLIC_COLUMNS_T, row_to_track_response
from app.schemas import (
    PlaylistAddTrackRequest,
    PlaylistCreateRequest,
    PlaylistDetailResponse,
    PlaylistReorderRequest,
    PlaylistResponse,
    PlaylistUpdateRequest,
    TrackResponse,
)

router = APIRouter(prefix="/playlists", tags=["Playlists"])


def _fetch_playlist_cover_urls(conn: sqlite3.Connection, playlist_ids: Optional[list[str]] = None) -> dict[str, list[str]]:
    """Return up to 4 representative unique cover URLs per playlist ordered by track position."""
    if playlist_ids is not None and not playlist_ids:
        return {}

    if playlist_ids is None:
        rows = conn.execute(
            """
            SELECT pt.playlist_id, t.id AS track_id, t.cover_path
            FROM playlist_tracks pt
            INNER JOIN tracks t ON t.id = pt.track_id
            WHERE t.cover_path IS NOT NULL AND TRIM(t.cover_path) != ''
            ORDER BY pt.playlist_id ASC, pt.position ASC
            """
        ).fetchall()
    else:
        placeholders = ",".join("?" for _ in playlist_ids)
        rows = conn.execute(
            f"""
            SELECT pt.playlist_id, t.id AS track_id, t.cover_path
            FROM playlist_tracks pt
            INNER JOIN tracks t ON t.id = pt.track_id
            WHERE pt.playlist_id IN ({placeholders})
              AND t.cover_path IS NOT NULL AND TRIM(t.cover_path) != ''
            ORDER BY pt.playlist_id ASC, pt.position ASC
            """,
            playlist_ids,
        ).fetchall()

    covers_by_pl: dict[str, list[str]] = {}
    for row in rows:
        pid = row["playlist_id"]
        urls = covers_by_pl.setdefault(pid, [])
        if len(urls) >= 4:
            continue
        url = f"/api/tracks/{row['track_id']}/cover"
        if url not in urls:
            urls.append(url)
    return covers_by_pl


def _build_playlist_summary(
    conn: sqlite3.Connection,
    playlist_id: str,
) -> Optional[PlaylistResponse]:
    row = conn.execute(
        """
        SELECT
            p.id,
            p.name,
            COALESCE(p.description, '') AS description,
            p.created_at,
            COALESCE(p.updated_at, p.created_at) AS updated_at,
            COUNT(pt.track_id) AS track_count,
            COALESCE(SUM(t.duration_sec), 0.0) AS total_duration_sec
        FROM playlists p
        LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
        LEFT JOIN tracks t ON t.id = pt.track_id
        WHERE p.id = ?
        GROUP BY p.id
        """,
        (playlist_id,),
    ).fetchone()
    if row is None:
        return None
    covers = _fetch_playlist_cover_urls(conn, [playlist_id]).get(playlist_id, [])
    return PlaylistResponse(
        id=row["id"],
        name=row["name"],
        description=row["description"] or "",
        track_count=int(row["track_count"]),
        total_duration_sec=round(float(row["total_duration_sec"] or 0.0), 3),
        cover_urls=covers,
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def find_or_create_playlist_and_link_tracks(
    name: str,
    description: str,
    track_ids: list[str],
) -> tuple[str, str, int]:
    """
    Find an existing StudioFlow playlist matching `name` (case-insensitive) or create one,
    then append all `track_ids` in exact source order without duplicates.
    Returns `(playlist_id, final_playlist_name, newly_linked_count)`.
    """
    clean_name = (name or "").strip()[:120] or "Imported Playlist"
    clean_desc = (description or "").strip()[:500]
    now = datetime.now(timezone.utc).isoformat()

    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, name, description FROM playlists WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1",
            (clean_name,),
        ).fetchone()
        if existing is not None:
            playlist_id = existing["id"]
            final_name = existing["name"]
            if clean_desc and not (existing["description"] or "").strip():
                conn.execute(
                    "UPDATE playlists SET description = ?, updated_at = ? WHERE id = ?",
                    (clean_desc, now, playlist_id),
                )
        else:
            playlist_id = str(uuid.uuid4())
            final_name = clean_name
            conn.execute(
                """
                INSERT INTO playlists (id, name, description, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (playlist_id, final_name, clean_desc, now, now),
            )

        max_pos_row = conn.execute(
            "SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_tracks WHERE playlist_id = ?",
            (playlist_id,),
        ).fetchone()
        next_pos = int(max_pos_row["max_pos"]) + 1

        existing_set = {
            r["track_id"]
            for r in conn.execute(
                "SELECT track_id FROM playlist_tracks WHERE playlist_id = ?",
                (playlist_id,),
            ).fetchall()
        }

        linked = 0
        seen_in_batch: set[str] = set()
        for tid in track_ids:
            if not tid or tid in existing_set or tid in seen_in_batch:
                continue
            track_exists = conn.execute("SELECT 1 FROM tracks WHERE id = ?", (tid,)).fetchone()
            if track_exists is None:
                continue
            conn.execute(
                """
                INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
                VALUES (?, ?, ?, ?)
                """,
                (playlist_id, tid, next_pos, now),
            )
            next_pos += 1
            linked += 1
            seen_in_batch.add(tid)

        conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))

    return playlist_id, final_name, linked


@router.get("", response_model=list[PlaylistResponse])
def list_playlists() -> list[PlaylistResponse]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT
                p.id,
                p.name,
                COALESCE(p.description, '') AS description,
                p.created_at,
                COALESCE(p.updated_at, p.created_at) AS updated_at,
                COUNT(pt.track_id) AS track_count,
                COALESCE(SUM(t.duration_sec), 0.0) AS total_duration_sec
            FROM playlists p
            LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
            LEFT JOIN tracks t ON t.id = pt.track_id
            GROUP BY p.id
            ORDER BY p.created_at ASC
            """
        ).fetchall()
        covers_map = _fetch_playlist_cover_urls(conn)

    return [
        PlaylistResponse(
            id=row["id"],
            name=row["name"],
            description=row["description"] or "",
            track_count=int(row["track_count"]),
            total_duration_sec=round(float(row["total_duration_sec"] or 0.0), 3),
            cover_urls=covers_map.get(row["id"], []),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )
        for row in rows
    ]


@router.post("", response_model=PlaylistResponse, status_code=201)
def create_playlist(payload: PlaylistCreateRequest) -> PlaylistResponse:
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Playlist name cannot be empty.")
    description = (payload.description or "").strip()

    playlist_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO playlists (id, name, description, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (playlist_id, name, description, now, now),
        )
    return PlaylistResponse(
        id=playlist_id,
        name=name,
        description=description,
        track_count=0,
        total_duration_sec=0.0,
        cover_urls=[],
        created_at=now,
        updated_at=now,
    )


@router.get("/{playlist_id}", response_model=PlaylistDetailResponse)
def get_playlist_detail(playlist_id: str) -> PlaylistDetailResponse:
    with db_session() as conn:
        summary = _build_playlist_summary(conn, playlist_id)
        if summary is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        rows = conn.execute(
            f"""
            SELECT {TRACK_PUBLIC_COLUMNS_T}
            FROM tracks t
            INNER JOIN playlist_tracks pt ON pt.track_id = t.id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC
            """,
            (playlist_id,),
        ).fetchall()

    return PlaylistDetailResponse(
        **summary.model_dump(),
        tracks=[row_to_track_response(row) for row in rows],
    )


@router.patch("/{playlist_id}", response_model=PlaylistResponse)
def update_playlist(playlist_id: str, payload: PlaylistUpdateRequest) -> PlaylistResponse:
    now = datetime.now(timezone.utc).isoformat()
    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, name, COALESCE(description, '') AS description FROM playlists WHERE id = ?",
            (playlist_id,),
        ).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        new_name = existing["name"]
        if payload.name is not None:
            cleaned = payload.name.strip()
            if not cleaned:
                raise HTTPException(status_code=400, detail="Playlist name cannot be empty.")
            new_name = cleaned

        new_desc = (
            payload.description.strip()
            if payload.description is not None
            else (existing["description"] or "")
        )

        conn.execute(
            "UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ?",
            (new_name, new_desc, now, playlist_id),
        )
        summary = _build_playlist_summary(conn, playlist_id)

    assert summary is not None
    return summary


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
            f"""
            SELECT {TRACK_PUBLIC_COLUMNS_T}
            FROM tracks t
            INNER JOIN playlist_tracks pt ON pt.track_id = t.id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC
            """,
            (playlist_id,),
        ).fetchall()
    return [row_to_track_response(row) for row in rows]


@router.post("/{playlist_id}/tracks", status_code=201)
def add_tracks_to_playlist(playlist_id: str, payload: PlaylistAddTrackRequest) -> dict[str, object]:
    incoming: list[str] = []
    if payload.track_id:
        incoming.append(payload.track_id)
    if payload.track_ids:
        incoming.extend(payload.track_ids)

    # Deduplicate preserving order
    ordered_ids: list[str] = []
    seen: set[str] = set()
    for tid in incoming:
        if tid and tid not in seen:
            ordered_ids.append(tid)
            seen.add(tid)

    if not ordered_ids:
        raise HTTPException(status_code=400, detail="Provide at least one track_id to add.")

    now = datetime.now(timezone.utc).isoformat()
    added_count = 0
    skipped_count = 0

    with db_session() as conn:
        playlist = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if playlist is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        max_pos_row = conn.execute(
            "SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_tracks WHERE playlist_id = ?",
            (playlist_id,),
        ).fetchone()
        next_pos = int(max_pos_row["max_pos"]) + 1

        for tid in ordered_ids:
            track = conn.execute("SELECT id FROM tracks WHERE id = ?", (tid,)).fetchone()
            if track is None:
                if len(ordered_ids) == 1:
                    raise HTTPException(status_code=404, detail="Track not found.")
                skipped_count += 1
                continue

            already = conn.execute(
                "SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?",
                (playlist_id, tid),
            ).fetchone()
            if already is not None:
                skipped_count += 1
                continue

            conn.execute(
                """
                INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
                VALUES (?, ?, ?, ?)
                """,
                (playlist_id, tid, next_pos, now),
            )
            next_pos += 1
            added_count += 1

        if added_count > 0:
            conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))

    return {
        "status": "added" if added_count > 0 else "already_in_playlist",
        "added_count": added_count,
        "skipped_count": skipped_count,
    }


@router.delete("/{playlist_id}/tracks/{track_id}", status_code=204)
def remove_track_from_playlist(playlist_id: str, track_id: str) -> Response:
    now = datetime.now(timezone.utc).isoformat()
    with db_session() as conn:
        playlist = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if playlist is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?",
            (playlist_id, track_id),
        )
        remaining = conn.execute(
            "SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC",
            (playlist_id,),
        ).fetchall()
        for idx, row in enumerate(remaining):
            conn.execute(
                "UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?",
                (idx, playlist_id, row["track_id"]),
            )
        conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
    return Response(status_code=204)


@router.put("/{playlist_id}/reorder", response_model=list[TrackResponse])
def reorder_playlist_tracks(playlist_id: str, payload: PlaylistReorderRequest) -> list[TrackResponse]:
    now = datetime.now(timezone.utc).isoformat()
    with db_session() as conn:
        playlist = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if playlist is None:
            raise HTTPException(status_code=404, detail="Playlist not found.")

        existing_rows = conn.execute(
            "SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC",
            (playlist_id,),
        ).fetchall()
        existing_ids = [r["track_id"] for r in existing_rows]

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
        conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))

        rows = conn.execute(
            f"""
            SELECT {TRACK_PUBLIC_COLUMNS_T}
            FROM tracks t
            INNER JOIN playlist_tracks pt ON pt.track_id = t.id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC
            """,
            (playlist_id,),
        ).fetchall()
    return [row_to_track_response(row) for row in rows]
