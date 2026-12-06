from datetime import datetime, timezone
import json
import logging
import re
import sqlite3
from typing import Any, Optional

from app.database import db_session
from app.schemas import (
    LyricLineResponse,
    LyricSyllableResponse,
    LyricsSearchCandidate,
    LyricsSearchResponse,
    TrackLyricsResponse,
)

logger = logging.getLogger("studioflow.lyrics")

LRCLIB_BASE_URL = "https://lrclib.net/api"
LRCLIB_USER_AGENT = "StudioFlow/0.2 (https://github.com/bryandirly/studioflow)"
LRCLIB_TIMEOUT_SEC = 8.0

# Matches [mm:ss.xx], [mm:ss.xxx], [mm:ss]
_LRC_TIMESTAMP_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_LRC_META_TAG_RE = re.compile(r"^\[(ti|ar|al|au|by|re|ve|length|offset):.*\]$", re.IGNORECASE)

# Patterns for stripping YouTube / streaming noise from track titles
_BRACKET_NOISE_RE = re.compile(
    r"[\(\[\{]\s*(?:"
    r"official\s*(?:music\s*)?(?:video|audio|lyric(?:s)?\s*video|visualizer|mv)|"
    r"lyric(?:s)?(?:\s*video)?|audio(?:\s*only)?|visualizer|"
    r"music\s*video|m/v|mv|hd|4k|uhd|hq|full\s*(?:hd|audio|song)|"
    r"remaster(?:ed)?(?:\s*\d{4})?|explicit|clean|radio\s*edit|"
    r"(?:feat|ft|featuring)\.?\s+[^\)\]\}]+"
    r")\s*[\)\]\}]",
    re.IGNORECASE,
)
_INLINE_FEAT_RE = re.compile(
    r"\s+(?:feat\.?|ft\.?|featuring)\s+[^-\(\[\|]+",
    re.IGNORECASE,
)
_TRAILING_NOISE_RE = re.compile(
    r"\s*[\|\-–—]\s*(?:official\s*(?:music\s*)?(?:video|audio)|lyrics?|hd|4k|mv).*$",
    re.IGNORECASE,
)
_SYNTHETIC_ALBUMS = {"unknown album", "youtube", "spotify import", ""}
_GENERIC_ARTISTS = {"unknown artist", "various artists", ""}


def clean_track_metadata(title: str, artist: str) -> tuple[str, str]:
    """Strip common YouTube/video clutter and featured-artist tags for accurate LRCLIB matching."""
    raw_title = (title or "").strip()
    raw_artist = (artist or "").strip()

    # Clean YouTube auto-generated channel suffix like "Artist - Topic" or "ArtistVEVO"
    clean_artist = re.sub(r"\s*-\s*Topic$", "", raw_artist, flags=re.IGNORECASE).strip()

    # If artist is missing/generic and title looks like "Artist - Song Title", split it
    if clean_artist.lower() in _GENERIC_ARTISTS and " - " in raw_title:
        parts = raw_title.split(" - ", 1)
        if parts[0].strip() and parts[1].strip():
            clean_artist = parts[0].strip()
            raw_title = parts[1].strip()

    clean_title = raw_title
    # Iteratively strip bracketed noise like "(Official Video)" or "[4K]"
    for _ in range(3):
        updated = _BRACKET_NOISE_RE.sub(" ", clean_title)
        if updated == clean_title:
            break
        clean_title = updated

    clean_title = _TRAILING_NOISE_RE.sub("", clean_title)
    clean_title = _INLINE_FEAT_RE.sub("", clean_title)
    clean_title = re.sub(r"\b(?:HD|4K|Official\s+Video|Official\s+Audio)\b", "", clean_title, flags=re.IGNORECASE)
    clean_title = re.sub(r"\s{2,}", " ", clean_title).strip(" -–—|")

    # Strip featured artists from artist field (use primary artist for cleaner LRCLIB hits)
    clean_artist = _INLINE_FEAT_RE.sub("", clean_artist)
    if "," in clean_artist:
        primary = clean_artist.split(",", 1)[0].strip()
        if primary:
            clean_artist = primary
    clean_artist = re.sub(r"\s{2,}", " ", clean_artist).strip(" -–—|")

    return (clean_title or raw_title), clean_artist


