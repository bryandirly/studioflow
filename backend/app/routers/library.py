"""
StudioFlow v1.0.2 — Library Maintenance Utilities (`/api/library`).

Endpoints:
  - POST /api/library/clean-titles  : Clean noisy video tags / feat. / artist prefixes
  - GET  /api/library/duplicates    : Inspect detected duplicate groups without modifying data
  - POST /api/library/deduplicate   : User-confirmed safe merge of duplicate tracks
"""

from __future__ import annotations

from fastapi import APIRouter, Query

from app.database import db_session
from app.schemas import (
    CleanTitlesResponse,
    DeduplicateResponse,
    DuplicateGroupResponse,
    DuplicatesListResponse,
    DuplicateTrackItem,
)
from app.services.dedup_service import (
    compute_canonical_key,
    list_duplicate_groups,
    merge_duplicate_groups,
)
from app.services.title_cleaner import clean_track_metadata

router = APIRouter(prefix="/library", tags=["Library"])


@router.post("/clean-titles", response_model=CleanTitlesResponse)
def clean_library_titles(
    include_manual: bool = Query(
        default=False,
        description="When false (default), skips tracks whose title was manually edited.",
    ),
) -> CleanTitlesResponse:
    """Run deterministic title & featured-artist cleaning across the local library."""
    updated_titles: list[dict[str, str]] = []
    with db_session() as conn:
        rows = conn.execute(
            "SELECT id, title, artist, title_manual FROM tracks ORDER BY created_at ASC"
        ).fetchall()
        total_scanned = len(rows)

        for row in rows:
            if not include_manual and bool(row["title_manual"]):
                continue
            raw_title = str(row["title"] or "")
            raw_artist = str(row["artist"] or "Unknown Artist")
            new_title, new_artist = clean_track_metadata(raw_title, raw_artist)
            ckey = compute_canonical_key(new_title, new_artist)
            if new_title != raw_title or new_artist != raw_artist:
                conn.execute(
                    "UPDATE tracks SET title = ?, artist = ?, canonical_key = ? WHERE id = ?",
                    (new_title, new_artist, ckey, row["id"]),
                )
                updated_titles.append(
                    {
                        "id": str(row["id"]),
                        "old_title": raw_title,
                        "new_title": new_title,
                        "old_artist": raw_artist,
                        "new_artist": new_artist,
                    }
                )
            else:
                conn.execute(
                    "UPDATE tracks SET canonical_key = ? WHERE id = ? AND (canonical_key IS NULL OR canonical_key = '')",
                    (ckey, row["id"]),
                )

    return CleanTitlesResponse(
        updated_count=len(updated_titles),
        total_scanned=total_scanned,
        updated_titles=updated_titles,
    )


@router.get("/duplicates", response_model=DuplicatesListResponse)
def get_library_duplicates() -> DuplicatesListResponse:
    """List any detected duplicate track groups without mutating the library."""
    with db_session() as conn:
        raw_groups = list_duplicate_groups(conn)

    groups: list[DuplicateGroupResponse] = []
    duplicate_track_count = 0
    for grp in raw_groups:
        keep_item = DuplicateTrackItem(**grp["keep"])  # type: ignore[arg-type]
        dup_items = [DuplicateTrackItem(**d) for d in grp["duplicates"]]  # type: ignore[union-attr]
        duplicate_track_count += len(dup_items)
        groups.append(DuplicateGroupResponse(keep=keep_item, duplicates=dup_items))

    return DuplicatesListResponse(
        groups=groups,
        duplicate_track_count=duplicate_track_count,
    )


@router.post("/deduplicate", response_model=DeduplicateResponse)
def deduplicate_library() -> DeduplicateResponse:
    """Safely merge all duplicate groups, keeping the richest copy and relinking playlists."""
    with db_session() as conn:
        result = merge_duplicate_groups(conn)
    return DeduplicateResponse(**result)
