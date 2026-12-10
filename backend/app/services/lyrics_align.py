"""
StudioFlow v1.0.5 — Cover-Resilient Karaoke AI Lyrics Alignment & Marker/Pin Parser.

Pure-Python sequence aligner coupling `faster-whisper` word timestamps + isolated
Vocal Activity Envelope (`vocal_segments`) with forgiving user markup:
- Instrumental / break anchors (case-insensitive, Indonesian & English):
  `[Intro]`, `[Instrumen]`, `[Instrumental]`, `[Interlude]`, `[Solo]`,
  `[Guitar Solo]`, `[Piano Solo]`, `[Sax Solo]`, `[Break]`, `[Pause]`,
  `[Music]`, `[Outro]` (and `♪ Intro` / `♪ Instrumental` display round-tripping).
- Non-sung structural section headers (excluded from Whisper word matching):
  `[Verse]`, `[Verse 1]`, `[Chorus]`, `[Reff]`, `[Pre-Chorus]`, `[Bridge]`,
  `[Tag]`, `[Ending]`, `[Hook]`, `[Refrain]`.
- Optional precision time pins (`[mm:ss]` / `[m:ss]` / `[mm:ss.xx]`) on any lyric
  line OR instrumental marker acting as hard locked anchors (`±0.00s`), partitioning
  all surrounding unpinned lines cleanly.
- Word-level DP sequence alignment with vocal-activity-envelope snapping (never
  stretching a sung line across an instrumental solo) and automatic `>= 4.0s`
  non-vocal break insertion (`♪ Intro`, `♪ Instrumental`, `♪ Outro`).
"""

from __future__ import annotations

from dataclasses import dataclass
from difflib import SequenceMatcher
import re
from typing import Any, Literal, Optional
import unicodedata


# Leading optional time pin: `[00:24]`, `[1:42]`, `[00:24.50]`
_LEADING_PIN_RE = re.compile(r"^\s*\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)$")
_INLINE_LRC_TAG_RE = re.compile(r"\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]")

# Instrumental / break markers (standalone line, Indonesian + English, case-insensitive)
_INSTRUMENTAL_BRACKET_RE = re.compile(
    r"^\s*[\[\(\{]\s*("
    r"intro(?:\s*\d+)?|"
    r"outro(?:\s*\d+)?|"
    r"instrumen(?:tal)?(?:\s*\d+)?|"
    r"interlude(?:\s*\d+)?|"
    r"(?:(?:guitar|piano|sax(?:ophone)?|drum|bass|violin|synth|keys?|keyboard|organ|trumpet|flute|cello|string)\s+)?solo(?:\s*\d+)?|"
    r"break(?:\s*\d+)?|"
    r"pause(?:\s*\d+)?|"
    r"musi[ck](?:\s*\d+)?"
    r")\s*[\]\)\}]\s*$",
    re.IGNORECASE,
)
_INSTRUMENTAL_NOTE_RE = re.compile(
    r"^\s*[♪♫🎵🎶]+\s*("
    r"intro(?:\s*\d+)?|"
    r"outro(?:\s*\d+)?|"
    r"instrumen(?:tal)?(?:\s*\d+)?|"
    r"interlude(?:\s*\d+)?|"
    r"(?:(?:guitar|piano|sax(?:ophone)?|drum|bass|violin|synth|keys?|keyboard|organ|trumpet|flute|cello|string)\s+)?solo(?:\s*\d+)?|"
    r"break(?:\s*\d+)?|"
    r"pause(?:\s*\d+)?|"
    r"musi[ck](?:\s*\d+)?"
    r")\s*$",
    re.IGNORECASE,
)
_BARE_MUSIC_NOTE_RE = re.compile(r"^\s*[♪♫🎵🎶\s\.\-–—~]+\s*$")

# Non-sung section headers (excluded from Whisper matching)
_SECTION_HEADER_BRACKET_RE = re.compile(
    r"^\s*[\[\(\{]\s*("
    r"verse(?:\s*\d+)?|"
    r"chorus(?:\s*\d+)?|"
    r"reff(?:\s*\d+)?|"
    r"pre[- ]?chorus(?:\s*\d+)?|"
    r"post[- ]?chorus(?:\s*\d+)?|"
    r"bridge(?:\s*\d+)?|"
    r"tag(?:\s*\d+)?|"
    r"ending(?:\s*\d+)?|"
    r"hook(?:\s*\d+)?|"
    r"refrain(?:\s*\d+)?|"
    r"coda(?:\s*\d+)?|"
    r"vamp(?:\s*\d+)?"
    r")\s*[\]\)\}]\s*$",
    re.IGNORECASE,
)
_SECTION_HEADER_PLAIN_RE = re.compile(
    r"^\s*("
    r"verse|chorus|reff|pre[- ]?chorus|post[- ]?chorus|bridge|intro|outro|"
    r"hook|refrain|interlude|instrumen(?:tal)?|solo|coda|tag|ending|vamp"
    r")(?:\s*\d+)?\s*:\s*$",
    re.IGNORECASE,
)
_REPEAT_ONLY_RE = re.compile(r"^\s*[\(\[]?\s*(?:x\s*\d+|\d+\s*x)\s*[\)\]]?\s*$", re.IGNORECASE)
_INLINE_REPEAT_RE = re.compile(r"\s*[\(\[]\s*(?:x\s*\d+|\d+\s*x)\s*[\)\]]\s*$", re.IGNORECASE)
_PUNCT_STRIP_RE = re.compile(r"[^\w\s]+", re.UNICODE)
_WHITESPACE_RE = re.compile(r"\s+")


@dataclass
class StructuredLyricEntry:
    kind: Literal["lyric", "instrumental", "section"]
    text: str
    marker_label: Optional[str] = None
    pinned_time: Optional[float] = None


@dataclass
class AlignedLyricSegment:
    start_time: float
    end_time: float
    text: str
    is_instrumental: bool = False
    section_label: Optional[str] = None
    syllables: Optional[list[dict[str, Any]]] = None


def _is_cjk_char(ch: str) -> bool:
    code = ord(ch)
    return (
        0x3040 <= code <= 0x30FF  # Hiragana / Katakana
        or 0x4E00 <= code <= 0x9FFF  # CJK Unified Ideographs
        or 0x3400 <= code <= 0x4DBF  # CJK Extension A
    )


def normalize_lyric_text(text: str) -> str:
    """Normalize lyric line for language-agnostic fuzzy comparison."""
    s = unicodedata.normalize("NFKC", text or "").lower()
    s = _PUNCT_STRIP_RE.sub(" ", s)
    return _WHITESPACE_RE.sub(" ", s).strip()


def tokenize_multilingual(text: str) -> list[str]:
    """Tokenize Latin/Indonesian/Korean by words and CJK/Japanese runs by character."""
    norm = normalize_lyric_text(text)
    if not norm:
        return []
    tokens: list[str] = []
    for raw_tok in norm.split():
        if any(_is_cjk_char(ch) for ch in raw_tok):
            buf: list[str] = []
            for ch in raw_tok:
                if _is_cjk_char(ch):
                    if buf:
                        tokens.append("".join(buf))
                        buf = []
                    tokens.append(ch)
                else:
                    buf.append(ch)
            if buf:
                tokens.append("".join(buf))
        else:
            tokens.append(raw_tok)
    return tokens


def _normalize_instrumental_label(raw: str) -> str:
    cleaned = _WHITESPACE_RE.sub(" ", (raw or "").strip())
    low = cleaned.lower()
    if low == "intro" or low.startswith("intro "):
        return "Intro" if low == "intro" else cleaned.title()
    if low == "outro" or low.startswith("outro "):
        return "Outro" if low == "outro" else cleaned.title()
    if low in ("instrumen", "instrumental", "music", "musik"):
        return "Instrumental"
    if low.startswith("instrumen ") or low.startswith("instrumental "):
        suffix = cleaned.split(" ", 1)[1].strip()
        return f"Instrumental {suffix}" if suffix else "Instrumental"
    if low == "interlude" or low.startswith("interlude "):
        return "Interlude" if low == "interlude" else cleaned.title()
    return " ".join(w.capitalize() for w in cleaned.split())


def _normalize_section_label(raw: str) -> str:
    cleaned = _WHITESPACE_RE.sub(" ", (raw or "").strip().rstrip(":"))
    parts = cleaned.split("-")
    titled = "-".join(" ".join(w.capitalize() for w in p.split()) for p in parts)
    return titled