def parse_lrc_to_lines(
    synced_lyrics: Optional[str],
    plain_lyrics: Optional[str],
) -> tuple[bool, list[LyricLineResponse]]:
    """Parse LRC synced lyrics into structured timestamped lines, falling back to plain lines."""
    if synced_lyrics and synced_lyrics.strip():
        timed_entries: list[tuple[float, str]] = []
        for raw_line in synced_lyrics.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
            trimmed = raw_line.strip()
            if not trimmed or _LRC_META_TAG_RE.match(trimmed):
                continue
            matches = list(_LRC_TIMESTAMP_RE.finditer(trimmed))
            if not matches:
                continue
            text = _LRC_TIMESTAMP_RE.sub("", trimmed).strip()
            for match in matches:
                mins = int(match.group(1))
                secs = int(match.group(2))
                frac_raw = match.group(3) or ""
                if len(frac_raw) == 1:
                    frac = int(frac_raw) / 10.0
                elif len(frac_raw) == 2:
                    frac = int(frac_raw) / 100.0
                elif len(frac_raw) >= 3:
                    frac = int(frac_raw[:3]) / 1000.0
                else:
                    frac = 0.0
                start_time = max(0.0, round(mins * 60 + secs + frac, 3))
                timed_entries.append((start_time, text or "♪"))

        if timed_entries:
            timed_entries.sort(key=lambda item: item[0])
            lines: list[LyricLineResponse] = []
            for start_time, text in timed_entries:
                # LRC only encodes start timestamps; leave end_time as None so the frontend
                # applies realistic vocal duration capping rather than gluing long interludes onto short lines.
                lines.append(
                    LyricLineResponse(
                        start_time=start_time,
                        end_time=None,
                        text=text,
                    )
                )
            return True, lines

    source_plain = (plain_lyrics or "").strip()
    if source_plain:
        plain_lines = [
            LyricLineResponse(start_time=None, end_time=None, text=line.strip())
            for line in source_plain.replace("\r\n", "\n").replace("\r", "\n").split("\n")
            if line.strip()
        ]
        return False, plain_lines

    return False, []


def build_lyrics_preview(
    synced_lyrics: Optional[str],
    plain_lyrics: Optional[str],
    max_lines: int = 4,
) -> list[str]:
    """Return a clean 3-4 line preview snippet without LRC timestamps."""
    _, parsed = parse_lrc_to_lines(synced_lyrics, plain_lyrics)
    snippet: list[str] = []
    for line in parsed:
        text = line.text.strip()
        if not text or text == "♪":
            continue
        snippet.append(text)
        if len(snippet) >= max_lines:
            break
    return snippet


def _item_to_candidate(item: dict[str, Any]) -> Optional[LyricsSearchCandidate]:
    synced = (item.get("syncedLyrics") or "").strip() or None
    plain = (item.get("plainLyrics") or "").strip() or None
    if not synced and not plain:
        return None

    has_synced, _ = parse_lrc_to_lines(synced, None)
    duration_val = item.get("duration")
    try:
        duration = float(duration_val) if duration_val is not None else None
    except (TypeError, ValueError):
        duration = None

    return LyricsSearchCandidate(
        id=int(item.get("id") or 0),
        track_name=str(item.get("trackName") or item.get("name") or "Unknown Track").strip(),
        artist_name=str(item.get("artistName") or "Unknown Artist").strip(),
        album_name=str(item.get("albumName") or "").strip(),
        duration=duration,
        has_synced=has_synced,
        synced_lyrics=synced,
        plain_lyrics=plain,
        preview=build_lyrics_preview(synced, plain, max_lines=4),
    )


def _rank_candidates(
    candidates: list[LyricsSearchCandidate],
    target_duration: Optional[float] = None,
) -> list[LyricsSearchCandidate]:
    def sort_key(c: LyricsSearchCandidate) -> tuple[int, int, float]:
        synced_rank = 0 if c.has_synced else 1
        if target_duration is not None and target_duration > 0 and c.duration is not None:
            diff = abs(c.duration - target_duration)
            close_rank = 0 if diff <= 10.0 else 1
            return (synced_rank, close_rank, diff)
        return (synced_rank, 0, 0.0)

    return sorted(candidates, key=sort_key)


