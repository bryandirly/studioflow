"""
StudioFlow v1.0.2 — Deterministic Track Title & Artist Cleaner.

Strips YouTube/video clutter (`(Official Lyric Video)`, `(Lyrics Video)`,
`| Begin Again Open Mic`, `[JPN/CHN]`, etc.), extracts `feat.`/`ft.` credits
into `artist` without losing featured artists, strips redundant `<Artist> - <Song>`
prefixes/suffixes, and promotes real artists when `raw_artist` is a distributor
or fan-channel label (`Sony Music Entertainment`, `VEVO`, `Topic`, `Fan Channel`).
"""

from __future__ import annotations

import re
from typing import Optional

from app.services.artist_parser import (
    choose_preferred_display_name,
    normalize_artist_key,
    normalize_artist_name,
    split_artists,
)

# Bracketed noise blocks like "(Official Lyric Video)", "[Official Music Video]", "(Lyrics Video)", "[JPN/CHN]"
_BRACKET_NOISE_RE = re.compile(
    r"[\(\[\{【]\s*(?:"
    r"official\s*(?:music\s*)?(?:video|audio|lyric(?:s)?\s*video|lyrics?|visualizer|mv|m/v|clip)|"
    r"lyric(?:s)?\s*(?:video|audio)?|"
    r"audio\s*(?:only|video|official)?|"
    r"music\s*video|"
    r"official\s*(?:hd|4k|uhd)\s*(?:video|audio)?|"
    r"visualizer|lyric\s*visualizer|"
    r"m/v|mv|official\s*mv|"
    r"hd|4k|uhd|hq|1080p|720p|"
    r"full\s*(?:hd|audio|song|mv|video)|"
    r"color\s*coded\s*lyrics?(?:[^\)\]\}]*)|"
    r"han(?:/rom(?:/eng)?)?(?:\s*lyrics?)?|"
    r"(?:eng|kor|jpn|chn|ind|sub)(?:\s*/\s*(?:eng|kor|jpn|chn|ind|rom|han|sub))+|"
    r"(?:eng|indo|id)\s*sub(?:s)?|"
    r"with\s*lyrics?"
    r")\s*[\)\]\}】]",
    re.IGNORECASE,
)

# Unbracketed noise tokens that sometimes appear inline at the end of a title
_INLINE_NOISE_RE = re.compile(
    r"(?:\s+|^)(?:"
    r"official\s*(?:music\s*)?(?:video|audio|lyric(?:s)?\s*video|visualizer|mv|m/v)|"
    r"lyric(?:s)?\s*video|"
    r"music\s*video|"
    r"full\s*audio|"
    r"color\s*coded\s*lyrics?"
    r")(?=$|\s+[\(\[\|]|[\s\-\|]+$|\s+(?:ft\.?|feat\.?|featuring)\b)",
    re.IGNORECASE,
)

# Trailing pipe/vertical-bar segments like "| Official Music Video" or "| Begin Again Open Mic (비긴어게인...)"
_PIPE_NOISE_RE = re.compile(
    r"\s*[\|｜]\s*(?:"
    r"official\b.*|"
    r"lyric(?:s)?\b.*|"
    r"music\s*video\b.*|"
    r"m/v\b.*|mv\b.*|"
    r"begin\s*again\b.*|"
    r"비긴어게인.*|"
    r"live\s*clip\b.*|"
    r"colors\s*show\b.*|"
    r"vevo\b.*|"
    r"hd\b.*|4k\b.*"
    r")$",
    re.IGNORECASE,
)

# Bracketed featured artists: "(feat. Rony Parulian)", "[ft. Nathan Sykes]"
_BRACKET_FEAT_RE = re.compile(
    r"[\(\[\{]\s*(?:feat\.?|ft\.?|featuring)\s+([^\)\]\}]+)[\)\]\}]",
    re.IGNORECASE,
)

# Inline featured artists at end (or before a separator): "ft. Nathan Sykes", "feat. X"
_INLINE_FEAT_RE = re.compile(
    r"(?:\s+|^)(?:feat\.?|ft\.?|featuring)\s+([^\|\(\[\{]+?)(?=\s*(?:[\|\(\[\{]|$))",
    re.IGNORECASE,
)