def _parse_leading_timestamp(line: str) -> tuple[Optional[float], str]:
    """Extract optional leading `[mm:ss]` / `[m:ss]` / `[mm:ss.xx]` pin from a line."""
    m = _LEADING_PIN_RE.match(line)
    if not m:
        return None, line.strip()
    mins = int(m.group(1))
    secs = int(m.group(2))
    frac_raw = m.group(3) or ""
    if len(frac_raw) == 1:
        frac = int(frac_raw) / 10.0
    elif len(frac_raw) == 2:
        frac = int(frac_raw) / 100.0
    elif len(frac_raw) >= 3:
        frac = int(frac_raw[:3]) / 1000.0
    else:
        frac = 0.0
    pinned = round(max(0.0, mins * 60 + secs + frac), 3)
    remainder = _INLINE_LRC_TAG_RE.sub("", m.group(4) or "").strip()
    return pinned, remainder


def classify_marker_line(text: str) -> tuple[Literal["lyric", "instrumental", "section"], Optional[str]]:
    """Classify a timestamp-stripped line into `instrumental`, `section`, or `lyric`."""
    trimmed = (text or "").strip()
    if not trimmed:
        return "lyric", None

    m_inst = _INSTRUMENTAL_BRACKET_RE.match(trimmed) or _INSTRUMENTAL_NOTE_RE.match(trimmed)
    if m_inst:
        return "instrumental", _normalize_instrumental_label(m_inst.group(1))

    if any(ch in trimmed for ch in ("♪", "♫", "🎵", "🎶")) and _BARE_MUSIC_NOTE_RE.match(trimmed):
        return "instrumental", "Instrumental"

    m_sec = _SECTION_HEADER_BRACKET_RE.match(trimmed)
    if m_sec:
        return "section", _normalize_section_label(m_sec.group(1))

    m_plain = _SECTION_HEADER_PLAIN_RE.match(trimmed)
    if m_plain:
        lbl = m_plain.group(1).strip().lower()
        if lbl in ("intro", "outro", "interlude", "instrumen", "instrumental", "solo"):
            return "instrumental", _normalize_instrumental_label(trimmed.rstrip(":"))
        return "section", _normalize_section_label(trimmed)

    return "lyric", None


def parse_structured_lyrics(
    raw_text: Optional[str],
    *,
    honor_pins: bool = True,
) -> list[StructuredLyricEntry]:
    """
    Parse user-editable lyrics text into structured entries supporting:
    - Instrumental break anchors (`[Intro]`, `[Instrumen]`, `[Interlude]`, `[Solo]`, `[Outro]`, `♪ Instrumental`)
    - Non-sung section headers (`[Verse 1]`, `[Chorus]`, `[Reff]`, `[Bridge]`)
    - Optional precision time pins (`[00:24] Lyric text` or `[01:42] [Instrumen]`)
    - Exact preservation of user lyric spelling, punctuation, and casing.
    """
    if not raw_text or not raw_text.strip():
        return []

    entries: list[StructuredLyricEntry] = []
    for raw_line in raw_text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if not raw_line.strip():
            continue

        pinned_time: Optional[float] = None
        if honor_pins:
            pinned_time, body = _parse_leading_timestamp(raw_line)
        else:
            body = _INLINE_LRC_TAG_RE.sub("", raw_line).strip()

        if not body:
            continue

        kind, marker_label = classify_marker_line(body)
        if kind == "instrumental":
            label = marker_label or "Instrumental"
            entries.append(
                StructuredLyricEntry(
                    kind="instrumental",
                    text=f"♪ {label}",
                    marker_label=label,
                    pinned_time=pinned_time,
                )
            )
            continue

        if kind == "section":
            entries.append(
                StructuredLyricEntry(
                    kind="section",
                    text=f"[{marker_label or body.strip('[]() ')}]",
                    marker_label=marker_label or body.strip("[]() "),
                    pinned_time=None,
                )
            )
            continue

        if _REPEAT_ONLY_RE.match(body):
            continue

        entries.append(
            StructuredLyricEntry(
                kind="lyric",
                text=body,
                marker_label=None,
                pinned_time=pinned_time,
            )
        )

    return entries


def parse_editable_reference_lines(raw_text: Optional[str]) -> list[str]:
    """Extract ordered lyric lines while strictly preserving user spelling & punctuation.

    Strips inline LRC timestamps (`[mm:ss.xx]`) and blank lines so edited lines
    map cleanly 1-to-1 with what the user wrote.
    """
    if not raw_text or not raw_text.strip():
        return []
    lines: list[str] = []
    for raw_line in raw_text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = _INLINE_LRC_TAG_RE.sub("", raw_line).strip()
        if not line:
            continue
        lines.append(line)
    return lines


def parse_reference_lines(raw_text: Optional[str]) -> list[str]:
    """Extract sung lyric lines only, stripping blank lines, pins, instrumental & section tags."""
    entries = parse_structured_lyrics(raw_text, honor_pins=False)
    cleaned: list[str] = []
    for ent in entries:
        if ent.kind != "lyric":
            continue
        line = _INLINE_REPEAT_RE.sub("", ent.text).strip()
        if not line or not normalize_lyric_text(line):
            continue
        cleaned.append(line)
    return cleaned


def build_whisper_initial_prompt(ref_lines: list[str], max_chars: int = 180) -> Optional[str]:
    """
    Build a concise, deduplicated vocabulary hint (<= max_chars) for Whisper's
    `initial_prompt` to bias spelling & language detection without causing loops.
    Excludes bracket tags (`[Intro]`, `[Instrumen]`, `[Verse]`) automatically.
    """
    if not ref_lines:
        return None

    seen_norms: set[str] = set()
    parts: list[str] = []
    total_len = 0

    for line in ref_lines:
        kind, _ = classify_marker_line(line)
        if kind != "lyric":
            continue
        norm = normalize_lyric_text(line)
        if not norm or norm in seen_norms:
            continue
        seen_norms.add(norm)
        candidate = line.strip()
        projected = total_len + len(candidate) + (2 if parts else 0)
        if projected > max_chars:
            if not parts:
                parts.append(candidate[:max_chars].rsplit(" ", 1)[0].strip() or candidate[:max_chars])
            break
        parts.append(candidate)
        total_len = projected

    prompt = ", ".join(parts).strip()
    return prompt or None