async def search_lrclib_async(
    *,
    q: Optional[str] = None,
    track_name: Optional[str] = None,
    artist_name: Optional[str] = None,
    target_duration: Optional[float] = None,
) -> LyricsSearchResponse:
    """Query LRCLIB asynchronously for candidate synced/plain lyrics."""
    params: dict[str, str] = {}
    if q and q.strip():
        params["q"] = q.strip()
    else:
        cleaned_title, cleaned_artist = clean_track_metadata(track_name or "", artist_name or "")
        if cleaned_title:
            params["track_name"] = cleaned_title
        if cleaned_artist and cleaned_artist.lower() not in _GENERIC_ARTISTS:
            params["artist_name"] = cleaned_artist

    if not params:
        return LyricsSearchResponse(results=[], offline=False, message="Enter a song title or artist to search.")

    import httpx

    try:
        async with httpx.AsyncClient(
            timeout=LRCLIB_TIMEOUT_SEC,
            headers={"User-Agent": LRCLIB_USER_AGENT},
        ) as client:
            resp = await client.get(f"{LRCLIB_BASE_URL}/search", params=params)
            if resp.status_code == 404:
                return LyricsSearchResponse(results=[], offline=False, message="No lyrics matched your search.")
            resp.raise_for_status()
            payload = resp.json()

            # If strict track_name + artist_name returned nothing, try broader `q` query
            if (not isinstance(payload, list) or len(payload) == 0) and "q" not in params:
                fallback_q = " ".join(
                    part for part in (params.get("artist_name", ""), params.get("track_name", "")) if part
                ).strip()
                if fallback_q:
                    resp2 = await client.get(f"{LRCLIB_BASE_URL}/search", params={"q": fallback_q})
                    if resp2.status_code == 200:
                        payload = resp2.json()
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.ReadTimeout, httpx.NetworkError) as exc:
        logger.warning("LRCLIB unreachable (offline or timeout): %s", exc)
        return LyricsSearchResponse(
            results=[],
            offline=True,
            message="Could not reach LRCLIB. Check your internet connection or try again later.",
        )
    except Exception as exc:
        logger.warning("LRCLIB search failed: %s", exc)
        return LyricsSearchResponse(
            results=[],
            offline=True,
            message="Online lyrics search is temporarily unavailable.",
        )

    candidates: list[LyricsSearchCandidate] = []
    if isinstance(payload, list):
        for item in payload:
            if isinstance(item, dict):
                cand = _item_to_candidate(item)
                if cand is not None:
                    candidates.append(cand)

    ranked = _rank_candidates(candidates, target_duration=target_duration)[:25]
    return LyricsSearchResponse(
        results=ranked,
        offline=False,
        message=None if ranked else "No lyrics found for this query. Try simplifying the song title or artist.",
    )