# Distributor, label, VEVO, Topic, fan-channel, or broadcast uploader patterns
_DISTRIBUTOR_ARTIST_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bsony\s+music\b", re.IGNORECASE),
    re.compile(r"\buniversal\s+music\b", re.IGNORECASE),
    re.compile(r"\bwarner\s+music\b", re.IGNORECASE),
    re.compile(r"\bmusica\s+studio(?:'?s)?\b", re.IGNORECASE),
    re.compile(r"\btrinity\s+optima\b", re.IGNORECASE),
    re.compile(r"\baquarius\s+musikindo\b", re.IGNORECASE),
    re.compile(r"\bemi\s+music\b", re.IGNORECASE),
    re.compile(r"\bvevo\b", re.IGNORECASE),
    re.compile(r"\bfan\s*channel\b", re.IGNORECASE),
    re.compile(r"\bbegin\s*again\b", re.IGNORECASE),
    re.compile(r"\b1thek\b", re.IGNORECASE),
    re.compile(r"\bstone\s+music\b", re.IGNORECASE),
    re.compile(r"\bgenie\s+music\b", re.IGNORECASE),
    re.compile(r"\bsm\s*town\b", re.IGNORECASE),
    re.compile(r"\bjyp\s+entertainment\b", re.IGNORECASE),
    re.compile(r"\bhybe\s+labels\b", re.IGNORECASE),
    re.compile(r"\bamoeba\s+culture\b", re.IGNORECASE),
    re.compile(r"\bentertainment\b", re.IGNORECASE),
    re.compile(r"\brecords\b", re.IGNORECASE),
    re.compile(r"\bmedia\b", re.IGNORECASE),
    re.compile(r"\bchannel\b", re.IGNORECASE),
    re.compile(r"\bofficial\s*(?:tv|channel|music)?\b", re.IGNORECASE),
    re.compile(r"\bmusic\s*(?:tv|official|hub|video|world)\b", re.IGNORECASE),
    re.compile(r"\s*-\s*topic$", re.IGNORECASE),
)

_GENERIC_ARTISTS = {"", "unknown artist", "various artists", "youtube", "spotify"}


def _norm_compare(text: str) -> str:
    """Normalize a string for tolerant artist-to-title comparison (Unicode-safe)."""
    cleaned = re.sub(r"[^\w]+", " ", (text or "").lower(), flags=re.UNICODE).strip()
    return re.sub(r"\s+", " ", cleaned)


def _is_distributor_or_generic_artist(artist: str) -> bool:
    clean = (artist or "").strip()
    if clean.lower() in _GENERIC_ARTISTS:
        return True
    if "•" in clean or "·" in clean:
        return True
    return any(pat.search(clean) for pat in _DISTRIBUTOR_ARTIST_PATTERNS)


def _artist_side_matches(candidate_side: str, current_artist: str) -> bool:
    """
    Check if one half of `<Left> - <Right>` corresponds to `current_artist`.
    Handles exact case-insensitive matches, punctuation differences, multi-artist lists,
    and prefix sub-brands like `GMS Live Kidz` under `GMS Live`.
    """
    cand_norm = _norm_compare(candidate_side)
    art_norm = _norm_compare(current_artist)
    if not cand_norm or not art_norm:
        return False
    if cand_norm == art_norm:
        return True

    # Prefix sub-brand (e.g. "gms live kidz" starts with "gms live " and artist has >= 2 words or >= 5 chars)
    if len(art_norm) >= 5 and cand_norm.startswith(art_norm + " "):
        return True

    # Multi-artist match (e.g. candidate matches all or primary individual artists)
    art_parts = [_norm_compare(p) for p in split_artists(current_artist) if p != "Unknown Artist"]
    cand_parts = [_norm_compare(p) for p in split_artists(candidate_side) if p != "Unknown Artist"]
    if art_parts and cand_parts:
        if set(cand_parts) == set(art_parts):
            return True
        if len(cand_parts) == 1 and cand_parts[0] in art_parts:
            return True

    return False


def _merge_artists(existing_artist: str, additions: list[str]) -> str:
    """Merge extracted featured artists cleanly into `existing_artist` without duplicates."""
    base_parts = [
        p for p in split_artists(existing_artist)
        if p and p.lower() not in _GENERIC_ARTISTS
    ]
    seen: dict[str, int] = {}
    ordered: list[str] = []

    for part in base_parts:
        key = normalize_artist_key(part)
        if key not in seen:
            seen[key] = len(ordered)
            ordered.append(part)

    for raw_add in additions:
        for part in split_artists(raw_add):
            if not part or part.lower() in _GENERIC_ARTISTS:
                continue
            key = normalize_artist_key(part)
            if key in seen:
                idx = seen[key]
                ordered[idx] = choose_preferred_display_name(ordered[idx], part)
            else:
                seen[key] = len(ordered)
                ordered.append(part)

    return ", ".join(ordered) if ordered else "Unknown Artist"


def _strip_surrounding_quotes(text: str) -> str:
    """Strip matching outer quote wrappers such as ‘I Feel Love’ or 'I Feel Love'."""
    t = text.strip()
    pairs = (
        ("'", "'"),
        ('"', '"'),
        ("‘", "’"),
        ("“", "”"),
        ("「", "」"),
        ("『", "』"),
    )
    for left, right in pairs:
        if len(t) >= 3 and t.startswith(left) and t.endswith(right):
            inner = t[len(left) : -len(right)].strip()
            if inner and left not in inner and right not in inner:
                return inner
    return t


