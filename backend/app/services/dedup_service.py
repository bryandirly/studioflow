"""
StudioFlow v1.0.2 — 3-Layer Smart Duplicate Prevention & Safe Library Merger.

Prevents duplicate track downloads/inserts across YouTube, Spotify, and local
uploads via:
  Layer 1: Exact normalized source_url / YouTube video_id / Spotify track_id match
  Layer 2: Post-title-cleaner normalized (title, artist) fingerprint + ±12s duration guard
  Layer 3: SHA-256 content_hash match for local audio uploads

Also provides read-only duplicate group inspection and user-confirmed safe
merging that preserves the richest track (stems/chords/lyrics/sheets/liked) and
re-points all `playlist_tracks` memberships without creating duplicate entries.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import logging
from pathlib import Path
import re
import sqlite3
from typing import Optional
import urllib.parse

from app.config import resolve_storage_path
from app.services.artist_parser import normalize_artist_key, split_artists
from app.services.cache_manager import delete_track_mixer_stems, delete_track_peaks
from app.services.title_cleaner import clean_track_metadata
from app.services.transpose import clear_track_caches

logger = logging.getLogger("studioflow.dedup")

DURATION_GUARD_SEC = 12.0
_GENERIC_ARTISTS = {"", "unknown artist", "various artists"}

# Edition/version qualifiers that distinguish genuinely different recordings
_EDITION_KEYWORDS: tuple[str, ...] = (
    "live",
    "acoustic",
    "remix",
    "instrumental",
    "karaoke",
    "cover",
    "edition",
    "medley",
    "unplugged",
    "sped up",
    "slowed",
    "reverb",
    "version",
    "ver",
    "orchestra",
    "orchestral",
    "piano",
    "demo",
    "extended",
)


@dataclass
class DuplicateMatch:
    track_id: str
    title: str
    artist: str
    reason: str  # "source_id" | "metadata" | "content_hash"


def compute_file_sha256(file_path: Path) -> str:
    """Compute hex SHA-256 hash of a file in streaming 64KB chunks."""
    digest = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def extract_source_identity(raw_url: Optional[str]) -> Optional[str]:
    """
    Extract a canonical platform track ID from a YouTube or Spotify track URL.
    Examples:
      - https://www.youtube.com/watch?v=1lC-11bfl-A&list=... -> "youtube:1lC-11bfl-A"
      - https://youtu.be/1lC-11bfl-A?si=...                -> "youtube:1lC-11bfl-A"
      - https://open.spotify.com/track/0IR0twnckQoKMgbnPf5uw0?si=abc -> "spotify:0IR0twnckQoKMgbnPf5uw0"
    """
    url = (raw_url or "").strip()
    if not url:
        return None
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        return None
    host = (parsed.netloc or "").lower()
    if host.startswith("www."):
        host = host[4:]
    path = parsed.path.rstrip("/")
    query = urllib.parse.parse_qs(parsed.query)

    if host in ("youtube.com", "m.youtube.com", "music.youtube.com"):
        if "v" in query and query["v"]:
            vid = query["v"][0].strip()
            if vid:
                return f"youtube:{vid}"
        for prefix in ("/shorts/", "/embed/", "/live/"):
            if path.lower().startswith(prefix):
                vid = path[len(prefix) :].split("/", 1)[0].strip()
                if vid:
                    return f"youtube:{vid}"

    if host == "youtu.be":
        vid = path.lstrip("/").split("/", 1)[0].strip()
        if vid:
            return f"youtube:{vid}"

    if host == "open.spotify.com":
        segs = [s for s in path.split("/") if s]
        if segs and segs[0].lower().startswith("intl-"):
            segs = segs[1:]
        if len(segs) >= 2 and segs[0].lower() == "track":
            tid = segs[1].strip()
            if tid:
                return f"spotify:{tid}"

    return None


def _normalize_url_clean(raw_url: Optional[str]) -> str:
    url = (raw_url or "").strip()
    if not url:
        return ""
    try:
        parsed = urllib.parse.urlparse(url)
        # Drop tracking params like si, feature, pp
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=False)
        filtered = {
            k: v for k, v in qs.items()
            if k.lower() not in ("si", "feature", "pp", "utm_source", "utm_medium", "utm_campaign")
        }
        clean_query = urllib.parse.urlencode(filtered, doseq=True)
        return urllib.parse.urlunparse(
            (parsed.scheme.lower(), parsed.netloc.lower(), parsed.path.rstrip("/"), "", clean_query, "")
        )
    except Exception:
        return url


def _norm_tokens_str(text: Optional[str]) -> str:
    cleaned = re.sub(r"[^\w]+", " ", (text or "").lower(), flags=re.UNICODE).strip()
    return re.sub(r"\s+", " ", cleaned)


def _extract_edition_markers(clean_title: str) -> frozenset[str]:
    """Extract normalized edition markers inside parentheses/brackets (e.g. 'israel edition', 'acoustic')."""
    markers: set[str] = set()
    for match in re.finditer(r"[\(\[]([^\)\]]+)[\)\]]", clean_title):
        inner = _norm_tokens_str(match.group(1))
        if any(kw in inner for kw in _EDITION_KEYWORDS):
            markers.add(inner)
    return frozenset(markers)


def _normalized_artist_tokens(artist: Optional[str]) -> tuple[str, ...]:
    parts = split_artists(artist)
    tokens: list[str] = []
    for p in parts:
        key = _norm_tokens_str(normalize_artist_key(p))
        if key and key not in _GENERIC_ARTISTS and key not in tokens:
            tokens.append(key)
    tokens.sort()
    return tuple(tokens)


def compute_canonical_key(raw_title: Optional[str], raw_artist: Optional[str]) -> str:
    """
    Build a deterministic canonical fingerprint for a track after cleaning title/artist:
      `<norm_clean_title>::<sorted_norm_artists>`
    Preserves distinct edition qualifiers inside the cleaned title (e.g. `(Israel Edition)`).
    """
    clean_title, clean_artist = clean_track_metadata(raw_title, raw_artist)
    norm_title = _norm_tokens_str(clean_title)
    artist_tokens = _normalized_artist_tokens(clean_artist)
    artist_sig = "|".join(artist_tokens) if artist_tokens else "unknown"
    return f"{norm_title}::{artist_sig}"


def _artists_compatible(incoming_tokens: tuple[str, ...], existing_tokens: tuple[str, ...]) -> bool:
    """
    Return True if two normalized artist lists represent the same track artists:
    - Exact set match, OR
    - One side is unknown/empty, OR
    - At least one full artist name overlaps (handles `Raisa` vs `Raisa, Rony Parulian`),
      OR one token cleanly contains the other when >= 4 chars (handles `Park Jeong Woo` vs `Park Jeong Woo 박정우`).
    """
    if not incoming_tokens or not existing_tokens:
        return True
    s_in = set(incoming_tokens)
    s_ex = set(existing_tokens)
    if s_in == s_ex or bool(s_in & s_ex):
        return True
    for a in incoming_tokens:
        for b in existing_tokens:
            if len(a) >= 4 and len(b) >= 4 and (a in b or b in a):
                return True
    return False


def _durations_compatible(dur_a: Optional[float], dur_b: Optional[float]) -> bool:
    """Allow match if either duration is unknown/0, or both are within DURATION_GUARD_SEC."""
    if dur_a is None or dur_b is None or dur_a <= 0 or dur_b <= 0:
        return True
    return abs(float(dur_a) - float(dur_b)) <= DURATION_GUARD_SEC


def find_existing_duplicate(
    conn: sqlite3.Connection,
    *,
    source_url: Optional[str] = None,
    title: Optional[str] = None,
    artist: Optional[str] = None,
    duration_sec: Optional[float] = None,
    content_hash: Optional[str] = None,
) -> Optional[DuplicateMatch]:
    """
    3-Layer Pre-Download & Pre-Insert Duplicate Matcher.
    Checks:
      1. Exact `content_hash` (SHA-256) when provided.
      2. Exact normalized `source_url` or extracted YouTube `video_id` / Spotify `track_id`.
      3. Post-title-cleaner normalized title + compatible artists + ±12s duration guard.
    """
    # Layer 3 (instant indexed check when local file hash is supplied)
    if content_hash:
        row = conn.execute(
            "SELECT id, title, artist FROM tracks WHERE content_hash = ? LIMIT 1",
            (content_hash,),
        ).fetchone()
        if row is not None:
            return DuplicateMatch(
                track_id=str(row["id"]),
                title=str(row["title"]),
                artist=str(row["artist"]),
                reason="content_hash",
            )

    # Layer 1: Exact source URL or canonical platform video/track ID
    incoming_source_id = extract_source_identity(source_url)
    incoming_clean_url = _normalize_url_clean(source_url)
    if incoming_source_id or incoming_clean_url:
        rows = conn.execute(
            "SELECT id, title, artist, source_url FROM tracks WHERE source_url IS NOT NULL AND TRIM(source_url) != ''"
        ).fetchall()
        for r in rows:
            ex_url = str(r["source_url"] or "")
            if incoming_source_id and extract_source_identity(ex_url) == incoming_source_id:
                return DuplicateMatch(
                    track_id=str(r["id"]),
                    title=str(r["title"]),
                    artist=str(r["artist"]),
                    reason="source_id",
                )
            if incoming_clean_url and _normalize_url_clean(ex_url) == incoming_clean_url:
                return DuplicateMatch(
                    track_id=str(r["id"]),
                    title=str(r["title"]),
                    artist=str(r["artist"]),
                    reason="source_id",
                )

    # Layer 2: Post-title-cleaner normalized metadata match + duration guard
    if title and title.strip():
        clean_in_title, clean_in_artist = clean_track_metadata(title, artist)
        norm_in_title = _norm_tokens_str(clean_in_title)
        if not norm_in_title:
            return None
        in_artists = _normalized_artist_tokens(clean_in_artist)
        in_editions = _extract_edition_markers(clean_in_title)
        in_canonical = compute_canonical_key(clean_in_title, clean_in_artist)

        # Fast path: exact canonical_key lookup first
        exact_rows = conn.execute(
            "SELECT id, title, artist, duration_sec FROM tracks WHERE canonical_key = ?",
            (in_canonical,),
        ).fetchall()
        for r in exact_rows:
            if _durations_compatible(duration_sec, r["duration_sec"]):
                return DuplicateMatch(
                    track_id=str(r["id"]),
                    title=str(r["title"]),
                    artist=str(r["artist"]),
                    reason="metadata",
                )

        # Tolerant scan across existing tracks for artist subset/featured variations
        all_rows = conn.execute(
            "SELECT id, title, artist, duration_sec FROM tracks"
        ).fetchall()
        for r in all_rows:
            ex_clean_title, ex_clean_artist = clean_track_metadata(r["title"], r["artist"])
            if _norm_tokens_str(ex_clean_title) != norm_in_title:
                continue
            if _extract_edition_markers(ex_clean_title) != in_editions:
                continue
            ex_artists = _normalized_artist_tokens(ex_clean_artist)
            if not _artists_compatible(in_artists, ex_artists):
                continue
            if not _durations_compatible(duration_sec, r["duration_sec"]):
                continue
            return DuplicateMatch(
                track_id=str(r["id"]),
                title=str(r["title"]),
                artist=str(r["artist"]),
                reason="metadata",
            )

    return None


def _track_richness_score(conn: sqlite3.Connection, row: sqlite3.Row) -> tuple[int, str]:
    """
    Score a track by how much analysis & user data it holds so duplicate merging
    always preserves the richest copy. Tie-breaks toward the oldest `created_at`.
    """
    tid = str(row["id"])
    score = 0

    stems_row = conn.execute(
        "SELECT 1 FROM track_stems WHERE track_id = ? AND status = 'completed' LIMIT 1",
        (tid,),
    ).fetchone()
    if stems_row:
        score += 40

    chord_row = conn.execute(
        "SELECT 1 FROM track_chord_analyses WHERE track_id = ? AND analysis_status = 'completed' LIMIT 1",
        (tid,),
    ).fetchone()
    if chord_row:
        score += 25

    lyrics_row = conn.execute(
        "SELECT 1 FROM track_lyrics WHERE track_id = ? LIMIT 1",
        (tid,),
    ).fetchone()
    if lyrics_row:
        score += 20

    sheet_row = conn.execute(
        "SELECT 1 FROM track_sheets WHERE track_id = ? LIMIT 1",
        (tid,),
    ).fetchone()
    if sheet_row:
        score += 15

    if bool(row["is_liked"]):
        score += 15

    if str(row["genre_source"] or "").lower() == "manual":
        score += 10
    elif row["genre"]:
        score += 3

    if row["cover_path"]:
        score += 5

    # Negated created_at via tuple ordering: higher score wins; on ties, earlier created_at wins
    return (score, str(row["created_at"] or "9999"))


def list_duplicate_groups(conn: sqlite3.Connection) -> list[dict[str, object]]:
    """
    Detect duplicate groups inside the existing SQLite library using:
      - Exact `content_hash`, OR
      - Exact canonical YouTube/Spotify `source_id`, OR
      - Matching cleaned normalized title + compatible artists + edition match + ±12s duration guard.
    Returns structured groups with the recommended `keep` track and `duplicates` to remove.
    """
    rows = conn.execute(
        """
        SELECT id, title, artist, album, duration_sec, file_path, cover_path,
               source_type, source_url, is_liked, liked_at, genre, genre_source,
               content_hash, created_at
        FROM tracks
        ORDER BY created_at ASC
        """
    ).fetchall()

    if len(rows) < 2:
        return []

    # Union-Find over track indices so transitive matches group cleanly
    n = len(rows)
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    # Precompute metadata fingerprints once
    meta_cache: list[tuple[Optional[str], Optional[str], str, tuple[str, ...], frozenset[str], float]] = []
    for r in rows:
        c_hash = (r["content_hash"] or "").strip() or None
        s_id = extract_source_identity(r["source_url"])
        c_title, c_artist = clean_track_metadata(r["title"], r["artist"])
        norm_t = _norm_tokens_str(c_title)
        art_toks = _normalized_artist_tokens(c_artist)
        editions = _extract_edition_markers(c_title)
        dur = float(r["duration_sec"] or 0.0)
        meta_cache.append((c_hash, s_id, norm_t, art_toks, editions, dur))

    for i in range(n):
        hi, si, ti, ai, ei, di = meta_cache[i]
        for j in range(i + 1, n):
            hj, sj, tj, aj, ej, dj = meta_cache[j]
            if hi and hj and hi == hj:
                union(i, j)
                continue
            if si and sj and si == sj:
                union(i, j)
                continue
            if (
                ti
                and ti == tj
                and ei == ej
                and _artists_compatible(ai, aj)
                and _durations_compatible(di, dj)
            ):
                union(i, j)

    buckets: dict[int, list[sqlite3.Row]] = {}
    for idx, r in enumerate(rows):
        buckets.setdefault(find(idx), []).append(r)

    groups: list[dict[str, object]] = []
    for members in buckets.values():
        if len(members) < 2:
            continue
        scored = [(_track_richness_score(conn, m), m) for m in members]
        # Highest score first; for equal scores, earliest created_at first
        scored.sort(key=lambda item: (-item[0][0], item[0][1]))
        keep_row = scored[0][1]
        dup_rows = [m for _, m in scored[1:]]

        def _serialize(r: sqlite3.Row) -> dict[str, object]:
            return {
                "id": str(r["id"]),
                "title": str(r["title"]),
                "artist": str(r["artist"]),
                "duration_sec": float(r["duration_sec"] or 0.0),
                "source_type": str(r["source_type"] or "upload"),
                "is_liked": bool(r["is_liked"]),
                "created_at": str(r["created_at"] or ""),
            }

        groups.append(
            {
                "keep": _serialize(keep_row),
                "duplicates": [_serialize(d) for d in dup_rows],
            }
        )

    return groups


def merge_duplicate_groups(conn: sqlite3.Connection) -> dict[str, int]:
    """
    Safely merge every detected duplicate group in SQLite:
      1. Re-point `playlist_tracks` memberships from duplicate tracks to the kept track
         without creating PK collisions.
      2. Preserve `is_liked` / `liked_at` and copy lyrics/chords/stems/sheets if the
         kept track is missing them.
      3. Delete redundant duplicate rows and clean up orphaned duplicate files & caches.
    """
    groups = list_duplicate_groups(conn)
    if not groups:
        return {"groups_merged": 0, "tracks_removed": 0, "playlists_relinked": 0, "bytes_freed": 0}

    tracks_removed = 0
    playlists_relinked = 0
    files_to_unlink: list[Path] = []
    removed_track_ids: list[str] = []

    for group in groups:
        keep_id = str(group["keep"]["id"])  # type: ignore[index]
        keep_row = conn.execute(
            "SELECT id, is_liked, liked_at, genre, genre_confidence, genre_source, cover_path FROM tracks WHERE id = ?",
            (keep_id,),
        ).fetchone()
        if keep_row is None:
            continue

        dup_items = group["duplicates"]  # type: ignore[index]
        for dup in dup_items:  # type: ignore[union-attr]
            dup_id = str(dup["id"])
            dup_row = conn.execute(
                "SELECT id, file_path, cover_path, is_liked, liked_at, genre, genre_confidence, genre_source FROM tracks WHERE id = ?",
                (dup_id,),
            ).fetchone()
            if dup_row is None:
                continue

            # 1. Re-point playlist memberships cleanly
            pl_rows = conn.execute(
                "SELECT playlist_id, position, added_at FROM playlist_tracks WHERE track_id = ?",
                (dup_id,),
            ).fetchall()
            for pl in pl_rows:
                pl_id = str(pl["playlist_id"])
                already = conn.execute(
                    "SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?",
                    (pl_id, keep_id),
                ).fetchone()
                if already is None:
                    conn.execute(
                        "UPDATE playlist_tracks SET track_id = ? WHERE playlist_id = ? AND track_id = ?",
                        (keep_id, pl_id, dup_id),
                    )
                    playlists_relinked += 1
                else:
                    conn.execute(
                        "DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?",
                        (pl_id, dup_id),
                    )

            # 2. Preserve liked status & manual genre if kept track lacked them
            if bool(dup_row["is_liked"]) and not bool(keep_row["is_liked"]):
                conn.execute(
                    "UPDATE tracks SET is_liked = 1, liked_at = COALESCE(liked_at, ?) WHERE id = ?",
                    (dup_row["liked_at"], keep_id),
                )
            if dup_row["genre"] and not keep_row["genre"]:
                conn.execute(
                    "UPDATE tracks SET genre = ?, genre_confidence = ?, genre_source = ? WHERE id = ?",
                    (dup_row["genre"], dup_row["genre_confidence"], dup_row["genre_source"], keep_id),
                )

            # Copy lyrics if kept track has none
            keep_has_lyrics = conn.execute(
                "SELECT 1 FROM track_lyrics WHERE track_id = ?", (keep_id,)
            ).fetchone()
            if keep_has_lyrics is None:
                conn.execute(
                    "UPDATE track_lyrics SET track_id = ? WHERE track_id = ?",
                    (keep_id, dup_id),
                )

            # Track files to delete after commit-safe row removal (only if not shared with keep_id)
            keep_paths = conn.execute(
                "SELECT file_path, cover_path FROM tracks WHERE id = ?", (keep_id,)
            ).fetchone()
            keep_fp = str(keep_paths["file_path"] or "") if keep_paths else ""
            keep_cp = str(keep_paths["cover_path"] or "") if keep_paths else ""

            if dup_row["file_path"] and str(dup_row["file_path"]) != keep_fp:
                files_to_unlink.append(resolve_storage_path(str(dup_row["file_path"])))
            if dup_row["cover_path"] and str(dup_row["cover_path"]) != keep_cp:
                files_to_unlink.append(resolve_storage_path(str(dup_row["cover_path"])))

            conn.execute("DELETE FROM tracks WHERE id = ?", (dup_id,))
            removed_track_ids.append(dup_id)
            tracks_removed += 1

    bytes_freed = 0
    for fpath in files_to_unlink:
        try:
            if fpath.exists() and fpath.is_file():
                bytes_freed += fpath.stat().st_size
                fpath.unlink(missing_ok=True)
        except Exception as exc:
            logger.warning("Could not unlink merged duplicate file %s: %s", fpath, exc)

    for dup_id in removed_track_ids:
        clear_track_caches(dup_id)
        delete_track_peaks(dup_id)
        try:
            delete_track_mixer_stems(dup_id)
        except Exception:
            pass

    return {
        "groups_merged": len(groups),
        "tracks_removed": tracks_removed,
        "playlists_relinked": playlists_relinked,
        "bytes_freed": bytes_freed,
    }