def row_to_track_lyrics(row: sqlite3.Row) -> TrackLyricsResponse:
    row_keys = set(row.keys())
    synced_lyrics = row["synced_lyrics"]
    plain_lyrics = row["plain_lyrics"]
    has_synced = False
    lines: list[LyricLineResponse] = []

    raw_segments = row["segments_json"] if "segments_json" in row_keys else None
    if raw_segments:
        try:
            parsed_segs = json.loads(raw_segments)
            if isinstance(parsed_segs, list) and len(parsed_segs) > 0:
                for item in parsed_segs:
                    if not isinstance(item, dict):
                        continue
                    text = str(item.get("text") or "").strip()
                    if not text:
                        continue
                    st = item.get("start_time")
                    et = item.get("end_time")
                    is_inst = bool(item.get("is_instrumental", False))
                    sec_lbl = item.get("section_label")
                    raw_syls = item.get("syllables")
                    parsed_syls: Optional[list[LyricSyllableResponse]] = None
                    if not is_inst and isinstance(raw_syls, list) and len(raw_syls) > 0:
                        syl_items: list[LyricSyllableResponse] = []
                        for s in raw_syls:
                            if not isinstance(s, dict):
                                continue
                            s_txt = str(s.get("text") or "")
                            if not s_txt:
                                continue
                            try:
                                s_start = float(s["start"])
                                s_end = float(s["end"])
                            except (KeyError, TypeError, ValueError):
                                continue
                            syl_items.append(
                                LyricSyllableResponse(
                                    text=s_txt,
                                    start=round(max(0.0, s_start), 3),
                                    end=round(max(s_start, s_end), 3),
                                    word_index=int(s.get("word_index", 0) or 0),
                                    space_after=bool(s.get("space_after", False)),
                                )
                            )
                        if syl_items:
                            parsed_syls = syl_items
                    lines.append(
                        LyricLineResponse(
                            start_time=float(st) if st is not None else None,
                            end_time=float(et) if et is not None else None,
                            text=text,
                            is_instrumental=is_inst,
                            section_label=str(sec_lbl).strip() if sec_lbl else None,
                            syllables=parsed_syls,
                        )
                    )
                has_synced = any(ln.start_time is not None for ln in lines)
        except Exception:
            lines = []
            has_synced = False

    if not lines:
        has_synced, lines = parse_lrc_to_lines(synced_lyrics, plain_lyrics)
        if lines:
            from app.services.lyrics_align import classify_marker_line

            for ln in lines:
                kind, lbl = classify_marker_line(ln.text)
                if kind == "instrumental":
                    ln.is_instrumental = True
                    ln.section_label = lbl or "Instrumental"
                    ln.text = f"♪ {ln.section_label}"

    if lines:
        from app.services.romanization_service import romanize_lines

        sung_indices = [i for i, ln in enumerate(lines) if not ln.is_instrumental]
        if sung_indices:
            romanized_list = romanize_lines([lines[i].text for i in sung_indices])
            for idx, rom in zip(sung_indices, romanized_list):
                lines[idx].romanized = rom

    detected_language = row["detected_language"] if "detected_language" in row_keys else None
    return TrackLyricsResponse(
        track_id=row["track_id"],
        synced_lyrics=synced_lyrics,
        plain_lyrics=plain_lyrics,
        has_synced=has_synced,
        lines=lines,
        lyrics_source=row["lyrics_source"] or "online",
        lyrics_offset_ms=int(row["lyrics_offset_ms"] or 0),
        detected_language=detected_language,
        updated_at=row["updated_at"],
    )


def get_track_lyrics_db(track_id: str) -> Optional[TrackLyricsResponse]:
    with db_session() as conn:
        row = conn.execute(
            "SELECT * FROM track_lyrics WHERE track_id = ?",
            (track_id,),
        ).fetchone()
    if row is None:
        return None
    return row_to_track_lyrics(row)


