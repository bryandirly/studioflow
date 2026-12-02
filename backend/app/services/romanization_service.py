"""
StudioFlow v1.0.2 — Offline Latin-Alphabet Lyrics Romanization Service.

Strictly lazy-imports lightweight pure-Python offline engines (`pypinyin`,
`korean-romanizer`, `pykakasi`, `anyascii`) on first non-Latin lyric request so
FastAPI startup stays < 1.5s. Pure Latin/English/Indonesian lines strictly return
None so English choruses in mixed-language tracks never show duplicate subtitles.
"""

from __future__ import annotations

from functools import lru_cache
import logging
import re
from typing import Any, Iterable, Optional

logger = logging.getLogger("studioflow.romanization")

# Unicode script detectors
_HIRAGANA_KATAKANA_RE = re.compile(r"[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]")
_HANGUL_RE = re.compile(r"[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]")
_CJK_HAN_RE = re.compile(r"[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]")
# Any non-Latin alphabetic script letter (Cyrillic, Greek, Arabic, Hebrew, Devanagari, Thai, Lao, etc.)
_OTHER_NON_LATIN_RE = re.compile(
    r"[\u0370-\u03FF"  # Greek
    r"\u0400-\u052F"  # Cyrillic
    r"\u0530-\u058F"  # Armenian
    r"\u0590-\u05FF"  # Hebrew
    r"\u0600-\u06FF"  # Arabic
    r"\u0900-\u097F"  # Devanagari
    r"\u0980-\u09FF"  # Bengali
    r"\u0E00-\u0E7F"  # Thai
    r"\u0E80-\u0EFF"  # Lao
    r"\u1000-\u109F"  # Myanmar
    r"\u10A0-\u10FF"  # Georgian
    r"]"
)

# Split mixed lines into contiguous non-Latin vs Latin/punctuation runs so English words stay untouched
_HANGUL_SPAN_RE = re.compile(r"[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]+")
_JAPANESE_SPAN_RE = re.compile(r"[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\u4E00-\u9FFF\u3400-\u4DBF\u3005々ー]+")
_HANZI_SPAN_RE = re.compile(r"[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]+")

# Lazy-loaded singletons
_kakasi_instance: Any = None
_kakasi_loaded = False
_pypinyin_fn: Any = None
_pypinyin_style: Any = None
_pypinyin_loaded = False
_korean_cls: Any = None
_korean_loaded = False
_anyascii_fn: Any = None
_anyascii_loaded = False


def has_non_latin_script(text: str) -> bool:
    """Return True if `text` contains any CJK, Hangul, Kana, or other non-Latin letters."""
    if not text:
        return False
    return bool(
        _HANGUL_RE.search(text)
        or _HIRAGANA_KATAKANA_RE.search(text)
        or _CJK_HAN_RE.search(text)
        or _OTHER_NON_LATIN_RE.search(text)
    )


def track_has_japanese_kana(lines: Iterable[str]) -> bool:
    """Track-level Kana detector to disambiguate Japanese Kanji from Chinese Hanzi."""
    for ln in lines:
        if ln and _HIRAGANA_KATAKANA_RE.search(ln):
            return True
    return False


def _get_kakasi() -> Any:
    global _kakasi_instance, _kakasi_loaded
    if not _kakasi_loaded:
        _kakasi_loaded = True
        try:
            import pykakasi

            _kakasi_instance = pykakasi.kakasi()
        except Exception as exc:
            logger.warning("pykakasi unavailable: %s", exc)
            _kakasi_instance = None
    return _kakasi_instance


def _get_pypinyin() -> tuple[Any, Any]:
    global _pypinyin_fn, _pypinyin_style, _pypinyin_loaded
    if not _pypinyin_loaded:
        _pypinyin_loaded = True
        try:
            from pypinyin import Style, pinyin

            _pypinyin_fn = pinyin
            _pypinyin_style = Style.TONE
        except Exception as exc:
            logger.warning("pypinyin unavailable: %s", exc)
            _pypinyin_fn = None
            _pypinyin_style = None
    return _pypinyin_fn, _pypinyin_style


def _get_korean_romanizer() -> Any:
    global _korean_cls, _korean_loaded
    if not _korean_loaded:
        _korean_loaded = True
        try:
            from korean_romanizer.romanizer import Romanizer

            _korean_cls = Romanizer
        except Exception as exc:
            logger.warning("korean-romanizer unavailable: %s", exc)
            _korean_cls = None
    return _korean_cls


def _get_anyascii() -> Any:
    global _anyascii_fn, _anyascii_loaded
    if not _anyascii_loaded:
        _anyascii_loaded = True
        try:
            from anyascii import anyascii

            _anyascii_fn = anyascii
        except Exception as exc:
            logger.warning("anyascii unavailable: %s", exc)
            _anyascii_fn = None
    return _anyascii_fn


