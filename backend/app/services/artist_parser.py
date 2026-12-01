"""
StudioFlow Phase 5 — Smart Individual Artist Parser.

Preserves the full display artist string in `tracks.artist` while cleanly
extracting individual contributing artists for Library -> Artists indexing,
search filtering, and clickable multi-artist links.
"""

from __future__ import annotations

import re
from typing import Optional

# Curated allowlist of singular artists / bands / duos whose official names contain
# commas, ampersands, plus signs, or "and". Ordered longest-first at match time.
PROTECTED_ARTISTS: tuple[str, ...] = (
    "Crosby, Stills, Nash & Young",
    "Tom Petty and the Heartbreakers",
    "Tom Petty & The Heartbreakers",
    "Daryl Hall & John Oates",
    "Bob Marley and the Wailers",
    "Bob Marley & The Wailers",
    "KC and the Sunshine Band",
    "KC & The Sunshine Band",
    "Florence and the Machine",
    "Florence + The Machine",
    "Gladys Knight & The Pips",
    "Crosby, Stills & Nash",
    "Sly & The Family Stone",
    "Emerson, Lake & Palmer",
    "Huey Lewis & The News",
    "Hootie & the Blowfish",
    "Echo & the Bunnymen",
    "Mike + The Mechanics",
    "Of Monsters and Men",
    "Earth, Wind & Fire",
    "Peter, Paul and Mary",
    "Peter, Paul & Mary",
    "Blood, Sweat & Tears",
    "Belle and Sebastian",
    "Belle & Sebastian",
    "Angus & Julia Stone",
    "Coheed and Cambria",
    "Tyler, The Creator",
    "for KING + COUNTRY",
    "for KING & COUNTRY",
    "For King & Country",
    "Simon & Garfunkel",
    "Kool & The Gang",
    "Above & Beyond",
    "Mumford & Sons",
    "Brooks & Dunn",
    "Chase & Status",
    "Tegan and Sara",
    "Tegan & Sara",
    "Hall & Oates",
    "Iron & Wine",
    "Dan + Shay",
    "She & Him",
    "Salt-N-Pepa",
    "Tears for Fears",
    "Maverick City Music",
    "Elevation Worship",
    "Symphony Worship",
    "True Worshippers",
    "Hillsong United",
    "JPCC Worship",
    "Bethel Music",
    "Daft Punk",
    "Maroon 5",
    "GMS Live",
)

# Pre-compile whole-phrase patterns sorted longest-first
_PROTECTED_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = tuple(
    (
        re.compile(
            r"(?<!\w)" + re.escape(name) + r"(?!\w)",
            re.IGNORECASE,
        ),
        name,
    )
    for name in sorted(PROTECTED_ARTISTS, key=len, reverse=True)
)

# Parenthesized / bracketed feature lists: "(feat. A & B)" or "[ft. C]"
_PAREN_FEAT_RE = re.compile(
    r"[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^\)\]]+)[\)\]]",
    re.IGNORECASE,
)

# Multi-artist delimiter pattern:
# - commas `,`
# - semicolons `;`
# - slashes `/`
# - ampersands surrounded by spaces ` & ` (preserves `R&B`)
# - collaboration `x` / `×` surrounded by spaces (preserves `EXO`, `Lil Nas X`, `Max`)
# - `feat.`, `ft.`, `featuring`, `with` (preceded by whitespace or punctuation)
_SPLIT_DELIM_RE = re.compile(
    r"(?:\s*(?:,|;|/)\s*)"
    r"|(?:\s+(?:&|×|[xX])\s+)"
    r"|(?:(?:\s+|(?<=[\)\].,]))(?:feat\.?|ft\.?|featuring|with)\s+)",
    re.IGNORECASE,
)