def _looks_like_artist_credit(side: str) -> bool:
    """Heuristic guard before promoting `<Left>` from `<Left> - <Right>` as an artist."""
    s = side.strip()
    if not s or len(s) > 70:
        return False
    # Reject sentences or commentary-like titles
    words = s.split()
    if len(words) > 9:
        return False
    if any(ch in s for ch in ("?", "!", "♬", "♪")):
        # Allow short band names ending with ! like "HIVI!" or "P!nk"
        if not (len(words) <= 2 and s.endswith("!")):
            return False
    return True


def clean_track_metadata(raw_title: Optional[str], raw_artist: Optional[str]) -> tuple[str, str]:
    """
    Deterministically clean a track's `(title, artist)` metadata.

    Returns `(clean_title, clean_artist)` while preserving legitimate subtitles,
    edition tags (e.g. `(Israel Edition)`, `(Arti Menunggu)`), and featured artists.
    Never returns an empty title.
    """
    original_title = re.sub(r"\s+", " ", (raw_title or "").strip())
    original_artist = re.sub(r"\s+", " ", (raw_artist or "").strip())

    if not original_title:
        return ("Untitled Track", original_artist or "Unknown Artist")

    title = original_title
    artist = original_artist or "Unknown Artist"

    # Clean YouTube auto-topic suffix on artist right away (e.g. "Afgan - Topic" -> "Afgan")
    artist = re.sub(r"\s*[-–—]\s*Topic$", "", artist, flags=re.IGNORECASE).strip() or "Unknown Artist"

    # 1. Strip trailing pipe/bar broadcast/video clutter first (e.g., "| Official Music Video", "| Begin Again Open Mic")
    title = _PIPE_NOISE_RE.sub("", title).strip()

    # 2. Extract bracketed feat./ft. credits before stripping bracket noise
    extracted_feats: list[str] = []

    def _collect_feat(match: re.Match[str]) -> str:
        feat_val = match.group(1).strip(" -–—|,;")
        if feat_val:
            extracted_feats.append(feat_val)
        return " "

    title = _BRACKET_FEAT_RE.sub(_collect_feat, title)

    # 3. Strip bracketed video/audio/quality/subtitle noise iteratively
    for _ in range(4):
        updated = _BRACKET_NOISE_RE.sub(" ", title)
        if updated == title:
            break
        title = updated

    # 4. Extract inline unbracketed `feat. X` / `ft. X` (e.g. "Almost Is Never Enough ft. Nathan Sykes")
    title = _INLINE_FEAT_RE.sub(_collect_feat, title)

    # 5. Strip inline unbracketed video/audio clutter (e.g. "Official Video", "Lyrics Video")
    for _ in range(2):
        updated = _INLINE_NOISE_RE.sub(" ", title)
        if updated == title:
            break
        title = updated

    # Re-check trailing pipe noise in case something remained
    title = _PIPE_NOISE_RE.sub("", title).strip()

    # Clean empty parentheses/brackets left behind
    title = re.sub(r"[\(\[\{]\s*[\)\]\}]", " ", title)
    title = re.sub(r"\s+", " ", title).strip(" -–—|")

    # 6. Strip redundant `<Artist> - <Song>` / `<Song> - <Artist>` OR promote real artist from distributor channels
    # Match spaced dash separators (` - `, ` – `, ` — `) so hyphenated titles like "Dunia Tipu-Tipu" or "Waktu-Mu" stay intact.
    dash_match = re.split(r"\s+[-–—]\s+", title, maxsplit=1)
    if len(dash_match) == 2:
        left, right = dash_match[0].strip(), dash_match[1].strip()
        if left and right:
            if _artist_side_matches(left, artist):
                # Strip redundant artist prefix; also polish ALL-CAPS artist name if prefix has nicer mixed case
                if _norm_compare(left) == _norm_compare(artist):
                    artist = choose_preferred_display_name(artist, left)
                title = right
            elif _artist_side_matches(right, artist):
                if _norm_compare(right) == _norm_compare(artist):
                    artist = choose_preferred_display_name(artist, right)
                title = left
            elif _is_distributor_or_generic_artist(artist) and _looks_like_artist_credit(left):
                # Promote real artist from "<Real Artist> - <Song>" when uploader is a label/fan channel
                promoted_parts = split_artists(left)
                artist = ", ".join(promoted_parts) if promoted_parts else normalize_artist_name(left)
                title = right

    # 7. Strip outer decorative quotes around the remaining title (e.g., ‘I Feel Love’ -> I Feel Love)
    title = _strip_surrounding_quotes(title)

    # Also clean any trailing stray separators / double spaces
    title = re.sub(r"\s+", " ", title).strip(" -–—|")

    # 8. Merge extracted featured artists cleanly into `artist`
    if extracted_feats:
        artist = _merge_artists(artist, extracted_feats)
    else:
        artist = normalize_artist_name(artist)

    # Safety guard: never return an empty title
    final_title = title if title else original_title
    final_artist = artist if artist else (original_artist or "Unknown Artist")
    return final_title, final_artist