def _romanize_japanese_span(span: str) -> str:
    kks = _get_kakasi()
    if kks is not None:
        try:
            items = kks.convert(span)
            tokens: list[str] = []
            for item in items:
                hep = str(item.get("hepburn") or item.get("orig") or "").strip()
                if hep:
                    tokens.append(hep)
            if tokens:
                return " ".join(tokens)
        except Exception as exc:
            logger.debug("pykakasi convert failed: %s", exc)
    fallback = _get_anyascii()
    return fallback(span) if fallback else span


def _romanize_chinese_span(span: str) -> str:
    pinyin_fn, tone_style = _get_pypinyin()
    if pinyin_fn is not None:
        try:
            syllables = pinyin_fn(span, style=tone_style, heteronym=False, errors="default")
            joined = " ".join(part[0] for part in syllables if part and part[0])
            if joined.strip():
                return joined.strip()
        except Exception as exc:
            logger.debug("pypinyin convert failed: %s", exc)
    fallback = _get_anyascii()
    return fallback(span) if fallback else span


def _romanize_korean_span(span: str) -> str:
    rom_cls = _get_korean_romanizer()
    if rom_cls is not None:
        try:
            out = str(rom_cls(span).romanize() or "").strip()
            if out:
                return out
        except Exception as exc:
            logger.debug("korean-romanizer convert failed: %s", exc)
    fallback = _get_anyascii()
    return fallback(span) if fallback else span


def _clean_romanized_output(text: str) -> str:
    # Normalize CJK punctuation into light Latin spacing & collapse whitespace
    cleaned = (
        text.replace("。", ".")
        .replace("、", ", ")
        .replace("，", ", ")
        .replace("！", "!")
        .replace("？", "?")
        .replace("「", '"')
        .replace("」", '"')
        .replace("『", '"')
        .replace("』", '"')
        .replace("（", "(")
        .replace("）", ")")
    )
    cleaned = re.sub(r"\s+([,\.!?;:])", r"\1", cleaned)
    cleaned = re.sub(r"\(\s+", "(", cleaned)
    cleaned = re.sub(r"\s+\)", ")", cleaned)
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()
    return cleaned


@lru_cache(maxsize=4096)
def romanize_line(text: str, *, prefer_japanese: bool = False) -> Optional[str]:
    """
    Romanize a single lyric line into readable Latin script.
    Returns `None` if the line is empty, purely Latin/English/Indonesian, or punctuation/♪ only.
    """
    raw = (text or "").strip()
    if not raw or raw == "♪":
        return None
    if not has_non_latin_script(raw):
        return None

    working = raw
    has_kana = bool(_HIRAGANA_KATAKANA_RE.search(working))
    has_hangul = bool(_HANGUL_RE.search(working))
    has_han = bool(_CJK_HAN_RE.search(working))

    # 1. Korean Hangul runs (preserving any inline English words cleanly)
    if has_hangul:
        working = _HANGUL_SPAN_RE.sub(
            lambda m: f" {_romanize_korean_span(m.group(0))} ",
            working,
        )

    # 2. Japanese Kana (+ Kanji if line or track contains Kana)
    if has_kana or (has_han and prefer_japanese):
        working = _JAPANESE_SPAN_RE.sub(
            lambda m: f" {_romanize_japanese_span(m.group(0))} ",
            working,
        )
    elif has_han:
        # 3. Chinese Hanzi (no Kana present in track/line)
        working = _HANZI_SPAN_RE.sub(
            lambda m: f" {_romanize_chinese_span(m.group(0))} ",
            working,
        )

    # 4. Any remaining non-Latin scripts (Cyrillic, Greek, Thai, Arabic, Devanagari, etc.)
    if _OTHER_NON_LATIN_RE.search(working) or has_non_latin_script(working):
        anyascii_fn = _get_anyascii()
        if anyascii_fn is not None:
            try:
                working = anyascii_fn(working)
            except Exception as exc:
                logger.debug("anyascii fallback failed: %s", exc)

    result = _clean_romanized_output(working)
    if not result or result.lower() == raw.lower():
        return None
    return result


def romanize_lines(texts: list[str]) -> list[Optional[str]]:
    """Romanize a full track's lyric lines using track-level Kana disambiguation."""
    if not texts:
        return []
    # Quick scan: if no line has any non-Latin character, exit in microseconds without importing anything
    if not any(has_non_latin_script(t) for t in texts):
        return [None] * len(texts)

    prefer_jp = track_has_japanese_kana(texts)
    return [romanize_line(t, prefer_japanese=prefer_jp) for t in texts]