def compute_line_similarity(whisper_text: str, ref_text: str) -> float:
    """
    Compute robust [0.0, 1.0] fuzzy similarity combining character SequenceMatcher
    and fuzzy token-level overlap (handling Latin, Indonesian, Korean, Japanese, Mandarin),
    with a length-ratio guard so a 1-word fragment never falsely overwrites a long line.
    """
    nw = normalize_lyric_text(whisper_text)
    nr = normalize_lyric_text(ref_text)
    if not nw or not nr:
        return 0.0
    if nw == nr:
        return 1.0

    char_ratio = SequenceMatcher(None, nw, nr).ratio()

    w_tokens = tokenize_multilingual(nw)
    r_tokens = tokenize_multilingual(nr)
    if not w_tokens or not r_tokens:
        return char_ratio

    def _fuzzy_cover(src: list[str], dst: list[str]) -> float:
        total = 0.0
        for tok in src:
            best = 0.0
            for cand in dst:
                if tok == cand:
                    best = 1.0
                    break
                r = SequenceMatcher(None, tok, cand).ratio()
                if r > best:
                    best = r
            total += best if best >= 0.62 else best * 0.35
        return total / len(src)

    prec = _fuzzy_cover(w_tokens, r_tokens)
    rec = _fuzzy_cover(r_tokens, w_tokens)
    token_f1 = (2.0 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0

    len_ratio = min(len(nw), len(nr)) / max(len(nw), len(nr))
    len_factor = 1.0 if len_ratio >= 0.45 else (0.55 + len_ratio)

    combined = max(char_ratio, 0.52 * char_ratio + 0.48 * token_f1)
    return min(1.0, combined * len_factor)


def _best_ref_match(
    text: str,
    ref_lines: list[str],
    last_ref_idx: Optional[int],
) -> tuple[int, float, float]:
    best_idx = -1
    best_raw = 0.0
    best_boosted = 0.0

    for idx, ref_line in enumerate(ref_lines):
        raw = compute_line_similarity(text, ref_line)
        bonus = 0.0
        if last_ref_idx is not None:
            if idx == last_ref_idx + 1:
                bonus = 0.07
            elif idx == last_ref_idx + 2:
                bonus = 0.035
        boosted = raw + bonus
        if boosted > best_boosted:
            best_boosted = boosted
            best_raw = raw
            best_idx = idx

    return best_idx, best_raw, best_boosted


def reconcile_whisper_with_reference(
    whisper_segments: list[tuple[float, float, str]],
    reference_lyrics: Optional[str],
    match_threshold: float = 0.52,
) -> tuple[list[tuple[float, float, str]], int]:
    """Partial-lyrics-safe reconciliation preserving unmatched Whisper segments."""
    if not whisper_segments:
        return [], 0

    ref_lines = parse_reference_lines(reference_lyrics)
    if not ref_lines:
        return list(whisper_segments), 0

    reconciled: list[tuple[float, float, str]] = []
    matched_count = 0
    last_ref_idx: Optional[int] = None

    i = 0
    n = len(whisper_segments)
    while i < n:
        start_t, end_t, w_text = whisper_segments[i]
        best_r, raw_single, _ = _best_ref_match(w_text, ref_lines, last_ref_idx)

        if i + 1 < n:
            next_start, next_end, next_text = whisper_segments[i + 1]
            gap = next_start - end_t
            if gap <= 2.5:
                merged_text = f"{w_text.strip()} {next_text.strip()}".strip()
                m_idx, raw_merged, _ = _best_ref_match(merged_text, ref_lines, last_ref_idx)
                _, raw_next, _ = _best_ref_match(next_text, ref_lines, last_ref_idx)
                if (
                    m_idx >= 0
                    and raw_merged >= max(match_threshold + 0.06, 0.58)
                    and raw_merged >= max(raw_single, raw_next) + 0.10
                ):
                    reconciled.append((start_t, max(start_t, next_end), ref_lines[m_idx]))
                    matched_count += 1
                    last_ref_idx = m_idx
                    i += 2
                    continue

        w_words = tokenize_multilingual(w_text)
        if len(w_words) >= 6 and len(ref_lines) >= 2:
            best_pair_idx = -1
            best_pair_raw = 0.0
            best_pair_boosted = 0.0
            for r_idx in range(len(ref_lines) - 1):
                pair_ref = f"{ref_lines[r_idx]} {ref_lines[r_idx + 1]}"
                raw_pair = compute_line_similarity(w_text, pair_ref)
                bonus = 0.06 if (last_ref_idx is not None and r_idx == last_ref_idx + 1) else 0.0
                if raw_pair + bonus > best_pair_boosted:
                    best_pair_boosted = raw_pair + bonus
                    best_pair_raw = raw_pair
                    best_pair_idx = r_idx

            if (
                best_pair_idx >= 0
                and best_pair_raw >= max(match_threshold + 0.08, 0.60)
                and best_pair_raw >= raw_single + 0.10
            ):
                r1 = ref_lines[best_pair_idx]
                r2 = ref_lines[best_pair_idx + 1]
                len1 = max(1, len(normalize_lyric_text(r1)))
                len2 = max(1, len(normalize_lyric_text(r2)))
                ratio1 = len1 / (len1 + len2)
                dur = max(0.4, end_t - start_t)
                mid_t = round(start_t + dur * ratio1, 3)
                reconciled.append((start_t, mid_t, r1))
                reconciled.append((mid_t, max(mid_t, end_t), r2))
                matched_count += 2
                last_ref_idx = best_pair_idx + 1
                i += 1
                continue

        if best_r >= 0 and raw_single >= match_threshold:
            reconciled.append((start_t, end_t, ref_lines[best_r]))
            matched_count += 1
            last_ref_idx = best_r
        else:
            reconciled.append((start_t, end_t, w_text))

        i += 1

    return reconciled, matched_count


# ---------------------------------------------------------------------------
# Vocal Activity Envelope Helpers
# ---------------------------------------------------------------------------

def _build_word_stream(
    whisper_segments: list[tuple[float, float, str]],
    whisper_words: Optional[list[tuple[float, float, str]]] = None,
) -> list[tuple[float, float, str]]:
    """Build a clean chronological token stream `(start_t, end_t, norm_token)`."""
    raw_items: list[tuple[float, float, str]] = []
    if whisper_words:
        for st, en, txt in whisper_words:
            toks = tokenize_multilingual(txt)
            if not toks:
                continue
            if len(toks) == 1:
                raw_items.append((float(st), max(float(st) + 0.04, float(en)), toks[0]))
            else:
                span = max(0.05 * len(toks), float(en) - float(st))
                step = span / len(toks)
                for i, t in enumerate(toks):
                    raw_items.append((float(st) + i * step, float(st) + (i + 1) * step, t))
    else:
        for st, en, txt in whisper_segments:
            toks = tokenize_multilingual(txt)
            if not toks:
                continue
            span = max(0.08 * len(toks), float(en) - float(st))
            step = span / len(toks)
            for i, t in enumerate(toks):
                raw_items.append((float(st) + i * step, float(st) + (i + 1) * step, t))

    raw_items.sort(key=lambda x: (x[0], x[1]))
    return raw_items


def _vocal_coverage_in_window(
    vocal_segments: list[tuple[float, float]],
    t0: float,
    t1: float,
) -> float:
    """Return fraction [0.0..1.0] of `[t0, t1]` overlapped by `vocal_segments`."""
    span = t1 - t0
    if span <= 0.05 or not vocal_segments:
        return 0.0
    covered = 0.0
    for vs, ve in vocal_segments:
        if ve <= t0:
            continue
        if vs >= t1:
            break
        covered += max(0.0, min(t1, ve) - max(t0, vs))
    return min(1.0, covered / span)


def _has_large_silence_gap_inside(
    vocal_segments: list[tuple[float, float]],
    t0: float,
    t1: float,
    min_gap_sec: float = 3.2,
) -> bool:
    """Return True if `[t0, t1]` straddles an interior non-vocal gap >= `min_gap_sec`."""
    if not vocal_segments or (t1 - t0) < min_gap_sec + 0.5:
        return False
    prev_end: Optional[float] = None
    for vs, ve in vocal_segments:
        if ve <= t0 + 0.1:
            continue
        if vs >= t1 - 0.1:
            break
        if prev_end is not None and (vs - prev_end) >= min_gap_sec:
            return True
        prev_end = max(prev_end or ve, ve)
    return False


def _clip_vocal_segments(
    vocal_segments: list[tuple[float, float]],
    lo_t: float,
    hi_t: float,
) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for vs, ve in vocal_segments:
        if ve <= lo_t:
            continue
        if vs >= hi_t:
            break
        a = max(lo_t, vs)
        b = min(hi_t, ve)
        if b - a >= 0.18:
            out.append((a, b))
    return out


def _collect_candidate_silence_gaps(
    vocal_segments: list[tuple[float, float]],
    word_stream: list[tuple[float, float, str]],
    lo_t: float,
    hi_t: float,
    min_gap_sec: float = 2.2,
) -> list[tuple[float, float]]:
    """Collect genuine interior non-vocal gaps strictly inside `(lo_t, hi_t)`."""
    gaps: list[tuple[float, float]] = []
    clipped = _clip_vocal_segments(vocal_segments, lo_t, hi_t)
    for i in range(len(clipped) - 1):
        gs = clipped[i][1]
        ge = clipped[i + 1][0]
        if (ge - gs) >= min_gap_sec and gs > lo_t + 0.5 and ge < hi_t - 0.5:
            gaps.append((round(gs, 3), round(ge, 3)))

    # Also include clear pauses between Whisper words if vocal_segments is empty/coarse
    if not gaps and word_stream:
        win_w = [w for w in word_stream if w[0] >= lo_t and w[1] <= hi_t]
        for i in range(len(win_w) - 1):
            gs = win_w[i][1]
            ge = win_w[i + 1][0]
            if (ge - gs) >= min_gap_sec and gs > lo_t + 0.5 and ge < hi_t - 0.5:
                gaps.append((round(gs, 3), round(ge, 3)))

    # Deduplicate overlapping gaps keeping longest
    gaps.sort(key=lambda g: g[0])
    merged: list[tuple[float, float]] = []
    for gs, ge in gaps:
        if merged and gs <= merged[-1][1] + 0.5:
            merged[-1] = (merged[-1][0], max(merged[-1][1], ge))
        else:
            merged.append((gs, ge))
    return merged


def _snap_end_to_vocal_envelope(
    start_t: float,
    end_t: float,
    vocal_segments: list[tuple[float, float]],
) -> float:
    """Prevent a lyric line's end_time from overhanging into a genuine vocal silence."""
    if not vocal_segments or end_t <= start_t + 0.4:
        return end_t
    # Find vocal segments overlapping [start_t, end_t]
    overlapping = [
        (vs, ve) for vs, ve in vocal_segments if ve > start_t + 0.05 and vs < end_t - 0.05
    ]
    if not overlapping:
        return end_t
    # If there is a big silence gap inside [start_t, end_t], snap end_t to the end of the first active cluster
    first_cluster_end = overlapping[0][1]
    for nxt_s, nxt_e in overlapping[1:]:
        if nxt_s - first_cluster_end >= 2.8:
            break
        first_cluster_end = max(first_cluster_end, nxt_e)
    if end_t > first_cluster_end + 0.45:
        return max(start_t + 0.35, round(first_cluster_end + 0.25, 3))
    return end_t


def _snap_start_to_vocal_onset(
    start_t: float,
    end_t: float,
    vocal_segments: list[tuple[float, float]],
) -> float:
    """Gently snap a lyric start_time onto a nearby vocal onset (within ±0.30s)."""
    if not vocal_segments:
        return start_t
    for vs, ve in vocal_segments:
        if abs(vs - start_t) <= 0.30 and vs < end_t - 0.25:
            return round(vs, 3)
        if vs > start_t + 0.35:
            break
    return start_t


def _distribute_lines_on_vocal_envelope(
    lines: list[str],
    lo_t: float,
    hi_t: float,
    vocal_segments: list[tuple[float, float]],
    *,
    is_leading: bool = False,
    is_trailing: bool = False,
) -> list[tuple[float, float]]:
    """
    Distribute unanchored lyric lines strictly across active vocal spans inside
    `[lo_t, hi_t]` (NEVER stretching a 2-second line across a 20-second solo!).
    """
    n = len(lines)
    if n == 0:
        return []
    weights = [max(4.0, float(len(normalize_lyric_text(ln)) or len(ln))) for ln in lines]
    max_durs = [max(3.4, min(8.5, w * 0.22 + 1.8)) for w in weights]
    ideal_total = sum(max(1.4, min(5.2, w * 0.13 + 0.9)) for w in weights)

    active_spans = _clip_vocal_segments(vocal_segments, lo_t, hi_t)
    total_vocal = sum(e - s for s, e in active_spans)

    # Map cumulative vocal-active position -> wall-clock timestamp
    if active_spans and total_vocal >= n * 0.35:
        # If leading/trailing and active vocal time is much smaller than full window, use active vocal spans strictly!
        usable_spans = list(active_spans)
        if is_leading and not is_trailing and total_vocal > ideal_total * 1.6:
            # Anchor leading unanchored lines to the vocal activity closest to the first anchor (`hi_t`)
            target_span = ideal_total * 1.15
            acc = 0.0
            trimmed: list[tuple[float, float]] = []
            for vs, ve in reversed(usable_spans):
                d = ve - vs
                if acc + d >= target_span:
                    trimmed.append((ve - (target_span - acc), ve))
                    break
                trimmed.append((vs, ve))
                acc += d
            usable_spans = list(reversed(trimmed))
            total_vocal = sum(e - s for s, e in usable_spans)
        elif is_trailing and not is_leading and total_vocal > ideal_total * 1.6:
            target_span = ideal_total * 1.15
            acc = 0.0
            trimmed = []
            for vs, ve in usable_spans:
                d = ve - vs
                if acc + d >= target_span:
                    trimmed.append((vs, vs + (target_span - acc)))
                    break
                trimmed.append((vs, ve))
                acc += d
            usable_spans = trimmed
            total_vocal = sum(e - s for s, e in usable_spans)

        def _vocal_pos_to_time(v_pos: float) -> float:
            rem = max(0.0, min(total_vocal, v_pos))
            for vs, ve in usable_spans:
                d = ve - vs
                if rem <= d + 1e-6:
                    return vs + rem
                rem -= d
            return usable_spans[-1][1]

        total_w = sum(weights) or float(n)
        out: list[tuple[float, float]] = []
        v_cursor = 0.0
        for w, cap_dur in zip(weights, max_durs):
            v_slice = total_vocal * (w / total_w)
            st = _vocal_pos_to_time(v_cursor)
            en = _vocal_pos_to_time(v_cursor + v_slice)
            # Cap single line if its start/end spanned across an intermediate non-vocal break
            if en - st > cap_dur:
                en = min(en, st + cap_dur)
            en = _snap_end_to_vocal_envelope(st, max(st + 0.3, en), usable_spans)
            out.append((round(st, 3), round(max(st + 0.3, en), 3)))
            v_cursor += v_slice
        return out

    # Fallback when no vocal segments fall inside [lo_t, hi_t]
    eff_lo = lo_t
    eff_hi = max(lo_t + n * 0.4, hi_t)
    avail = eff_hi - eff_lo
    if is_leading and not is_trailing and avail > ideal_total * 1.4:
        eff_lo = max(lo_t, eff_hi - ideal_total)
    elif is_trailing and not is_leading and avail > ideal_total * 1.4:
        eff_hi = min(hi_t, eff_lo + ideal_total)

    span = max(0.35 * n, eff_hi - eff_lo)
    total_w = sum(weights) or float(n)
    out = []
    cur = eff_lo
    for w, cap_dur in zip(weights, max_durs):
        seg_d = max(0.3, span * (w / total_w))
        st = cur
        en = min(st + seg_d, st + cap_dur)
        out.append((round(st, 3), round(max(st + 0.25, en), 3)))
        cur += seg_d
    return out


# ---------------------------------------------------------------------------
# Word-Level Monotonic Anchored Alignment (Single Contiguous Sung Block)
# ---------------------------------------------------------------------------

def _align_sung_block(
    ref_lines: list[str],
    lo_t: float,
    hi_t: float,
    whisper_segments: list[tuple[float, float, str]],
    word_stream: list[tuple[float, float, str]],
    vocal_segments: list[tuple[float, float]],
    *,
    anchor_threshold: float = 0.36,
    is_leading_block: bool = False,
    is_trailing_block: bool = False,
) -> tuple[list[tuple[float, float]], int, float]:
    """
    Align a contiguous sequence of sung lyric lines strictly inside `[lo_t, hi_t]`
    using word-level + segment-level monotonic DP and vocal-envelope-constrained
    interpolation.

    Returns `(resolved_spans, anchored_count, total_match_score)`.
    """
    n_ref = len(ref_lines)
    if n_ref == 0:
        return [], 0, 0.0

    # Clip Whisper segments and word stream strictly to [lo_t, hi_t]
    win_segs = [
        (max(lo_t, float(s)), min(hi_t, float(e)), txt)
        for s, e, txt in whisper_segments
        if float(e) > lo_t + 0.15 and float(s) < hi_t - 0.15
    ]
    win_words = [
        (max(lo_t, float(s)), min(hi_t, float(e)), tok)
        for s, e, tok in word_stream
        if float(e) > lo_t + 0.05 and float(s) < hi_t - 0.05
    ]

    if not win_segs and not win_words:
        dist = _distribute_lines_on_vocal_envelope(
            ref_lines,
            lo_t,
            hi_t,
            vocal_segments,
            is_leading=is_leading_block,
            is_trailing=is_trailing_block,
        )
        return dist, 0, 0.0

    # --- Candidate Generation (Word-Stream Windows + Segment-Level Candidates) ---
    # Each candidate for line r: (start_t, end_t, similarity)
    ref_tokens_list = [tokenize_multilingual(ln) for ln in ref_lines]
    ref_norms_list = [normalize_lyric_text(ln) for ln in ref_lines]
    n_w = len(win_words)
    w_toks = [w[2] for w in win_words]

    # Pre-index word token first-char sets for ultra-fast pre-filtering
    candidates_per_line: list[list[tuple[float, float, float]]] = [[] for _ in range(n_ref)]

    for r in range(n_ref):
        r_toks = ref_tokens_list[r]
        r_norm = ref_norms_list[r]
        if not r_toks or not r_norm:
            continue
        k_r = len(r_toks)
        r_tok_set = set(r_toks)
        r_char_set = set(r_norm.replace(" ", ""))
        max_span_sec = max(11.0, k_r * 1.45 + 4.5)

        cands: list[tuple[float, float, float]] = []

        # 1. Word-level sliding window candidates (catches 1-to-2 splits & multi-line Whisper merges!)
        if n_w > 0:
            min_len = max(1, k_r - 2 if k_r >= 3 else 1)
            max_len = min(n_w, max(k_r + 3, int(k_r * 1.45) + 1))
            for s_i in range(n_w):
                # Quick skip if first word of window is unrelated AND none of next few tokens share chars
                probe_end = min(n_w, s_i + max_len)
                probe_toks = w_toks[s_i:probe_end]
                # Cheap overlap pre-filter
                shared_exact = any(t in r_tok_set for t in probe_toks)
                if not shared_exact:
                    probe_chars = set("".join(probe_toks))
                    if len(r_char_set) > 0 and (len(r_char_set & probe_chars) / len(r_char_set)) < 0.38:
                        continue

                w_start = win_words[s_i][0]
                best_for_start: Optional[tuple[float, float, float]] = None

                for span_len in range(min_len, max_len + 1):
                    e_i = s_i + span_len
                    if e_i > n_w:
                        break
                    w_end = win_words[e_i - 1][1]
                    if (w_end - w_start) > max_span_sec:
                        break
                    # Reject candidate windows that jump across a real >3.2s vocal silence gap
                    if span_len >= 2 and (win_words[e_i - 1][0] - win_words[e_i - 2][1]) >= 3.2:
                        break
                    if _has_large_silence_gap_inside(vocal_segments, w_start, w_end, min_gap_sec=3.2):
                        break

                    chunk_str = " ".join(w_toks[s_i:e_i])
                    sim = compute_line_similarity(chunk_str, r_norm)
                    if sim >= anchor_threshold:
                        if best_for_start is None or sim > best_for_start[2]:
                            best_for_start = (w_start, max(w_start + 0.25, w_end), sim)

                if best_for_start is not None:
                    cands.append(best_for_start)

        # 2. Segment-level & 2-segment-merge candidates (for robustness if word timestamps are noisy)
        for s_idx, (st, en, txt) in enumerate(win_segs):
            if _has_large_silence_gap_inside(vocal_segments, st, en, min_gap_sec=3.5):
                continue
            sim = compute_line_similarity(txt, r_norm)
            if sim >= anchor_threshold:
                cands.append((st, max(st + 0.25, en), sim))
            if s_idx + 1 < len(win_segs):
                ns, ne, ntxt = win_segs[s_idx + 1]
                if (ns - en) <= 2.2 and not _has_large_silence_gap_inside(vocal_segments, st, ne, min_gap_sec=3.2):
                    sim2 = compute_line_similarity(f"{txt} {ntxt}", r_norm)
                    if sim2 >= max(anchor_threshold + 0.05, 0.44) and sim2 > sim + 0.04:
                        cands.append((st, max(st + 0.25, ne), sim2))

        # Non-maximum suppression: keep up to top 8 temporally distinct candidates per line
        cands.sort(key=lambda c: c[2], reverse=True)
        kept: list[tuple[float, float, float]] = []
        for cand in cands:
            if any(abs(cand[0] - k[0]) < 1.2 and abs(cand[1] - k[1]) < 1.5 for k in kept):
                continue
            kept.append(cand)
            if len(kept) >= 8:
                break
        kept.sort(key=lambda c: c[0])
        candidates_per_line[r] = kept

    # --- Global Monotonic Chain DP Across Lines `0..n_ref-1` ---
    # State for each line r: either skip (unanchored) or pick candidate c in candidates_per_line[r].
    # Enforce strict chronological order: prev_cand.start_t < curr_cand.start_t and prev_cand.end_t <= curr_cand.start_t + 0.35
    total_span = max(1.0, hi_t - lo_t)
    dp_val: list[list[float]] = []
    dp_prev: list[list[tuple[int, int]]] = []  # (prev_r, prev_c_idx)

    for r in range(n_ref):
        cands = candidates_per_line[r]
        n_c = len(cands)
        vals = [0.0] * n_c
        prevs: list[tuple[int, int]] = [(-1, -1)] * n_c
        expected_ratio = r / max(1, n_ref - 1) if n_ref > 1 else 0.5

        for ci, (st, en, sim) in enumerate(cands):
            pos_ratio = (st - lo_t) / total_span
            # Gentle positional tie-breaker so repeated choruses lock to their own verse/chorus slot
            base_score = (sim * 2.2) - (0.14 * abs(pos_ratio - expected_ratio))
            best_score = base_score
            best_p = (-1, -1)

            for pr in range(r - 1, -1, -1):
                p_cands = candidates_per_line[pr]
                if not p_cands:
                    continue
                for pci, (pst, pen, _psim) in enumerate(p_cands):
                    if st < pst + 0.12:
                        continue
                    if st < pen - 0.40:
                        continue
                    # Mild reward for tight sequential continuity when pr == r - 1
                    gap = max(0.0, st - pen)
                    cont_bonus = 0.08 if (pr == r - 1 and gap <= 4.0) else 0.0
                    # Small penalty if we packed too many lines into too tiny a gap
                    skipped_lines = r - pr - 1
                    density_pen = 0.25 if (skipped_lines > 0 and gap < skipped_lines * 0.45) else 0.0
                    score = dp_val[pr][pci] + base_score + cont_bonus - density_pen
                    if score > best_score:
                        best_score = score
                        best_p = (pr, pci)

            vals[ci] = best_score
            prevs[ci] = best_p

        dp_val.append(vals)
        dp_prev.append(prevs)

    # Backtrack optimal global monotonic chain
    anchors: list[Optional[tuple[float, float]]] = [None] * n_ref
    anchor_scores: list[float] = [0.0] * n_ref
    best_end_score = 0.0
    best_end_node: tuple[int, int] = (-1, -1)
    for r in range(n_ref):
        for ci, sc in enumerate(dp_val[r]):
            if sc > best_end_score:
                best_end_score = sc
                best_end_node = (r, ci)

    cur_r, cur_c = best_end_node
    while cur_r >= 0 and cur_c >= 0:
        st, en, sim = candidates_per_line[cur_r][cur_c]
        anchors[cur_r] = (st, en)
        anchor_scores[cur_r] = sim
        cur_r, cur_c = dp_prev[cur_r][cur_c]

    # --- Pass 2: Local Word-Window Refinement for Remaining Unanchored Lines ---
    if n_w > 0:
        for idx in range(n_ref):
            if anchors[idx] is not None:
                continue
            sub_lo = lo_t
            for pi in range(idx - 1, -1, -1):
                if anchors[pi] is not None:
                    sub_lo = anchors[pi][1]  # type: ignore[index]
                    break
            sub_hi = hi_t
            for ni in range(idx + 1, n_ref):
                if anchors[ni] is not None:
                    sub_hi = anchors[ni][0]  # type: ignore[index]
                    break
            if sub_hi <= sub_lo + 0.25:
                continue
            local_w = [w for w in win_words if w[0] >= sub_lo - 0.15 and w[1] <= sub_hi + 0.15]
            if not local_w:
                continue
            r_norm = ref_norms_list[idx]
            k_r = max(1, len(ref_tokens_list[idx]))
            min_len = max(1, k_r - 2)
            max_len = min(len(local_w), max(3, k_r + 3))
            best_sim = 0.0
            best_span: Optional[tuple[float, float]] = None
            for s_i in range(len(local_w)):
                for span_len in range(min_len, max_len + 1):
                    e_i = s_i + span_len
                    if e_i > len(local_w):
                        break
                    ws, we = max(sub_lo, local_w[s_i][0]), min(sub_hi, local_w[e_i - 1][1])
                    if we <= ws + 0.12 or (we - ws) > max(10.0, k_r * 1.4 + 4.0):
                        continue
                    if _has_large_silence_gap_inside(vocal_segments, ws, we, min_gap_sec=3.0):
                        continue
                    chunk = " ".join(x[2] for x in local_w[s_i:e_i])
                    sim = compute_line_similarity(chunk, r_norm)
                    if sim > best_sim:
                        best_sim = sim
                        best_span = (ws, max(ws + 0.25, we))
            if best_span is not None and best_sim >= 0.30:
                anchors[idx] = best_span
                anchor_scores[idx] = best_sim

    anchored_count = sum(1 for a in anchors if a is not None)
    total_match_score = sum(anchor_scores)

    # --- Pass 3: Vocal-Envelope-Constrained Interpolation for Unanchored Runs ---
    resolved: list[tuple[float, float]] = [(lo_t, lo_t + 0.3)] * n_ref
    i = 0
    while i < n_ref:
        if anchors[i] is not None:
            st, en = anchors[i]  # type: ignore[misc]
            en = _snap_end_to_vocal_envelope(st, en, vocal_segments)
            st = _snap_start_to_vocal_onset(st, en, vocal_segments)
            resolved[i] = (st, max(st + 0.25, en))
            i += 1
            continue

        j = i
        while j < n_ref and anchors[j] is None:
            j += 1

        run_lo = resolved[i - 1][1] if i > 0 else lo_t
        run_hi = anchors[j][0] if (j < n_ref and anchors[j] is not None) else hi_t  # type: ignore[index]
        if run_hi <= run_lo + 0.25 * (j - i):
            run_hi = min(hi_t, run_lo + 0.35 * (j - i))

        dist = _distribute_lines_on_vocal_envelope(
            ref_lines[i:j],
            run_lo,
            run_hi,
            vocal_segments,
            is_leading=(i == 0 and j < n_ref),
            is_trailing=(j == n_ref and i > 0),
        )
        for offset, span in enumerate(dist):
            resolved[i + offset] = span
        i = j

    # Final clamping & non-overlapping monotonicity strictly within [lo_t, hi_t]
    final: list[tuple[float, float]] = []
    prev_st = -1.0
    for idx, (st, en) in enumerate(resolved):
        safe_st = max(lo_t, min(hi_t - 0.15, float(st)))
        if prev_st >= 0.0 and safe_st <= prev_st + 0.04:
            safe_st = min(hi_t - 0.1, prev_st + 0.05)
        safe_en = max(safe_st + 0.2, min(hi_t, float(en)))
        if idx + 1 < n_ref:
            nxt_st = float(resolved[idx + 1][0])
            if nxt_st > safe_st + 0.2 and safe_en > nxt_st:
                safe_en = nxt_st
        final.append((round(safe_st, 3), round(max(safe_st + 0.2, safe_en), 3)))
        prev_st = safe_st

    return final, anchored_count, total_match_score


# ---------------------------------------------------------------------------
# Break-Constrained Partition Solver (Interior `[Instrumen]` / `[Solo]` Tags)
# ---------------------------------------------------------------------------

def _align_unpinned_block_with_breaks(
    entries: list[StructuredLyricEntry],
    lo_t: float,
    hi_t: float,
    whisper_segments: list[tuple[float, float, str]],
    word_stream: list[tuple[float, float, str]],
    vocal_segments: list[tuple[float, float]],
    *,
    is_track_start: bool,
    is_track_end: bool,
) -> tuple[list[AlignedLyricSegment], int]:
    """
    Align a sequence of unpinned `lyric` and `instrumental` entries strictly inside
    `[lo_t, hi_t]`, solving optimal vocal-silence gap splits for every interior
    `[Instrumen]` / `[Interlude]` / `[Solo]` marker!
    """
    if not entries:
        return [], 0

    # Peel off leading instrumental markers (e.g. `[Intro]`) and trailing markers (e.g. `[Outro]`)
    leading_inst: list[StructuredLyricEntry] = []
    idx = 0
    while idx < len(entries) and entries[idx].kind == "instrumental":
        leading_inst.append(entries[idx])
        idx += 1

    trailing_inst: list[StructuredLyricEntry] = []
    end_idx = len(entries)
    while end_idx > idx and entries[end_idx - 1].kind == "instrumental":
        trailing_inst.append(entries[end_idx - 1])
        end_idx -= 1
    trailing_inst.reverse()

    core = entries[idx:end_idx]

    # If the entire block consists ONLY of instrumental markers
    if not core:
        all_inst = leading_inst + trailing_inst
        step = max(0.5, (hi_t - lo_t) / max(1, len(all_inst)))
        segs = [
            AlignedLyricSegment(
                start_time=round(lo_t + i * step, 3),
                end_time=round(lo_t + (i + 1) * step, 3),
                text=ent.text,
                is_instrumental=True,
                section_label=ent.marker_label or "Instrumental",
            )
            for i, ent in enumerate(all_inst)
        ]
        return segs, 0

    # Split `core` into alternating sung sub-blocks separated by interior instrumental breaks
    sung_blocks: list[list[StructuredLyricEntry]] = []
    interior_breaks: list[list[StructuredLyricEntry]] = []
    cur_sung: list[StructuredLyricEntry] = []
    cur_break: list[StructuredLyricEntry] = []

    for ent in core:
        if ent.kind == "lyric":
            if cur_break:
                interior_breaks.append(cur_break)
                cur_break = []
            cur_sung.append(ent)
        else:
            if cur_sung:
                sung_blocks.append(cur_sung)
                cur_sung = []
            cur_break.append(ent)
    if cur_sung:
        sung_blocks.append(cur_sung)

    # Narrow inner vocal bounds when leading `[Intro]` or trailing `[Outro]` exists
    inner_lo = lo_t
    inner_hi = hi_t
    clipped_v = _clip_vocal_segments(vocal_segments, lo_t, hi_t)
    if leading_inst and clipped_v:
        first_v = clipped_v[0][0]
        if first_v > lo_t + 1.0:
            inner_lo = first_v
    if trailing_inst and clipped_v:
        last_v = clipped_v[-1][1]
        if last_v < hi_t - 1.0 and last_v > inner_lo + 1.0:
            inner_hi = last_v

    aligned_core: list[AlignedLyricSegment] = []
    total_anchored = 0

    if not interior_breaks:
        # Single contiguous sung block
        block_lines = [e.text for e in sung_blocks[0]]
        spans, anc, _ = _align_sung_block(
            block_lines,
            inner_lo,
            inner_hi,
            whisper_segments,
            word_stream,
            vocal_segments,
            is_leading_block=is_track_start and not leading_inst,
            is_trailing_block=is_track_end and not trailing_inst,
        )
        total_anchored += anc
        for ent, (st, en) in zip(sung_blocks[0], spans):
            aligned_core.append(AlignedLyricSegment(start_time=st, end_time=en, text=ent.text))
    else:
        # Solve optimal split points for K interior instrumental breaks across candidate silence gaps!
        k_breaks = len(interior_breaks)
        cand_gaps = _collect_candidate_silence_gaps(
            vocal_segments,
            word_stream,
            inner_lo,
            inner_hi,
            min_gap_sec=2.0,
        )

        # Keep up to 14 longest gaps sorted chronologically so DP stays instantaneous
        if len(cand_gaps) > 14:
            top14 = sorted(cand_gaps, key=lambda g: g[1] - g[0], reverse=True)[:14]
            cand_gaps = sorted(top14, key=lambda g: g[0])

        # Memoized block alignment evaluator
        block_cache: dict[tuple[int, float, float], tuple[list[tuple[float, float]], int, float]] = {}

        def _eval_block(b_idx: int, b_lo: float, b_hi: float) -> tuple[list[tuple[float, float]], int, float]:
            key = (b_idx, round(b_lo, 2), round(b_hi, 2))
            if key not in block_cache:
                lines_b = [e.text for e in sung_blocks[b_idx]]
                block_cache[key] = _align_sung_block(
                    lines_b,
                    b_lo,
                    b_hi,
                    whisper_segments,
                    word_stream,
                    vocal_segments,
                    is_leading_block=(b_idx == 0 and is_track_start and not leading_inst),
                    is_trailing_block=(b_idx == len(sung_blocks) - 1 and is_track_end and not trailing_inst),
                )
            return block_cache[key]

        chosen_gaps: list[tuple[float, float]] = []

        if len(cand_gaps) >= k_breaks:
            # DP over choosing k_breaks distinct ordered gaps g_0 < g_1 < ... < g_{k-1}
            # State: solve(break_i, min_gap_idx, prev_time_start)
            memo_dp: dict[tuple[int, int, float], tuple[float, list[int]]] = {}

            def _solve(bi: int, g_start_idx: int, cur_lo: float) -> tuple[float, list[int]]:
                state = (bi, g_start_idx, round(cur_lo, 2))
                if state in memo_dp:
                    return memo_dp[state]

                if bi == k_breaks:
                    _, _, score = _eval_block(bi, cur_lo, inner_hi)
                    memo_dp[state] = (score, [])
                    return memo_dp[state]

                best_tot = -1e9
                best_list: list[int] = []
                max_gi = len(cand_gaps) - (k_breaks - bi)
                for gi in range(g_start_idx, max_gi + 1):
                    gs, ge = cand_gaps[gi]
                    if gs <= cur_lo + 0.5:
                        continue
                    _, _, b_score = _eval_block(bi, cur_lo, gs)
                    # Strong reward for genuine long instrumental breaks (>= 3.5s)
                    gap_dur = ge - gs
                    gap_bonus = min(1.8, (gap_dur - 1.5) * 0.16)
                    rem_score, rem_list = _solve(bi + 1, gi + 1, ge)
                    tot = b_score + gap_bonus + rem_score
                    if tot > best_tot:
                        best_tot = tot
                        best_list = [gi] + rem_list

                memo_dp[state] = (best_tot, best_list)
                return memo_dp[state]

            _, best_indices = _solve(0, 0, inner_lo)
            chosen_gaps = [cand_gaps[gi] for gi in best_indices]

        # If fewer genuine silence gaps existed than requested breaks, create proportional fallback gaps
        if len(chosen_gaps) < k_breaks:
            # Align all sung lines together first, then open clean gaps at requested break positions
            all_sung_lines = [e.text for blk in sung_blocks for e in blk]
            all_spans, _, _ = _align_sung_block(
                all_sung_lines,
                inner_lo,
                inner_hi,
                whisper_segments,
                word_stream,
                vocal_segments,
            )
            chosen_gaps = []
            cursor_idx = 0
            for bi in range(k_breaks):
                cursor_idx += len(sung_blocks[bi])
                left_end = all_spans[cursor_idx - 1][1] if cursor_idx > 0 else inner_lo
                right_start = all_spans[cursor_idx][0] if cursor_idx < len(all_spans) else inner_hi
                if right_start - left_end >= 1.5:
                    chosen_gaps.append((round(left_end, 3), round(right_start, 3)))
                else:
                    mid = round(0.5 * (left_end + right_start), 3)
                    chosen_gaps.append((max(inner_lo, mid - 1.0), min(inner_hi, mid + 1.0)))

        # Emit alternating aligned sung blocks and constrained instrumental breaks
        cur_lo = inner_lo
        for bi, blk in enumerate(sung_blocks):
            cur_hi = chosen_gaps[bi][0] if bi < len(chosen_gaps) else inner_hi
            spans, anc, _ = _eval_block(bi, cur_lo, max(cur_lo + 0.4, cur_hi))
            total_anchored += anc
            for ent, (st, en) in zip(blk, spans):
                aligned_core.append(AlignedLyricSegment(start_time=st, end_time=en, text=ent.text))

            if bi < len(interior_breaks):
                gs, ge = chosen_gaps[bi]
                # Ensure instrumental break starts right after last sung line of block bi
                if aligned_core:
                    gs = max(gs, aligned_core[-1].end_time)
                if ge <= gs + 0.4:
                    ge = gs + 1.5
                brk_entries = interior_breaks[bi]
                step = (ge - gs) / max(1, len(brk_entries))
                for k_i, b_ent in enumerate(brk_entries):
                    aligned_core.append(
                        AlignedLyricSegment(
                            start_time=round(gs + k_i * step, 3),
                            end_time=round(gs + (k_i + 1) * step, 3),
                            text=b_ent.text,
                            is_instrumental=True,
                            section_label=b_ent.marker_label or "Instrumental",
                        )
                    )
                cur_lo = ge

    # Attach leading `[Intro]` and trailing `[Outro]` around aligned_core
    result: list[AlignedLyricSegment] = []
    if leading_inst:
        intro_end = aligned_core[0].start_time if aligned_core else hi_t
        intro_start = lo_t
        if intro_end <= intro_start + 0.3:
            intro_end = min(hi_t, intro_start + 1.0)
        step = (intro_end - intro_start) / len(leading_inst)
        for i, ent in enumerate(leading_inst):
            result.append(
                AlignedLyricSegment(
                    start_time=round(intro_start + i * step, 3),
                    end_time=round(intro_start + (i + 1) * step, 3),
                    text=ent.text,
                    is_instrumental=True,
                    section_label=ent.marker_label or "Intro",
                )
            )

    result.extend(aligned_core)

    if trailing_inst:
        outro_start = aligned_core[-1].end_time if aligned_core else lo_t
        outro_end = max(outro_start + 0.5, hi_t)
        step = (outro_end - outro_start) / len(trailing_inst)
        for i, ent in enumerate(trailing_inst):
            result.append(
                AlignedLyricSegment(
                    start_time=round(outro_start + i * step, 3),
                    end_time=round(outro_start + (i + 1) * step, 3),
                    text=ent.text,
                    is_instrumental=True,
                    section_label=ent.marker_label or "Outro",
                )
            )

    return result, total_anchored


# ---------------------------------------------------------------------------
# Automatic Unmarked Instrumental Break Insertion (>= 4.0s non-vocal gaps)
# ---------------------------------------------------------------------------

def insert_auto_instrumental_breaks(
    segments: list[AlignedLyricSegment],
    vocal_segments: list[tuple[float, float]],
    duration_sec: float,
    *,
    min_intro_outro_sec: float = 3.5,
    min_interlude_sec: float = 4.0,
) -> list[AlignedLyricSegment]:
    """
    Automatically insert timed `♪ Intro`, `♪ Instrumental`, and `♪ Outro` cues
    for genuine non-vocal stretches confirmed by the vocal activity envelope,
    without duplicating any explicit user-authored instrumental marker.
    """
    if not segments:
        return []

    eff_dur = max(float(duration_sec or 0.0), segments[-1].end_time)
    out: list[AlignedLyricSegment] = []

    # 1. Intro check before first segment
    first = segments[0]
    if not first.is_instrumental and first.start_time >= min_intro_outro_sec:
        cov = _vocal_coverage_in_window(vocal_segments, 0.25, max(0.3, first.start_time - 0.3))
        if not vocal_segments or cov < 0.24:
            out.append(
                AlignedLyricSegment(
                    start_time=0.0,
                    end_time=round(first.start_time, 3),
                    text="♪ Intro",
                    is_instrumental=True,
                    section_label="Intro",
                )
            )

    # 2. Interlude checks between consecutive sung segments
    for idx, seg in enumerate(segments):
        if idx > 0:
            prev = segments[idx - 1]
            gap = seg.start_time - prev.end_time
            if not prev.is_instrumental and not seg.is_instrumental and gap >= min_interlude_sec:
                cov = _vocal_coverage_in_window(
                    vocal_segments,
                    prev.end_time + 0.35,
                    max(prev.end_time + 0.4, seg.start_time - 0.35),
                )
                if not vocal_segments or cov < 0.24:
                    out.append(
                        AlignedLyricSegment(
                            start_time=round(prev.end_time, 3),
                            end_time=round(seg.start_time, 3),
                            text="♪ Instrumental",
                            is_instrumental=True,
                            section_label="Instrumental",
                        )
                    )
        out.append(seg)

    # 3. Outro check after final segment
    last = segments[-1]
    tail_gap = eff_dur - last.end_time
    if not last.is_instrumental and tail_gap >= min_intro_outro_sec:
        cov = _vocal_coverage_in_window(
            vocal_segments,
            last.end_time + 0.35,
            max(last.end_time + 0.4, eff_dur - 0.25),
        )
        if not vocal_segments or cov < 0.24:
            out.append(
                AlignedLyricSegment(
                    start_time=round(last.end_time, 3),
                    end_time=round(eff_dur, 3),
                    text="♪ Outro",
                    is_instrumental=True,
                    section_label="Outro",
                )
            )
        elif vocal_segments:
            # If ad-libs continue briefly after the final written lyric, still emit `♪ Outro`
            # for the genuine instrumental fadeout after the final vocal ends (>= 4.0s).
            last_v_end = vocal_segments[-1][1]
            if last_v_end >= last.end_time and (eff_dur - last_v_end) >= 4.0:
                out.append(
                    AlignedLyricSegment(
                        start_time=round(last_v_end, 3),
                        end_time=round(eff_dur, 3),
                        text="♪ Outro",
                        is_instrumental=True,
                        section_label="Outro",
                    )
                )

    return out


# ---------------------------------------------------------------------------
# Public Entry Points
# ---------------------------------------------------------------------------

def align_structured_lyrics_to_audio(
    whisper_segments: list[tuple[float, float, str]],
    reference_lyrics: Optional[str],
    *,
    whisper_words: Optional[list[tuple[float, float, str]]] = None,
    vocal_segments: Optional[list[tuple[float, float]]] = None,
    duration_sec: float = 0.0,
    honor_pins: bool = True,
    auto_insert_breaks: bool = True,
) -> tuple[list[AlignedLyricSegment], int]:
    """
    Full cover-resilient, marker-constrained, pin-partitioned AI lyrics alignment:
    - Honors `[mm:ss]` hard time pins (`±0.00s`).
    - Honors explicit `[Intro]`, `[Instrumen]`, `[Interlude]`, `[Solo]`, `[Outro]`
      breaks using the vocal activity envelope to anchor vocal re-entry cleanly.
    - Preserves non-sung `[Verse]`, `[Chorus]`, `[Reff]`, `[Bridge]` section headers
      without letting them pollute Whisper word matching.
    - Preserves 100% of user lyric wording, spelling, punctuation, and line breaks.
    - Auto-inserts `♪ Intro` / `♪ Instrumental` / `♪ Outro` for unmarked `>= 4.0s`
      verified non-vocal gaps.
    """
    v_segs = list(vocal_segments or [])
    raw_entries = parse_structured_lyrics(reference_lyrics, honor_pins=honor_pins)

    # Record pending non-sung section labels (`[Verse 1]`, `[Chorus]`, `[Reff]`) attached to next alignable entry
    alignable: list[StructuredLyricEntry] = []
    section_before: dict[int, str] = {}
    pending_section: Optional[str] = None
    for ent in raw_entries:
        if ent.kind == "section":
            pending_section = ent.marker_label
            continue
        if pending_section:
            section_before[len(alignable)] = pending_section
            pending_section = None
        alignable.append(ent)

    if not alignable:
        return postprocess_whisper_segments_with_vad(
            whisper_segments,
            vocal_segments=v_segs,
            duration_sec=duration_sec,
            auto_insert_breaks=auto_insert_breaks,
        ), 0

    eff_dur = max(
        float(duration_sec or 0.0),
        max((e for _, e, _ in whisper_segments), default=0.0),
        max((e for _, e in v_segs), default=0.0),
        max((e.pinned_time or 0.0 for e in alignable), default=0.0) + 4.0,
        float(len(alignable)) * 1.5,
    )
    word_stream = _build_word_stream(whisper_segments, whisper_words)

    # Identify all hard-pinned indices (must be monotonically ordered)
    pin_indices: list[int] = [i for i, e in enumerate(alignable) if e.pinned_time is not None]
    # Guard against accidental out-of-order user pins by clamping forward lightly
    if len(pin_indices) >= 2:
        last_pt = -1.0
        for pi in pin_indices:
            pt = float(alignable[pi].pinned_time or 0.0)
            if pt < last_pt:
                alignable[pi].pinned_time = round(last_pt + 0.5, 3)
            last_pt = float(alignable[pi].pinned_time or 0.0)

    resolved_map: dict[int, AlignedLyricSegment] = {}
    total_anchored = 0

    def _estimate_pinned_end(idx_p: int, next_bound: float) -> float:
        ent = alignable[idx_p]
        pt = float(ent.pinned_time or 0.0)
        if ent.kind == "instrumental":
            # Span until first vocal re-entry after pt + 1.8s (clamped to next_bound)
            for vs, _ve in v_segs:
                if vs >= pt + 1.8 and vs <= next_bound:
                    return round(vs, 3)
            # Or first Whisper word after pt + 1.8s
            for ws, _we, _tok in word_stream:
                if ws >= pt + 1.8 and ws <= next_bound:
                    return round(ws, 3)
            return round(min(next_bound, pt + 6.0), 3)

        # Pinned sung lyric: match words starting near pt or use vocal segment end
        k_toks = max(1, len(tokenize_multilingual(ent.text)))
        fallback_dur = max(1.8, min(5.5, k_toks * 0.42 + 0.9))
        near_words = [w for w in word_stream if w[0] >= pt - 0.35 and w[0] <= min(next_bound, pt + fallback_dur + 3.0)]
        best_end: Optional[float] = None
        if near_words:
            best_sim = 0.0
            for end_i in range(1, min(len(near_words), k_toks + 4) + 1):
                chunk = " ".join(x[2] for x in near_words[:end_i])
                cand_en = min(next_bound, near_words[end_i - 1][1])
                if cand_en <= pt + 0.2:
                    continue
                if _has_large_silence_gap_inside(v_segs, pt, cand_en, min_gap_sec=3.0):
                    break
                sim = compute_line_similarity(chunk, ent.text)
                if sim > best_sim:
                    best_sim = sim
                    best_end = cand_en
            if best_sim < 0.32:
                best_end = None

        if best_end is None:
            cand = min(next_bound, pt + fallback_dur)
            cand = _snap_end_to_vocal_envelope(pt, cand, v_segs)
            best_end = cand

        return round(max(pt + 0.25, min(next_bound, best_end)), 3)

    # First lock all pinned entries & compute their end bounds
    for p_pos, p_idx in enumerate(pin_indices):
        pt = round(max(0.0, min(eff_dur - 0.2, float(alignable[p_idx].pinned_time or 0.0))), 3)
        next_pin_t = (
            float(alignable[pin_indices[p_pos + 1]].pinned_time or eff_dur)
            if p_pos + 1 < len(pin_indices)
            else eff_dur
        )
        # Leave room if there are unpinned lines between this pin and the next pin
        unpinned_between = (
            (pin_indices[p_pos + 1] - p_idx - 1)
            if p_pos + 1 < len(pin_indices)
            else (len(alignable) - p_idx - 1)
        )
        max_end = max(pt + 0.3, next_pin_t - unpinned_between * 0.35)
        pe = _estimate_pinned_end(p_idx, max_end)
        ent = alignable[p_idx]
        resolved_map[p_idx] = AlignedLyricSegment(
            start_time=pt,
            end_time=pe,
            text=ent.text,
            is_instrumental=(ent.kind == "instrumental"),
            section_label=(ent.marker_label if ent.kind == "instrumental" else section_before.get(p_idx)),
        )
        if ent.kind == "lyric":
            total_anchored += 1

    # Now align every unpinned partition strictly between consecutive pinned anchors
    boundaries: list[tuple[int, int, float, float]] = []
    prev_idx = -1
    prev_time = 0.0
    for p_idx in pin_indices:
        if p_idx > prev_idx + 1:
            boundaries.append((prev_idx + 1, p_idx, prev_time, resolved_map[p_idx].start_time))
        prev_idx = p_idx
        prev_time = resolved_map[p_idx].end_time
    if prev_idx + 1 < len(alignable):
        boundaries.append((prev_idx + 1, len(alignable), prev_time, eff_dur))

    for start_i, end_i, lo_t, hi_t in boundaries:
        sub_entries = alignable[start_i:end_i]
        sub_segs, sub_anc = _align_unpinned_block_with_breaks(
            sub_entries,
            lo_t,
            max(lo_t + 0.4, hi_t),
            whisper_segments,
            word_stream,
            v_segs,
            is_track_start=(start_i == 0),
            is_track_end=(end_i == len(alignable)),
        )
        total_anchored += sub_anc
        for offset, seg in enumerate(sub_segs):
            orig_i = start_i + offset
            if not seg.is_instrumental and orig_i in section_before:
                seg.section_label = section_before[orig_i]
            resolved_map[orig_i] = seg

    # Assemble chronological list & verify strict monotonicity (never shifting hard pins!)
    ordered: list[AlignedLyricSegment] = [resolved_map[i] for i in range(len(alignable))]
    pin_set = set(pin_indices)
    for idx in range(len(ordered)):
        seg = ordered[idx]
        if idx > 0 and idx not in pin_set:
            prev = ordered[idx - 1]
            if seg.start_time < prev.start_time + 0.05:
                seg.start_time = round(prev.start_time + 0.05, 3)
            if prev.end_time > seg.start_time:
                prev.end_time = round(max(prev.start_time + 0.2, seg.start_time), 3)
        elif idx > 0 and idx in pin_set:
            # Pinned item stays exact; clamp previous segment's end cleanly to pinned start
            prev = ordered[idx - 1]
            if prev.end_time > seg.start_time:
                prev.end_time = round(max(prev.start_time + 0.15, seg.start_time), 3)
        if seg.end_time <= seg.start_time + 0.15:
            seg.end_time = round(seg.start_time + 0.25, 3)

    if auto_insert_breaks:
        ordered = insert_auto_instrumental_breaks(ordered, v_segs, eff_dur)

    return ordered, total_anchored


def postprocess_whisper_segments_with_vad(
    whisper_segments: list[tuple[float, float, str]],
    *,
    vocal_segments: Optional[list[tuple[float, float]]] = None,
    duration_sec: float = 0.0,
    auto_insert_breaks: bool = True,
) -> list[AlignedLyricSegment]:
    """
    Tighten raw Whisper segments (no user reference text) against the isolated vocal
    activity envelope and auto-insert verified `♪ Intro` / `♪ Instrumental` / `♪ Outro` cues.
    """
    v_segs = list(vocal_segments or [])
    out: list[AlignedLyricSegment] = []
    for idx, (st, en, txt) in enumerate(whisper_segments):
        safe_st = max(0.0, float(st))
        safe_en = max(safe_st + 0.25, float(en))
        safe_en = _snap_end_to_vocal_envelope(safe_st, safe_en, v_segs)
        safe_st = _snap_start_to_vocal_onset(safe_st, safe_en, v_segs)
        if idx + 1 < len(whisper_segments):
            nxt_st = float(whisper_segments[idx + 1][0])
            if nxt_st > safe_st + 0.2 and safe_en > nxt_st:
                safe_en = nxt_st
        out.append(
            AlignedLyricSegment(
                start_time=round(safe_st, 3),
                end_time=round(max(safe_st + 0.2, safe_en), 3),
                text=txt.strip(),
            )
        )

    if auto_insert_breaks and out:
        out = insert_auto_instrumental_breaks(out, v_segs, duration_sec)
    return out


def align_reference_lines_to_whisper(
    whisper_segments: list[tuple[float, float, str]],
    reference_lyrics: Optional[str],
    *,
    whisper_words: Optional[list[tuple[float, float, str]]] = None,
    vocal_segments: Optional[list[tuple[float, float]]] = None,
    duration_sec: float = 0.0,
    anchor_threshold: float = 0.36,
) -> tuple[list[tuple[float, float, str]], int]:
    """
    Backward-compatible strict tuple wrapper around `align_structured_lyrics_to_audio`
    (preserves legacy `(start, end, text)` signature for existing callers & v1.0.4 tests).
    """
    aligned, anchored = align_structured_lyrics_to_audio(
        whisper_segments,
        reference_lyrics,
        whisper_words=whisper_words,
        vocal_segments=vocal_segments,
        duration_sec=duration_sec,
        honor_pins=False,
        auto_insert_breaks=False,
    )
    return [(seg.start_time, seg.end_time, seg.text) for seg in aligned if not seg.is_instrumental], anchored