def normalize_artist_name(artist: Optional[str]) -> str:
    """Collapse internal/edge whitespace, strip stray delimiters while keeping balanced parentheses."""
    cleaned = re.sub(r"\s+", " ", (artist or "").strip())
    cleaned = cleaned.strip(" ,;/-")
    # Strip stray leading/trailing unmatched brackets without breaking balanced names like "Amoeba Culture (아메바컬쳐)"
    while cleaned.startswith("(") and cleaned.endswith(")") and cleaned.count("(") == 1 and cleaned.count(")") == 1:
        cleaned = cleaned[1:-1].strip()
    while cleaned.endswith(")") and cleaned.count(")") > cleaned.count("("):
        cleaned = cleaned[:-1].strip()
    while cleaned.startswith("(") and cleaned.count("(") > cleaned.count(")"):
        cleaned = cleaned[1:].strip()
    while cleaned.endswith("]") and cleaned.count("]") > cleaned.count("["):
        cleaned = cleaned[:-1].strip()
    while cleaned.startswith("[") and cleaned.count("[") > cleaned.count("]"):
        cleaned = cleaned[1:].strip()
    cleaned = cleaned.strip(" ,;/-")
    return cleaned if cleaned else "Unknown Artist"


def normalize_artist_key(artist: Optional[str]) -> str:
    """Return case-insensitive normalized grouping key for an artist name."""
    return normalize_artist_name(artist).lower()


def choose_preferred_display_name(existing: str, candidate: str) -> str:
    """
    Merge case-only duplicates cleanly (e.g. 'TULUS' vs 'Tulus' -> 'Tulus').
    Prefers mixed-case formatting over ALL CAPS or all lowercase.
    """
    def _quality_score(name: str) -> tuple[int, int]:
        has_upper = any(ch.isupper() for ch in name)
        has_lower = any(ch.islower() for ch in name)
        if has_upper and has_lower:
            return (2, len(name))
        if has_upper:
            return (1, len(name))
        return (0, len(name))

    return candidate if _quality_score(candidate) > _quality_score(existing) else existing


def split_artists(raw_artist: Optional[str]) -> list[str]:
    """
    Split a raw artist credit string into individual normalized artist names
    while protecting allowlisted bands/duos containing `,`, `&`, or `+`.

    Examples:
        "Yovie Widianto, Tulus, Glenn Fredly" -> ["Yovie Widianto", "Tulus", "Glenn Fredly"]
        "Earth, Wind & Fire feat. The Emotions" -> ["Earth, Wind & Fire", "The Emotions"]
        "Simon & Garfunkel" -> ["Simon & Garfunkel"]
        "Raisa (feat. Afgan)" -> ["Raisa", "Afgan"]
    """
    text = re.sub(r"\s+", " ", (raw_artist or "").strip())
    if not text:
        return ["Unknown Artist"]

    # 1. Protect singular allowlisted bands/duos with temporary tokens
    placeholders: dict[str, str] = {}
    working = text
    for idx, (pattern, canonical) in enumerate(_PROTECTED_PATTERNS):
        if pattern.search(working):
            token = f"__SF_PROTECTED_{idx}__"

            def _replace(match: re.Match[str], tok: str = token, canon: str = canonical) -> str:
                matched = match.group(0)
                # Keep canonical casing if matched was all-lowercase/all-caps, else preserve input
                placeholders[tok] = choose_preferred_display_name(canon, matched)
                return f" {tok} "

            working = pattern.sub(_replace, working)

    # 2. Unwrap parenthesized/bracketed feature blocks: "Artist A (feat. B & C)" -> "Artist A, B & C"
    working = _PAREN_FEAT_RE.sub(lambda m: f", {m.group(1)} ", working)

    # 3. Split on collaboration delimiters
    raw_parts = _SPLIT_DELIM_RE.split(working)

    results: list[str] = []
    seen_keys: set[str] = set()
    for part in raw_parts:
        restored = part
        for token, original in placeholders.items():
            if token in restored:
                restored = restored.replace(token, original)
        cleaned = normalize_artist_name(restored)
        if not cleaned or cleaned == "Unknown Artist":
            continue
        key = cleaned.lower()
        if key not in seen_keys:
            seen_keys.add(key)
            results.append(cleaned)

    return results if results else ["Unknown Artist"]


def artist_matches(raw_artist: Optional[str], target_artist: str) -> bool:
    """Return True if `target_artist` matches any exact parsed individual artist on the track."""
    target_key = normalize_artist_key(target_artist)
    if not target_key:
        return False
    return any(normalize_artist_key(part) == target_key for part in split_artists(raw_artist))
