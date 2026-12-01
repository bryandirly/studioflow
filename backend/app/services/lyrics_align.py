"""
StudioFlow Phase 3 — Partial-Lyrics-Safe Reference Lyrics Reconciliation.

Pure-Python fuzzy matcher that pairs full `faster-whisper` audio transcriptions
against optional user-pasted reference lyrics (full OR partial):
- Strips structural tags like `[Verse 1]`, `[Chorus]`, `(2x)`, `Bridge:`.
- Builds a compact, hallucination-safe `initial_prompt` snippet to bias Whisper's
  vocabulary and language detection.
- Reconciles Whisper segments against reference lines with high-confidence fuzzy
  matching (character SequenceMatcher + token fuzzy overlap), handling 2-to-1 merges,
  1-to-2 splits, and repeated choruses while strictly preserving Whisper's exact
  audio timestamps AND keeping unreferenced/unmatched Whisper segments 100% intact.
"""

from __future__ import annotations

from difflib import SequenceMatcher
import re
from typing import Optional
import unicodedata

# Matches section markers like "[Verse 1]", "(Chorus)", "(2x)", "Bridge:", "Pre-Chorus 2:"
_SECTION_BRACKET_RE = re.compile(
    r"^\s*[\[\(\{]\s*(?:"
    r"verse|chorus|pre[- ]?chorus|post[- ]?chorus|bridge|intro|outro|hook|"
    r"refrain|interlude|instrumental|solo|coda|tag|ending|vamp|ad[- ]?libs?|"
    r"rap|spoken|part|section|repeat|x\s*\d+|\d+\s*x"
    r")[^\]\)\}]*[\]\)\}]\s*$",
    re.IGNORECASE,
)
_SECTION_HEADER_RE = re.compile(
    r"^\s*(?:verse|chorus|pre[- ]?chorus|post[- ]?chorus|bridge|intro|outro|hook|"
    r"refrain|interlude|instrumental|solo|coda|tag|ending|vamp)\s*(?:\d+)?\s*:?\s*$",
    re.IGNORECASE,
)
_REPEAT_ONLY_RE = re.compile(r"^\s*[\(\[]?\s*(?:x\s*\d+|\d+\s*x)\s*[\)\]]?\s*$", re.IGNORECASE)
_INLINE_REPEAT_RE = re.compile(r"\s*[\(\[]\s*(?:x\s*\d+|\d+\s*x)\s*[\)\]]\s*$", re.IGNORECASE)
_INLINE_LRC_TAG_RE = re.compile(r"\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]")
_PUNCT_STRIP_RE = re.compile(r"[^\w\s]+", re.UNICODE)
_WHITESPACE_RE = re.compile(r"\s+")


def normalize_lyric_text(text: str) -> str:
    """Normalize lyric line for language-agnostic fuzzy comparison."""
    s = unicodedata.normalize("NFKC", text or "").lower()
    s = _PUNCT_STRIP_RE.sub(" ", s)
    return _WHITESPACE_RE.sub(" ", s).strip()


def parse_reference_lines(raw_text: Optional[str]) -> list[str]:
    """Clean user-pasted lyrics into lyric lines, stripping blank lines & section tags."""
    if not raw_text or not raw_text.strip():
        return []

    cleaned: list[str] = []
    for raw_line in raw_text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = _INLINE_LRC_TAG_RE.sub("", raw_line).strip()
        if not line:
            continue
        if _SECTION_BRACKET_RE.match(line) or _SECTION_HEADER_RE.match(line) or _REPEAT_ONLY_RE.match(line):
            continue
        # Remove trailing "(2x)" marker while keeping the actual lyric words
        line = _INLINE_REPEAT_RE.sub("", line).strip()
        if not line or not normalize_lyric_text(line):
            continue
        cleaned.append(line)
    return cleaned


def build_whisper_initial_prompt(ref_lines: list[str], max_chars: int = 180) -> Optional[str]:
    """
    Build a concise, deduplicated vocabulary hint (<= max_chars) for Whisper's
    `initial_prompt` to bias spelling & language detection without causing loops.
    """
    if not ref_lines:
        return None

    seen_norms: set[str] = set()
    parts: list[str] = []
    total_len = 0

    for line in ref_lines:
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
    and fuzzy token-level overlap, with a length-ratio guard so a 1-word fragment
    never falsely overwrites a long line.
    """
    nw = normalize_lyric_text(whisper_text)
    nr = normalize_lyric_text(ref_text)
    if not nw or not nr:
        return 0.0
    if nw == nr:
        return 1.0

    char_ratio = SequenceMatcher(None, nw, nr).ratio()

    w_tokens = nw.split()
    r_tokens = nr.split()
    if not w_tokens or not r_tokens:
        return char_ratio

    # Fuzzy token recall/precision (each token finds best matching token in opposite line)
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

    # Length-ratio guard: penalize extreme mismatches (e.g. 1 word vs 9 words)
    len_ratio = min(len(nw), len(nr)) / max(len(nw), len(nr))
    len_factor = 1.0 if len_ratio >= 0.45 else (0.55 + len_ratio)

    combined = max(char_ratio, 0.52 * char_ratio + 0.48 * token_f1)
    return min(1.0, combined * len_factor)


def _best_ref_match(
    text: str,
    ref_lines: list[str],
    last_ref_idx: Optional[int],
) -> tuple[int, float, float]:
    """
    Find best matching reference line index.
    Returns `(best_idx, raw_similarity, boosted_score)` where a gentle sequential
    progression bonus breaks ties cleanly for verses while still allowing repeated
    choruses pasted once to match anywhere in the song.
    """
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
    """
    Partial-lyrics-safe reconciliation between Whisper's timed segments and optional
    user-pasted reference lyrics.

    - High-confidence matches (`raw_similarity >= match_threshold`) adopt the clean
      spelling from `reference_lyrics` while keeping Whisper's exact `(start, end)`.
    - Supports adjacent 2-to-1 merges (Whisper split one line across 2 segments) and
      1-to-2 splits (Whisper combined two consecutive reference lines into 1 segment).
    - Repeated sections (e.g., Chorus pasted once) can match multiple occurrences.
    - Unmatched Whisper segments (e.g., an unpasted Chorus, Bridge, or ad-lib) are
      NEVER dropped or overwritten — their Whisper text and timestamps stay intact!

    Returns `(reconciled_segments, matched_count)`.
    """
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

        # 1. Check 2-to-1 merge when Whisper split one lyric line across two adjacent segments
        if i + 1 < n:
            next_start, next_end, next_text = whisper_segments[i + 1]
            gap = next_start - end_t
            if gap <= 2.5:
                merged_text = f"{w_text.strip()} {next_text.strip()}".strip()
                m_idx, raw_merged, _ = _best_ref_match(merged_text, ref_lines, last_ref_idx)
                _, raw_next, _ = _best_ref_match(next_text, ref_lines, last_ref_idx)
                # Only merge if the combined text clearly fits one reference line much better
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

        # 2. Check 1-to-2 split when Whisper joined two consecutive reference lines into one long segment
        w_words = normalize_lyric_text(w_text).split()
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

        # 3. High-confidence single-line match -> adopt clean reference spelling, preserve Whisper timestamps
        if best_r >= 0 and raw_single >= match_threshold:
            reconciled.append((start_t, end_t, ref_lines[best_r]))
            matched_count += 1
            last_ref_idx = best_r
        else:
            # 4. Partial-lyrics-safe preservation -> keep unreferenced Whisper text & timestamps intact!
            reconciled.append((start_t, end_t, w_text))

        i += 1

    return reconciled, matched_count