def save_track_lyrics_db(
    track_id: str,
    *,
    synced_lyrics: Optional[str],
    plain_lyrics: Optional[str],
    lyrics_source: str = "online",
    lyrics_offset_ms: int = 0,
    detected_language: Optional[str] = None,
    segments_json: Optional[str] = None,
) -> TrackLyricsResponse:
    synced_clean = (synced_lyrics or "").strip() or None
    plain_clean = (plain_lyrics or "").strip() or None
    updated_at = datetime.now(timezone.utc).isoformat()
    clamped_offset = max(-30000, min(30000, int(lyrics_offset_ms)))

    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO track_lyrics (
                track_id, synced_lyrics, plain_lyrics, segments_json,
                lyrics_source, lyrics_offset_ms, detected_language, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(track_id) DO UPDATE SET
                synced_lyrics = excluded.synced_lyrics,
                plain_lyrics = excluded.plain_lyrics,
                segments_json = excluded.segments_json,
                lyrics_source = excluded.lyrics_source,
                lyrics_offset_ms = excluded.lyrics_offset_ms,
                detected_language = excluded.detected_language,
                updated_at = excluded.updated_at
            """,
            (
                track_id,
                synced_clean,
                plain_clean,
                segments_json,
                lyrics_source,
                clamped_offset,
                detected_language,
                updated_at,
            ),
        )
        row = conn.execute(
            "SELECT * FROM track_lyrics WHERE track_id = ?",
            (track_id,),
        ).fetchone()

    assert row is not None
    return row_to_track_lyrics(row)


def update_track_lyrics_offset_db(
    track_id: str,
    lyrics_offset_ms: int,
) -> Optional[TrackLyricsResponse]:
    clamped_offset = max(-30000, min(30000, int(lyrics_offset_ms)))
    updated_at = datetime.now(timezone.utc).isoformat()

    with db_session() as conn:
        existing = conn.execute(
            "SELECT track_id FROM track_lyrics WHERE track_id = ?",
            (track_id,),
        ).fetchone()
        if existing is None:
            return None
        conn.execute(
            """
            UPDATE track_lyrics
            SET lyrics_offset_ms = ?, updated_at = ?
            WHERE track_id = ?
            """,
            (clamped_offset, updated_at, track_id),
        )
        row = conn.execute(
            "SELECT * FROM track_lyrics WHERE track_id = ?",
            (track_id,),
        ).fetchone()

    return row_to_track_lyrics(row) if row is not None else None


def delete_track_lyrics_db(track_id: str) -> bool:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM track_lyrics WHERE track_id = ?", (track_id,))
    return cur.rowcount > 0


def auto_fetch_lyrics_for_track(
    track_id: str,
    title: str,
    artist: str,
    album: str = "",
    duration_sec: float = 0.0,
) -> Optional[str]:
    """
    Best-effort synchronous LRCLIB lookup for background download/upload workers.
    Returns 'synced', 'plain', or None. Never raises so imports never fail.
    """
    try:
        clean_title, clean_artist = clean_track_metadata(title, artist)
        if not clean_title:
            return None

        has_artist = bool(clean_artist and clean_artist.lower() not in _GENERIC_ARTISTS)
        clean_album = (album or "").strip()
        use_album = clean_album if clean_album.lower() not in _SYNTHETIC_ALBUMS else ""
        duration_int = int(round(duration_sec)) if duration_sec and duration_sec > 0 else None

        import httpx

        with httpx.Client(
            timeout=LRCLIB_TIMEOUT_SEC,
            headers={"User-Agent": LRCLIB_USER_AGENT},
        ) as client:
            matched_synced: Optional[str] = None
            matched_plain: Optional[str] = None

            # 1. Exact lookup via /api/get when title + artist + duration exist
            if has_artist and duration_int:
                get_params: dict[str, Any] = {
                    "track_name": clean_title,
                    "artist_name": clean_artist,
                    "duration": duration_int,
                }
                if use_album:
                    get_params["album_name"] = use_album
                resp = client.get(f"{LRCLIB_BASE_URL}/get", params=get_params)
                if resp.status_code == 200:
                    data = resp.json()
                    if isinstance(data, dict):
                        cand = _item_to_candidate(data)
                        if cand is not None:
                            matched_synced = cand.synced_lyrics
                            matched_plain = cand.plain_lyrics

            # 2. Fallback to /api/search, strongly preferring synced lyrics within +-10s
            if not matched_synced and not matched_plain:
                search_params: dict[str, str] = {"track_name": clean_title}
                if has_artist:
                    search_params["artist_name"] = clean_artist
                resp = client.get(f"{LRCLIB_BASE_URL}/search", params=search_params)
                items = resp.json() if resp.status_code == 200 else []

                if (not isinstance(items, list) or not items) and has_artist:
                    resp2 = client.get(
                        f"{LRCLIB_BASE_URL}/search",
                        params={"q": f"{clean_artist} {clean_title}"},
                    )
                    items = resp2.json() if resp2.status_code == 200 else []

                candidates: list[LyricsSearchCandidate] = []
                if isinstance(items, list):
                    for item in items:
                        if isinstance(item, dict):
                            cand = _item_to_candidate(item)
                            if cand is not None:
                                candidates.append(cand)

                if candidates:
                    ranked = _rank_candidates(
                        candidates,
                        target_duration=duration_sec if duration_sec > 0 else None,
                    )
                    best = ranked[0]
                    matched_synced = best.synced_lyrics
                    matched_plain = best.plain_lyrics

            if matched_synced or matched_plain:
                saved = save_track_lyrics_db(
                    track_id,
                    synced_lyrics=matched_synced,
                    plain_lyrics=matched_plain,
                    lyrics_source="online",
                    lyrics_offset_ms=0,
                )
                return "synced" if saved.has_synced else "plain"
    except Exception as exc:
        logger.info("Best-effort auto-fetch lyrics skipped for '%s': %s", title, exc)

    return None
