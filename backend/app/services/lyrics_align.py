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


def parse_editable_reference_lines(raw_text: Optional[str]) -> list[str]:
    """Extract ordered lyric lines while strictly preserving user spelling & punctuation.

    Strips only inline LRC timestamps (`[mm:ss.xx]`) and blank lines so edited lines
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


def align_reference_lines_to_whisper(
    whisper_segments: list[tuple[float, float, str]],
    reference_lyrics: Optional[str],
    *,
    whisper_words: Optional[list[tuple[float, float, str]]] = None,
    duration_sec: float = 0.0,
    anchor_threshold: float = 0.36,
) -> tuple[list[tuple[float, float, str]], int]:
    """
    Strict reference-guided alignment for user-edited / user-supplied lyrics.

    - Strictly preserves 100% of the user's exact wording, spelling, punctuation,
      and line breaks (NEVER reverts edited words back to Whisper's misheard text).
    - Uses monotonic dynamic programming sequence alignment to anchor matching lines
      against Whisper's audio segments (supporting 2-to-1 segment merges and word-level
      window refinement when available).
    - Smoothly interpolates strictly monotonic timestamps for any unanchored lines
      (e.g., heavily misheard or quiet lines) proportional to character weight between
      neighboring anchors.

    Returns `(aligned_segments, anchored_count)` where every `(start, end, text)`
    matches the exact user lines in order.
    """
    ref_lines = parse_editable_reference_lines(reference_lyrics)
    if not ref_lines:
        return list(whisper_segments), 0

    n_ref = len(ref_lines)
    eff_duration = max(
        float(duration_sec or 0.0),
        max((e for _, e, _ in whisper_segments), default=0.0),
        float(n_ref) * 1.5,
    )

    if not whisper_segments:
        # Even if Whisper heard nothing, distribute user lines cleanly across the track
        weights = [max(4, len(normalize_lyric_text(ln)) or len(ln)) for ln in ref_lines]
        total_w = float(sum(weights)) or 1.0
        span_start = min(2.0, eff_duration * 0.05)
        span_end = max(span_start + n_ref * 0.4, eff_duration * 0.94)
        span = max(0.5, span_end - span_start)
        cur = span_start
        distributed: list[tuple[float, float, str]] = []
        for ln, w in zip(ref_lines, weights):
            seg_dur = max(0.25, span * (w / total_w))
            st = round(cur, 3)
            en = round(min(eff_duration, st + seg_dur), 3)
            distributed.append((st, max(round(st + 0.2, 3), en), ln))
            cur = en
        return distributed, 0

    n_w = len(whisper_segments)
    # Precompute similarity matrix sim[r][w] + 2-segment merge similarity
    sim_single: list[list[float]] = [
        [compute_line_similarity(w_text, ref_lines[r]) for _, _, w_text in whisper_segments]
        for r in range(n_ref)
    ]

    # Monotonic DP alignment: dp[r][w] = best cumulative score aligning prefix ref[:r] with whisper[:w]
    # Transitions:
    #   - skip ref line r (r-1, w)
    #   - skip whisper seg w (r, w-1)
    #   - match ref[r-1] to whisper[w-1] (if sim >= anchor_threshold)
    #   - match ref[r-1] to merged whisper[w-2..w-1] (if gap <= 2.5s and merged sim clearly stronger)
    neg_inf = -1e9
    dp: list[list[float]] = [[0.0] * (n_w + 1) for _ in range(n_ref + 1)]
    back: list[list[tuple[int, int, str]]] = [
        [(0, 0, "none")] * (n_w + 1) for _ in range(n_ref + 1)
    ]

    for r in range(1, n_ref + 1):
        for w in range(1, n_w + 1):
            # Option 1: skip ref line
            best_score = dp[r - 1][w]
            best_op = (r - 1, w, "skip_r")

            # Option 2: skip whisper segment
            if dp[r][w - 1] > best_score:
                best_score = dp[r][w - 1]
                best_op = (r, w - 1, "skip_w")

            # Option 3: 1-to-1 match ref[r-1] <-> whisper[w-1]
            s1 = sim_single[r - 1][w - 1]
            if s1 >= anchor_threshold:
                # Mild positional proximity tie-breaker for repeated choruses
                pos_diff = abs((r - 1) / max(1, n_ref - 1) - (w - 1) / max(1, n_w - 1)) if n_ref > 1 and n_w > 1 else 0.0
                cand_score = dp[r - 1][w - 1] + (s1 * 2.0) - (0.12 * pos_diff)
                if cand_score > best_score:
                    best_score = cand_score
                    best_op = (r - 1, w - 1, "match1")

            # Option 4: 2-to-1 merge ref[r-1] <-> whisper[w-2] + whisper[w-1]
            if w >= 2:
                prev_end = whisper_segments[w - 2][1]
                cur_start = whisper_segments[w - 1][0]
                if (cur_start - prev_end) <= 2.5:
                    merged_txt = f"{whisper_segments[w - 2][2].strip()} {whisper_segments[w - 1][2].strip()}".strip()
                    sm = compute_line_similarity(merged_txt, ref_lines[r - 1])
                    if sm >= max(anchor_threshold + 0.06, 0.45) and sm >= s1 + 0.06:
                        pos_diff = abs((r - 1) / max(1, n_ref - 1) - (w - 1.5) / max(1, n_w - 1)) if n_ref > 1 and n_w > 1 else 0.0
                        cand_score = dp[r - 1][w - 2] + (sm * 2.15) - (0.12 * pos_diff)
                        if cand_score > best_score:
                            best_score = cand_score
                            best_op = (r - 1, w - 2, "match2")

            dp[r][w] = best_score if best_score > neg_inf else 0.0
            back[r][w] = best_op

    # Backtrack monotonic anchors: anchors[r] = (start_t, end_t)
    anchors: list[Optional[tuple[float, float]]] = [None] * n_ref
    anchored_count = 0
    r, w = n_ref, n_w
    while r > 0 and w > 0:
        pr, pw, op = back[r][w]
        if op == "match1":
            st, en, _ = whisper_segments[w - 1]
            anchors[r - 1] = (float(st), float(en))
            anchored_count += 1
        elif op == "match2":
            st = whisper_segments[w - 2][0]
            en = whisper_segments[w - 1][1]
            anchors[r - 1] = (float(st), max(float(st) + 0.2, float(en)))
            anchored_count += 1
        r, w = pr, pw

    # Secondary word-window refinement for unanchored lines between two valid time bounds
    if whisper_words and anchored_count < n_ref:
        first_audio = whisper_segments[0][0]
        last_audio = whisper_segments[-1][1]
        for idx in range(n_ref):
            if anchors[idx] is not None:
                continue
            lo_t = first_audio
            for prev_i in range(idx - 1, -1, -1):
                if anchors[prev_i] is not None:
                    lo_t = anchors[prev_i][1]  # type: ignore[index]
                    break
            hi_t = last_audio
            for next_i in range(idx + 1, n_ref):
                if anchors[next_i] is not None:
                    hi_t = anchors[next_i][0]  # type: ignore[index]
                    break
            if hi_t <= lo_t + 0.2:
                continue
            window_words = [
                wd for wd in whisper_words if wd[0] >= lo_t - 0.15 and wd[1] <= hi_t + 0.15
            ]
            ref_tok_count = max(1, len(normalize_lyric_text(ref_lines[idx]).split()))
            if not window_words:
                continue
            best_sim = 0.0
            best_span: Optional[tuple[float, float]] = None
            max_span = min(len(window_words), max(3, ref_tok_count + 3))
            min_span = max(1, ref_tok_count - 2)
            for s_i in range(len(window_words)):
                for span_len in range(min_span, max_span + 1):
                    e_i = s_i + span_len
                    if e_i > len(window_words):
                        break
                    chunk_txt = " ".join(x[2] for x in window_words[s_i:e_i])
                    sim_val = compute_line_similarity(chunk_txt, ref_lines[idx])
                    if sim_val > best_sim:
                        best_sim = sim_val
                        best_span = (
                            max(lo_t, float(window_words[s_i][0])),
                            min(hi_t, float(window_words[e_i - 1][1])),
                        )
            if best_span is not None and best_sim >= 0.42:
                anchors[idx] = (best_span[0], max(best_span[0] + 0.2, best_span[1]))
                anchored_count += 1

    # Interpolate timestamps cleanly for all remaining unanchored runs
    first_t = float(whisper_segments[0][0])
    last_t = max(float(whisper_segments[-1][1]), first_t + 1.0)
    weights = [max(4, len(normalize_lyric_text(ln)) or len(ln)) for ln in ref_lines]

    resolved: list[tuple[float, float]] = [(0.0, 0.2)] * n_ref
    i = 0
    while i < n_ref:
        if anchors[i] is not None:
            resolved[i] = anchors[i]  # type: ignore[assignment]
            i += 1
            continue

        # Collect contiguous unanchored run [i..j-1]
        j = i
        while j < n_ref and anchors[j] is None:
            j += 1

        prev_end = resolved[i - 1][1] if i > 0 else max(0.0, first_t)
        if j < n_ref and anchors[j] is not None:
            next_start = anchors[j][0]  # type: ignore[index]
        else:
            next_start = max(prev_end + (j - i) * 0.8, last_t)

        # If leading unanchored lines precede first anchor, start cleanly before it
        if i == 0 and j < n_ref and anchors[j] is not None:
            est_needed = min(next_start, sum(max(1.2, w * 0.08) for w in weights[i:j]))
            prev_end = max(0.0, next_start - est_needed)

        run_span = max(0.25 * (j - i), next_start - prev_end)
        run_w = float(sum(weights[i:j])) or float(j - i)
        cur = prev_end
        for k in range(i, j):
            seg_d = max(0.2, run_span * (weights[k] / run_w))
            st = cur
            en = st + seg_d
            resolved[k] = (st, en)
            cur = en
        i = j

    # Final strict monotonicity pass preserving every single user line verbatim
    final_segments: list[tuple[float, float, str]] = []
    prev_start = -1.0
    for idx, ((st, en), text) in enumerate(zip(resolved, ref_lines)):
        safe_st = max(0.0, float(st))
        if prev_start >= 0.0 and safe_st <= prev_start + 0.04:
            safe_st = prev_start + 0.05
        safe_en = max(safe_st + 0.2, float(en))
        if idx + 1 < n_ref:
            nxt_st = float(resolved[idx + 1][0])
            if nxt_st > safe_st + 0.2 and safe_en > nxt_st:
                safe_en = nxt_st
        safe_st = round(safe_st, 3)
        safe_en = round(max(safe_st + 0.2, safe_en), 3)
        final_segments.append((safe_st, safe_en, text))
        prev_start = safe_st

    return final_segments, anchored_count
