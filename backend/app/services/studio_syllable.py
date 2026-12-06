"""
StudioFlow v1.0.6 — 3-Stage Singing-Aware Local-Window `Studio Syllable` Engine.

Strictly offline, strictly lazy-imported (zero FastAPI cold-start overhead), and
100% decoupled from Chord Recognition AI:

- Stage 1 (Singing Pitch/Voicing + Vocal Energy & Onset Contour):
  Runs on isolated vocals (Demucs `htdemucs` / cached `vocals.flac` stem, with bandpass
  fallback). Combines vocal-band RMS energy, fast FFT harmonic-periodicity voicing in
  singing pitch range (75–1100 Hz), spectral vocal onset flux, and Silero VAD so held
  notes / vibrato / belting stay continuously voiced while genuine >= 3.5s instrumental
  gaps remain clean instrumental breaks.

- Stage 2 (Non-Brittle Anchor-Island Local Matching via `stable-ts` DTW):
  Wraps the cached `faster-whisper` model with `stable-ts` silence suppression &
  cross-attention DTW word anchoring (`vad=False` to stay 100% offline). Honors all
  structural markers (`[Intro]`, `[Instrumen]`, `[Interlude]`, `[Solo]`, `[Outro]`) and
  `[mm:ss]` time pins, locking each vocal block independently to its vocal island so an
  extra ad-lib or cover variation never cascades drift across the song. Also snaps line
  onsets forward out of pre-breath silence (zero premature highlighting) and preserves
  sustained final notes until vocal decay.

- Stage 3 (Multilingual Deterministic Syllabifier + Isolated Per-Line Windowed Refinement):
  Splits words offline across Indonesian/English/Latin, Korean (1:1 Hangul blocks), and
  Chinese/Japanese (1:1 Hanzi / Kana mora). Refines per-syllable `[start, end]` strictly
  inside each isolated line/word window using vocal onset peaks and singing energy decay,
  falling back cleanly to local phonetic-weight distribution on low-confidence legato words.
"""

from __future__ import annotations

from difflib import SequenceMatcher
import logging
import re
from typing import Any, Callable, Optional
import unicodedata

from app.services.job_queue import check_job_canceled
from app.services.lyrics_align import (
    AlignedLyricSegment,
    align_structured_lyrics_to_audio,
    normalize_lyric_text,
    postprocess_whisper_segments_with_vad,
    reconcile_whisper_with_reference,
)

logger = logging.getLogger("studioflow.studio_syllable")

CONTOUR_HOP_SAMPLES = 256  # 16 ms hop at 16 kHz
CONTOUR_FRAME_SAMPLES = 1024  # 64 ms window at 16 kHz

# Latin syllabification tables (covers Indonesian, English, Spanish, French, etc.)
_LATIN_VOWELS = set("aeiouyAEIOUYàáâäãåèéêëìíîïòóôöõøùúûüýÿÀÁÂÄÃÅÈÉÊËÌÍÎÏÒÓÔÖÕØÙÚÛÜÝŸ")
_SINGLE_NUCLEUS_DIPHTHONGS = {
    "ai", "au", "oi", "ei", "ou", "ea", "ee", "oo", "oa", "ie", "eu", "ey", "ay", "oy",
}
_VALID_TWO_CHAR_ONSETS = {
    "ng", "ny", "sy", "kh", "ch", "sh", "th", "ph", "wh", "gh",
    "tr", "dr", "pr", "br", "cr", "gr", "fr", "kr",
    "pl", "bl", "cl", "gl", "fl", "kl",
    "st", "sp", "sk", "sm", "sn", "sl", "sw", "tw", "dw", "qu",
}
_VALID_THREE_CHAR_ONSETS = {"str", "spr", "scr", "spl", "thr", "shr", "squ", "sch"}
_SMALL_KANA = set("ゃゅょぁぃぅぇぉっゎャュョァィゥェォッヮー")
_LEAD_PUNCT_RE = re.compile(r"^([^\w]+)", re.UNICODE)
_TRAIL_PUNCT_RE = re.compile(r"([^\w]+)$", re.UNICODE)


def _is_hangul_syllable(ch: str) -> bool:
    code = ord(ch)
    return 0xAC00 <= code <= 0xD7A3


def _is_cjk_ideograph(ch: str) -> bool:
    code = ord(ch)
    return (0x4E00 <= code <= 0x9FFF) or (0x3400 <= code <= 0x4DBF)


def _is_kana(ch: str) -> bool:
    code = ord(ch)
    return (0x3040 <= code <= 0x309F) or (0x30A0 <= code <= 0x30FF)


def _is_cjk_or_kana(ch: str) -> bool:
    return _is_cjk_ideograph(ch) or _is_kana(ch)


def _is_latin_letter(ch: str) -> bool:
    if not ch.isalpha():
        return False
    return not (_is_hangul_syllable(ch) or _is_cjk_or_kana(ch))


def _syllabify_latin_core(core: str) -> list[str]:
    """
    Deterministic, zero-dependency orthographic syllabifier for Indonesian/English/Latin.
    Guarantees `"".join(result) == core` with exact original casing.
    """
    n = len(core)
    if n <= 2:
        return [core]

    low = core.lower()

    # Locate vowel nuclei spans [(v_start, v_end_excl), ...]
    nuclei: list[tuple[int, int]] = []
    i = 0
    while i < n:
        ch = low[i]
        # Treat leading 'y' before a vowel as consonant (e.g., "you", "yang", "yes")
        is_v = ch in _LATIN_VOWELS and not (ch == "y" and i == 0 and i + 1 < n and low[i + 1] in _LATIN_VOWELS)
        if not is_v:
            i += 1
            continue

        start = i
        if i + 1 < n and low[i : i + 2] in _SINGLE_NUCLEUS_DIPHTHONGS:
            # Keep 'ai'/'au' as diphthong unless followed directly by another vowel (e.g. "kawaii" -> ka-wai-i)
            end = i + 2
            # Handle triple vowel glides like "eau" / "iou"
            if end < n and low[end] in ("u", "y") and low[start:end] in ("ea", "io"):
                end += 1
            nuclei.append((start, end))
            i = end
        else:
            nuclei.append((start, i + 1))
            i += 1

    if len(nuclei) <= 1:
        return [core]

    # Handle English trailing silent 'e' (e.g. "love", "time", "shine", "home", "believe")
    # Preserve syllabic "-le" after a consonant ("lit-tle", "peo-ple") and Indonesian short "-e" ("sore", "kode")
    if len(nuclei) >= 2:
        last_s, last_e = nuclei[-1]
        if last_e == n and last_s == n - 1 and low[last_s] == "e":
            prev_s, prev_e = nuclei[-2]
            inter = low[prev_e:last_s]
            # Syllabic '-le' / '-re' stays a syllable; '-ce/-se/-ve/-ne/-me/-te/-ke/-de/-ge/-pe/-ze' is silent
            is_syllabic_le = (
                len(inter) >= 2
                and inter[-1] == "l"
                and inter[-2] not in _LATIN_VOWELS
            )
            # Short 4-letter CVCe words ending in 'e' in English ("love", "time", "make", "here", "more", "like")
            # vs Indonesian ("sore", "kode", "cafe") — English silent-e is far more common when inter is 1-2 consonants
            # and word doesn't end in 'he'/'re' with Indonesian patterns; skip only if not preceded by 'i'/'e'/'o' vowel directly
            if not is_syllabic_le and len(inter) >= 1 and low[-2] not in _LATIN_VOWELS:
                # Keep '-ed' / '-es' handled separately; here it's bare trailing '-e'
                # Avoid collapsing words like "maybe" (y+be) only if preceding ends in consonant
                if not (n <= 4 and low in ("sore", "kode", "cafe", "ante", "jahe", "sate", "lele", "bule", "oke")):
                    nuclei.pop()

    # Handle English silent '-es' / '-ed' plural/past endings when not after s/z/ch/sh/t/d
    if len(nuclei) >= 2:
        last_s, last_e = nuclei[-1]
        if last_e == n - 1 and last_s == n - 2 and low[last_s] == "e":
            tail_c = low[-1]
            prev_s, prev_e = nuclei[-2]
            inter = low[prev_e:last_s]
            if tail_c == "d" and inter and inter[-1] not in ("t", "d"):
                nuclei.pop()
            elif tail_c == "s" and inter and inter[-1] not in ("s", "z", "x") and not inter.endswith(("ch", "sh", "ge", "ce")):
                # Preserve Indonesian words like "sukses", "proses", "akses", "beres", "tetes"
                if low not in ("sukses", "proses", "akses", "beres", "tetes", "pedes", "lemes", "gemes"):
                    nuclei.pop()

    if len(nuclei) <= 1:
        return [core]

    # Compute split indices between consecutive vowel nuclei
    splits: list[int] = [0]
    for k in range(len(nuclei) - 1):
        left_end = nuclei[k][1]
        right_start = nuclei[k + 1][0]
        gap = right_start - left_end
        if gap <= 0:
            # Adjacent hiatus vowels (e.g. ba-ha-gi-a, se-mu-a, du-ni-a, pi-a-no)
            split_at = right_start
        elif gap == 1:
            # Single consonant goes to onset of next syllable (me-lo-di, ba-ha-gia)
            split_at = left_end
        else:
            cluster = low[left_end:right_start]
            if gap >= 3 and cluster[-3:] in _VALID_THREE_CHAR_ONSETS:
                split_at = right_start - 3
            elif cluster[-2:] in _VALID_TWO_CHAR_ONSETS:
                split_at = right_start - 2
            else:
                # Keep first consonant as coda, start next syllable with remaining consonant(s)
                split_at = left_end + 1
        if split_at > splits[-1] and split_at < n:
            splits.append(split_at)
    splits.append(n)

    parts = [core[splits[i] : splits[i + 1]] for i in range(len(splits) - 1)]
    return [p for p in parts if p] or [core]


def syllabify_word(word: str) -> list[str]:
    """
    Multilingual deterministic offline syllabifier.
    - Korean (Hangul): exact 1:1 Hangul syllable block split.
    - Chinese / Japanese: exact 1:1 Hanzi / Kana mora split (keeping small kana attached).
    - Latin (Indonesian / English / etc.): vowel-nucleus + maximal-onset cluster splitting.
    - Mixed scripts & hyphenated compounds: split per script/hyphen cleanly.
    Guarantees `"".join(syllabify_word(word)) == word` ALWAYS.
    """
    if not word:
        return []

    # Handle explicit hyphenated words like "jalan-jalan" or "well-known"
    if "-" in word and len(word) > 1:
        pieces = word.split("-")
        out: list[str] = []
        for idx, piece in enumerate(pieces):
            suffix = "-" if idx < len(pieces) - 1 else ""
            if piece:
                sub = syllabify_word(piece)
                if sub:
                    sub[-1] = sub[-1] + suffix
                    out.extend(sub)
                elif suffix:
                    if out:
                        out[-1] += suffix
                    else:
                        out.append(suffix)
            elif suffix:
                if out:
                    out[-1] += suffix
                else:
                    out.append(suffix)
        return out or [word]

    # Separate leading/trailing punctuation so core syllabification stays clean
    lead = ""
    trail = ""
    body = word
    m_lead = _LEAD_PUNCT_RE.match(body)
    if m_lead:
        lead = m_lead.group(1)
        body = body[len(lead) :]
    m_trail = _TRAIL_PUNCT_RE.search(body)
    if m_trail and body:
        trail = m_trail.group(1)
        body = body[: len(body) - len(trail)]

    if not body:
        return [word]

    # Segment body into script runs: hangul, cjk/kana, latin, other
    syllables: list[str] = []
    i = 0
    n = len(body)
    while i < n:
        ch = body[i]
        if _is_hangul_syllable(ch):
            syllables.append(ch)
            i += 1
        elif _is_cjk_or_kana(ch):
            token = ch
            i += 1
            # Glue trailing small combining kana / prolonged sound mark onto preceding mora
            while i < n and body[i] in _SMALL_KANA:
                token += body[i]
                i += 1
            syllables.append(token)
        elif _is_latin_letter(ch):
            start = i
            while i < n and (_is_latin_letter(body[i]) or body[i] in ("'", "’")):
                i += 1
            run = body[start:i]
            # Handle internal apostrophes like "don't", "I'm", "kau'kan"
            if "'" in run or "’" in run:
                # Split on apostrophe only if both sides have vowels; else treat whole run
                apost_parts = re.split(r"(['’])", run)
                if len(apost_parts) == 3 and any(c in _LATIN_VOWELS for c in apost_parts[0]) and any(c in _LATIN_VOWELS for c in apost_parts[2]):
                    left_s = _syllabify_latin_core(apost_parts[0])
                    right_s = _syllabify_latin_core(apost_parts[2])
                    left_s[-1] = left_s[-1] + apost_parts[1]
                    syllables.extend(left_s + right_s)
                else:
                    # Strip apostrophe temporarily for syllabification if short contraction
                    alpha_only = re.sub(r"['’]", "", run)
                    if len(_syllabify_latin_core(alpha_only)) <= 1:
                        syllables.append(run)
                    else:
                        # Map split points back onto original string with apostrophe
                        sub = _syllabify_latin_core(alpha_only)
                        cursor = 0
                        for idx_s, s_part in enumerate(sub):
                            target_alpha = len(s_part)
                            chunk: list[str] = []
                            seen_alpha = 0
                            while cursor < len(run) and (seen_alpha < target_alpha or idx_s == len(sub) - 1):
                                c_cur = run[cursor]
                                chunk.append(c_cur)
                                if c_cur not in ("'", "’"):
                                    seen_alpha += 1
                                cursor += 1
                                if idx_s < len(sub) - 1 and seen_alpha >= target_alpha:
                                    # Grab immediate trailing apostrophe with preceding syllable
                                    if cursor < len(run) and run[cursor] in ("'", "’"):
                                        chunk.append(run[cursor])
                                        cursor += 1
                                    break
                            if chunk:
                                syllables.append("".join(chunk))
            else:
                syllables.extend(_syllabify_latin_core(run))
        else:
            # Numbers or non-letter glyphs attach to previous syllable or stand alone
            start = i
            while i < n and not (_is_hangul_syllable(body[i]) or _is_cjk_or_kana(body[i]) or _is_latin_letter(body[i])):
                i += 1
            chunk = body[start:i]
            if syllables and not chunk.isdigit():
                syllables[-1] += chunk
            else:
                syllables.append(chunk)

    if not syllables:
        return [word]

    syllables[0] = lead + syllables[0]
    syllables[-1] = syllables[-1] + trail
    return syllables


def _syllable_phonetic_weight(syl: str) -> float:
    """Estimate relative sung duration weight for a syllable (for local proportional fallback)."""
    clean = re.sub(r"[^\w]+", "", syl, flags=re.UNICODE)
    if not clean:
        return 0.6
    # Hangul / CJK mora carry consistent ~1.0 weight
    if any(_is_hangul_syllable(c) or _is_cjk_or_kana(c) for c in clean):
        return 1.0 + 0.12 * max(0, len(clean) - 1)
    vowel_count = sum(1 for c in clean.lower() if c in _LATIN_VOWELS)
    return max(0.65, 0.75 + 0.25 * vowel_count + 0.08 * len(clean))


# ---------------------------------------------------------------------------
# Stage 1: Singing Pitch / Voicing + Vocal Energy & Onset Contour
# ---------------------------------------------------------------------------

def extract_singing_contour(
    audio_16k: Any,
    *,
    sr: int = 16000,
    duration_sec: float = 0.0,
    is_isolated_vocal: bool = True,
    base_vocal_segments: Optional[list[tuple[float, float]]] = None,
) -> dict[str, Any]:
    """
    Stage 1: Build a high-resolution (16 ms hop) singing contour from isolated vocals:
      - `times`: frame center timestamps (seconds)
      - `rms_norm`: normalized vocal-band RMS energy in [0, 1]
      - `voiced_prob`: continuous singing harmonic periodicity in [0, 1] (75–1100 Hz)
      - `onset_env`: vocal syllable onset flux in [0, 1]
      - `singing_active`: boolean frame mask combining Silero VAD + sustained harmonic voicing
      - `vocal_segments`: merged singing vocal islands (holding vibrato/belting, preserving >= 3.5s breaks)
    """
    import librosa
    import numpy as np
    from scipy.ndimage import gaussian_filter1d
    from scipy.signal import butter, sosfiltfilt

    y = np.asarray(audio_16k, dtype=np.float32)
    actual_dur = float(duration_sec or (len(y) / float(sr) if len(y) > 0 else 0.0))
    if len(y) < CONTOUR_FRAME_SAMPLES:
        return {
            "times": np.array([0.0], dtype=np.float32),
            "rms_norm": np.array([0.0], dtype=np.float32),
            "voiced_prob": np.array([0.0], dtype=np.float32),
            "onset_env": np.array([0.0], dtype=np.float32),
            "singing_active": np.array([False], dtype=bool),
            "vocal_segments": base_vocal_segments or [],
            "hop_sec": CONTOUR_HOP_SAMPLES / float(sr),
            "duration_sec": actual_dur,
        }

    # 1. Vocal-band filter (wider for isolated stems to preserve chest fundamentals + formants)
    low_hz = 85.0 if is_isolated_vocal else 170.0
    high_hz = 5200.0 if is_isolated_vocal else 4200.0
    try:
        sos = butter(4, [low_hz, high_hz], btype="bandpass", fs=sr, output="sos")
        y_band = sosfiltfilt(sos, y).astype(np.float32)
    except Exception:
        y_band = y

    hop = CONTOUR_HOP_SAMPLES
    win = CONTOUR_FRAME_SAMPLES

    # 2. Vocal-band RMS energy (normalized relative to adaptive floor & 95th percentile)
    rms = librosa.feature.rms(y=y_band, frame_length=win, hop_length=hop, center=True)[0]
    n_frames = len(rms)
    times = (np.arange(n_frames, dtype=np.float32) * hop) / float(sr)

    rms_db = 20.0 * np.log10(np.maximum(rms, 1e-7))
    noise_floor_db = float(np.percentile(rms_db, 15))
    peak_db = float(np.percentile(rms_db, 96))
    dyn_range = max(14.0, peak_db - noise_floor_db)
    rms_norm = np.clip((rms_db - (noise_floor_db + 3.0)) / (dyn_range - 3.0), 0.0, 1.0).astype(np.float32)
    rms_smooth = gaussian_filter1d(rms_norm, sigma=1.4).astype(np.float32)

    # 3. Fast vectorized FFT normalized autocorrelation harmonicity in human singing range (75–1100 Hz)
    #    Sustained singing notes, falsetto, and vibrato have high periodic autocorrelation (0.40–0.92),
    #    whereas percussion bleed, breath hiss, and residual noise stay low (< 0.28).
    padded = np.pad(y_band, (win // 2, win // 2), mode="constant")
    frames = librosa.util.frame(padded, frame_length=win, hop_length=hop)
    if frames.shape[1] > n_frames:
        frames = frames[:, :n_frames]
    elif frames.shape[1] < n_frames:
        pad_cols = n_frames - frames.shape[1]
        frames = np.pad(frames, ((0, 0), (0, pad_cols)), mode="constant")

    hann = np.hanning(win).astype(np.float32)[:, None]
    w_frames = frames * hann
    n_fft = 2048
    spec = np.fft.rfft(w_frames, n=n_fft, axis=0)
    ac = np.fft.irfft(spec.real * spec.real + spec.imag * spec.imag, n=n_fft, axis=0)
    ac0 = np.maximum(ac[0, :], 1e-10)
    lag_min = max(1, int(sr / 1100.0))  # ~14 samples (1100 Hz)
    lag_max = min(win - 1, int(sr / 75.0))  # ~213 samples (75 Hz)
    ac_peak = np.max(ac[lag_min : lag_max + 1, :], axis=0) / ac0
    voiced_raw = np.clip((ac_peak - 0.24) / 0.52, 0.0, 1.0).astype(np.float32)
    # Gate voicing by minimal vocal energy so silence/tiny bleed never scores as voiced
    voiced_prob = gaussian_filter1d(voiced_raw * np.clip(rms_smooth * 3.0, 0.0, 1.0), sigma=1.2).astype(np.float32)

    # 4. Spectral vocal syllable onset flux (180–4200 Hz formants)
    onset_raw = librosa.onset.onset_strength(
        y=y_band,
        sr=sr,
        hop_length=hop,
        fmin=180.0,
        fmax=4200.0,
        aggregate=np.median,
    )
    if len(onset_raw) > n_frames:
        onset_raw = onset_raw[:n_frames]
    elif len(onset_raw) < n_frames:
        onset_raw = np.pad(onset_raw, (0, n_frames - len(onset_raw)), mode="constant")
    onset_smooth = gaussian_filter1d(onset_raw.astype(np.float32), sigma=1.0)
    onset_p98 = float(np.percentile(onset_smooth, 98)) if n_frames > 0 else 1.0
    onset_env = np.clip(onset_smooth / max(onset_p98, 1e-5), 0.0, 1.0).astype(np.float32)

    # 5. Merge Silero VAD vocal segments + sustained singing harmonic contour
    silero_mask = np.zeros(n_frames, dtype=bool)
    if base_vocal_segments:
        for s_t, e_t in base_vocal_segments:
            i0 = max(0, int(s_t * sr / hop))
            i1 = min(n_frames, int(e_t * sr / hop) + 1)
            if i1 > i0:
                silero_mask[i0:i1] = True

    energy_thresh = 0.14 if is_isolated_vocal else 0.24
    sustained_singing = (rms_smooth >= energy_thresh) & (voiced_prob >= 0.30)
    strong_vocal = rms_smooth >= (0.28 if is_isolated_vocal else 0.42)
    singing_active = silero_mask | sustained_singing | strong_vocal

    # Extract merged singing vocal islands (bridge micro-gaps <= 0.55s, preserve genuine >= 3.5s breaks)
    hop_sec = hop / float(sr)
    raw_islands: list[tuple[float, float]] = []
    in_seg = False
    seg_s = 0
    for idx in range(n_frames):
        if singing_active[idx] and not in_seg:
            in_seg = True
            seg_s = idx
        elif not singing_active[idx] and in_seg:
            in_seg = False
            s_sec = seg_s * hop_sec
            e_sec = idx * hop_sec
            if e_sec - s_sec >= 0.16:
                raw_islands.append((s_sec, e_sec))
    if in_seg:
        s_sec = seg_s * hop_sec
        e_sec = min(actual_dur, n_frames * hop_sec)
        if e_sec - s_sec >= 0.16:
            raw_islands.append((s_sec, e_sec))

    merged_islands: list[tuple[float, float]] = []
    for s_sec, e_sec in raw_islands:
        if merged_islands and s_sec - merged_islands[-1][1] <= 0.65:
            merged_islands[-1] = (merged_islands[-1][0], max(merged_islands[-1][1], e_sec))
        else:
            merged_islands.append((round(max(0.0, s_sec), 3), round(min(actual_dur, e_sec), 3)))

    return {
        "times": times,
        "rms_norm": rms_smooth,
        "voiced_prob": voiced_prob,
        "onset_env": onset_env,
        "singing_active": singing_active,
        "vocal_segments": merged_islands or (base_vocal_segments or []),
        "hop_sec": hop_sec,
        "duration_sec": actual_dur,
    }


def _time_to_frame(t: float, hop_sec: float, n_frames: int) -> int:
    if n_frames <= 0 or hop_sec <= 0:
        return 0
    return max(0, min(n_frames - 1, int(round(t / hop_sec))))


def _snap_start_out_of_silence(
    start_t: float,
    end_t: float,
    contour: dict[str, Any],
    *,
    is_isolated_vocal: bool = True,
    max_shift_sec: float = 0.85,
) -> float:
    """
    Zero Premature Highlighting ("No Rushing"):
    If a predicted lyric start sits inside pre-breath silence before vocals actually enter,
    advance `start_t` forward to the real vocal onset frame so karaoke NEVER lights up early!
    """
    rms = contour["rms_norm"]
    voiced = contour["voiced_prob"]
    onset = contour["onset_env"]
    hop_sec = float(contour["hop_sec"])
    n_frames = len(rms)
    if n_frames < 4 or end_t <= start_t + 0.18:
        return start_t

    i0 = _time_to_frame(start_t, hop_sec, n_frames)
    # Already clearly singing at start_t -> keep exact anchor
    onset_rms_thresh = 0.13 if is_isolated_vocal else 0.22
    if float(rms[i0]) >= onset_rms_thresh and (float(voiced[i0]) >= 0.16 or float(rms[i0]) >= onset_rms_thresh + 0.10):
        return start_t

    # Scan forward inside [start_t, min(end_t - 0.15, start_t + max_shift_sec)] for real vocal entry
    search_end_t = min(end_t - 0.15, start_t + max_shift_sec)
    i1 = _time_to_frame(search_end_t, hop_sec, n_frames)
    if i1 <= i0:
        return start_t

    for idx in range(i0, i1 + 1):
        if float(rms[idx]) >= onset_rms_thresh and (
            float(voiced[idx]) >= 0.15 or float(onset[idx]) >= 0.22 or float(rms[idx]) >= onset_rms_thresh + 0.10
        ):
            # Step back 1 frame (16ms) for crisp consonant attack without rushing
            snapped_idx = max(i0, idx - 1)
            return round(snapped_idx * hop_sec, 3)

    return start_t


def _extend_sustained_vocal_tail(
    start_t: float,
    end_t: float,
    max_allowed_end: float,
    contour: dict[str, Any],
    *,
    is_isolated_vocal: bool = True,
) -> float:
    """
    Preserve sustained held notes / vibrato: if the singer is still continuously voiced
    right at `end_t`, extend `end_t` smoothly until the vocal note actually decays
    (never crossing a silence dip >= 0.22s and never overlapping the next line).
    """
    rms = contour["rms_norm"]
    voiced = contour["voiced_prob"]
    hop_sec = float(contour["hop_sec"])
    n_frames = len(rms)
    if n_frames < 4 or max_allowed_end <= end_t + 0.06:
        return end_t

    sustain_rms = 0.11 if is_isolated_vocal else 0.20
    sustain_voiced = 0.24
    i_start = _time_to_frame(end_t, hop_sec, n_frames)
    cap_t = min(max_allowed_end, end_t + 4.0)
    i_cap = _time_to_frame(cap_t, hop_sec, n_frames)

    if i_cap <= i_start:
        return end_t

    # Only extend if vocals are actively ringing at end_t
    if not (float(rms[i_start]) >= sustain_rms and float(voiced[i_start]) >= sustain_voiced):
        return end_t

    last_voiced = i_start
    silent_run = 0
    max_micro_dip_frames = max(3, int(round(0.20 / hop_sec)))

    for idx in range(i_start + 1, i_cap + 1):
        still_singing = float(rms[idx]) >= sustain_rms and (
            float(voiced[idx]) >= sustain_voiced or float(rms[idx]) >= sustain_rms + 0.12
        )
        if still_singing:
            last_voiced = idx
            silent_run = 0
        else:
            silent_run += 1
            if silent_run >= max_micro_dip_frames:
                break

    extended = round(min(max_allowed_end, (last_voiced + 1) * hop_sec), 3)
    return max(end_t, extended)


# ---------------------------------------------------------------------------
# Stage 2: `stable-ts` Wrapper Around Cached `faster-whisper`
# ---------------------------------------------------------------------------

def _normalize_iso_language(lang: Optional[str]) -> Optional[str]:
    """Convert full language names returned by `stable-ts` (e.g. 'english', 'indonesian') to ISO codes ('en', 'id')."""
    if not lang or not isinstance(lang, str):
        return None
    low = lang.strip().lower()
    if not low or low == "unknown":
        return None
    try:
        from stable_whisper.whisper_compatibility import LANGUAGES, TO_LANGUAGE_CODE

        if low in LANGUAGES:
            return low
        if low in TO_LANGUAGE_CODE:
            return str(TO_LANGUAGE_CODE[low])
    except Exception:
        pass
    return low if len(low) <= 3 else None


def _detect_language_on_first_vocal_island(
    model: Any,
    vocal_16k: Any,
    vocal_segments: list[tuple[float, float]],
    sr: int = 16000,
) -> Optional[str]:
    """
    When a track has a long instrumental intro (>= 15s), Whisper's default language
    detector inspects `[0s..30s]` (pure silence!) and misguesses 'en'. Detect the real
    singing language from the first substantial vocal island instead (~0.08s on GPU).
    """
    if not vocal_segments or not hasattr(model, "detect_language"):
        return None
    # Find the first substantial singing island (>= 6.0s, skipping brief intro crowd/count-ins)
    target_start: Optional[float] = None
    for s_t, e_t in vocal_segments:
        if e_t - s_t >= 6.0:
            target_start = s_t
            break
    if target_start is None:
        early = [seg for seg in vocal_segments if seg[0] < 120.0] or vocal_segments
        best_seg = max(early, key=lambda seg: seg[1] - seg[0])
        target_start = best_seg[0]
    # Only intervene when vocals start late enough that [0..30s] is mostly instrumental
    if target_start < 12.0:
        return None
    try:
        i0 = max(0, int(target_start * sr))
        i1 = min(len(vocal_16k), i0 + 30 * sr)
        if i1 - i0 < 2 * sr:
            return None
        lang_code, prob, _ = model.detect_language(vocal_16k[i0:i1])
        iso = _normalize_iso_language(lang_code)
        if iso and float(prob or 0.0) >= 0.45:
            logger.info(
                "Detected singing language '%s' (prob=%.2f) from vocal island at %.1fs.",
                iso,
                float(prob),
                target_start,
            )
            return iso
    except Exception as exc:
        logger.debug("Vocal-island language detection skipped: %s", exc)
    return None


def run_stable_ts_transcribe(
    model: Any,
    model_size_label: str,
    vocal_16k: Any,
    *,
    language: Optional[str] = None,
    initial_prompt: Optional[str] = None,
    duration_sec: float = 0.0,
    job_id: Optional[str] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    label_title: str = "",
) -> tuple[list[tuple[float, float, str]], list[tuple[float, float, str]], str]:
    """
    Stage 2a: Run `stable-ts`'s `faster_transcribe` over our cached `faster-whisper` model
    with waveform silence suppression & cross-attention DTW word timing (`vad=False` so it
    never contacts GitHub / torch.hub at runtime — 100% offline!).
    """
    from stable_whisper.whisper_word_level.faster_whisper import faster_transcribe

    check_job_canceled(job_id)
    if not hasattr(model, "model_size_or_path"):
        setattr(model, "model_size_or_path", model_size_label)

    clean_lang = _normalize_iso_language(language)
    last_pct = 32

    def _pbar_cb(seek: float, total: float) -> None:
        nonlocal last_pct
        check_job_canceled(job_id)
        if progress_cb is not None and total > 0:
            pct = min(84, 32 + int((seek / total) * 52))
            if pct >= last_pct + 6:
                last_pct = pct
                progress_cb(
                    pct,
                    f'Studio Syllable DTW alignment for "{label_title}" ({int(seek)}s / {int(total)}s)...',
                )

    result = faster_transcribe(
        model,
        vocal_16k,
        word_timestamps=True,
        verbose=None,
        regroup=False,
        suppress_silence=True,
        suppress_word_ts=True,
        use_word_position=True,
        q_levels=20,
        k_size=5,
        vad=False,
        min_word_dur=0.06,
        nonspeech_error=0.12,
        language=clean_lang,
        initial_prompt=initial_prompt,
        no_speech_threshold=0.72,
        compression_ratio_threshold=2.2,
        beam_size=5,
        temperature=0.0,
        condition_on_previous_text=False,
        progress_callback=_pbar_cb,
    )

    raw_lang = getattr(result, "language", None)
    detected_lang = _normalize_iso_language(str(raw_lang or "")) or clean_lang or "unknown"
    segments_out: list[tuple[float, float, str]] = []
    words_out: list[tuple[float, float, str]] = []

    for seg in getattr(result, "segments", []) or []:
        check_job_canceled(job_id)
        text = str(getattr(seg, "text", "") or "").strip()
        if not text:
            continue
        # Basic anti-hallucination filter matching classic pipeline
        alnum = sum(1 for c in text if unicodedata.category(c)[0] in ("L", "N"))
        if alnum < 2 or (alnum / max(len(text), 1)) < 0.35:
            continue

        seg_words = getattr(seg, "words", None) or []
        if seg_words:
            w_starts: list[float] = []
            w_ends: list[float] = []
            for w_obj in seg_words:
                w_txt = str(getattr(w_obj, "word", "") or "").strip()
                if not w_txt:
                    continue
                ws = max(0.0, float(getattr(w_obj, "start", seg.start)))
                we = max(ws + 0.05, float(getattr(w_obj, "end", ws + 0.08)))
                if duration_sec > 0:
                    ws = min(ws, duration_sec)
                    we = min(max(ws + 0.04, we), duration_sec)
                words_out.append((round(ws, 3), round(we, 3), w_txt))
                w_starts.append(ws)
                w_ends.append(we)
            if w_starts:
                s_t = w_starts[0]
                e_t = max(s_t + 0.15, w_ends[-1])
            else:
                s_t = max(0.0, float(seg.start))
                e_t = max(s_t + 0.15, float(seg.end))
        else:
            s_t = max(0.0, float(seg.start))
            e_t = max(s_t + 0.15, float(seg.end))

        segments_out.append((round(s_t, 3), round(e_t, 3), text))

    return segments_out, words_out, detected_lang


# ---------------------------------------------------------------------------
# Stage 3: Isolated Per-Line Windowed Syllable Refinement
# ---------------------------------------------------------------------------

def _word_similarity(a: str, b: str) -> float:
    na = normalize_lyric_text(a)
    nb = normalize_lyric_text(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    if na in nb or nb in na:
        return 0.85
    return SequenceMatcher(None, na, nb).ratio()


def _match_words_in_line_window(
    line_words: list[str],
    line_start: float,
    line_end: float,
    whisper_words: list[tuple[float, float, str]],
) -> list[Optional[tuple[float, float]]]:
    """
    Monotonic local DP matching between a line's words and `stable-ts` word timestamps
    strictly inside `[line_start - 0.35, line_end + 0.35]`.
    Returns per-word anchored `(start, end)` or `None` when low-confidence (for local fallback).
    """
    n_ref = len(line_words)
    if n_ref == 0:
        return []

    win_lo = max(0.0, line_start - 0.35)
    win_hi = line_end + 0.35
    local_w = [
        (max(line_start, min(line_end, ws)), max(line_start, min(line_end, we)), wt)
        for ws, we, wt in whisper_words
        if we >= win_lo and ws <= win_hi and normalize_lyric_text(wt)
    ]
    if not local_w:
        return [None] * n_ref

    m = len(local_w)
    # Lightweight DP maximizing matched word similarity strictly monotonically
    dp = [[0.0] * (m + 1) for _ in range(n_ref + 1)]
    bt = [[0] * (m + 1) for _ in range(n_ref + 1)]  # 1=skip ref, 2=skip w, 3=match

    for i in range(1, n_ref + 1):
        for j in range(1, m + 1):
            best = dp[i - 1][j]
            choice = 1
            if dp[i][j - 1] > best:
                best = dp[i][j - 1]
                choice = 2
            sim = _word_similarity(line_words[i - 1], local_w[j - 1][2])
            if sim >= 0.52:
                cand = dp[i - 1][j - 1] + sim
                if cand > best:
                    best = cand
                    choice = 3
            dp[i][j] = best
            bt[i][j] = choice

    matched: list[Optional[tuple[float, float]]] = [None] * n_ref
    i, j = n_ref, m
    while i > 0 and j > 0:
        c = bt[i][j]
        if c == 3:
            ws, we, _ = local_w[j - 1]
            if we > ws + 0.03:
                matched[i - 1] = (ws, we)
            i -= 1
            j -= 1
        elif c == 1:
            i -= 1
        else:
            j -= 1

    # Sanity-clamp matched word anchors to be strictly ordered inside [line_start, line_end]
    # and reject Whisper DTW edge-collapse artifacts (impossibly compressed multi-syllable
    # spans like 0.05s for a 3-syllable word, or bloated non-final single-syllable spans
    # that starve neighboring words in the same line).
    line_span = max(0.2, line_end - line_start)
    syl_counts = [max(1, len(syllabify_word(w))) for w in line_words]
    total_syls = max(1, sum(syl_counts))
    avg_syl_dur = line_span / total_syls

    prev_end = line_start
    for idx in range(n_ref):
        m_val = matched[idx]
        if m_val is None:
            continue
        ws, we = m_val
        ws = max(prev_end, min(line_end - 0.04, ws))
        we = max(ws + 0.04, min(line_end, we))
        dur = we - ws

        n_syl_w = syl_counts[idx]
        min_plausible = min(
            max(0.08, 0.068 * n_syl_w),
            max(0.06, avg_syl_dur * n_syl_w * 0.42),
        )
        # Non-final words shouldn't monopolize > 55% of a multi-word line unless they contain most syllables
        is_last_word = idx == n_ref - 1
        max_plausible = (
            line_span
            if is_last_word or n_ref <= 2
            else max(1.85, (n_syl_w / total_syls) * line_span * 2.4)
        )

        if dur < min_plausible:
            # Drop ultra-compressed DTW collapse so Stage 3 interpolates smoothly inside local gap
            matched[idx] = None
        elif dur > max_plausible:
            # Trim bloated non-final word end to a realistic cap while preserving its accurate onset
            we = min(we, ws + max_plausible)
            matched[idx] = (round(ws, 3), round(we, 3))
            prev_end = we
        else:
            matched[idx] = (round(ws, 3), round(we, 3))
            prev_end = we

    return matched


def _find_best_onset_boundary(
    expected_t: float,
    lo_t: float,
    hi_t: float,
    contour: dict[str, Any],
) -> float:
    """
    Search `[lo_t, hi_t]` around `expected_t` for a clear vocal syllable attack peak
    (high onset flux or energy valley right before an energy rise).
    Falls back to `expected_t` smoothly when no confident acoustic peak exists.
    """
    if hi_t <= lo_t + 0.02:
        return expected_t

    onset = contour["onset_env"]
    rms = contour["rms_norm"]
    hop_sec = float(contour["hop_sec"])
    n_frames = len(onset)
    if n_frames < 4:
        return expected_t

    i_lo = _time_to_frame(lo_t, hop_sec, n_frames)
    i_hi = _time_to_frame(hi_t, hop_sec, n_frames)
    if i_hi <= i_lo:
        return expected_t

    span = max(0.05, hi_t - lo_t)
    best_t = expected_t
    best_score = 0.24  # Minimum acoustic peak threshold; below this -> local proportional fallback

    for idx in range(i_lo, i_hi + 1):
        t = idx * hop_sec
        # Proximity prior prefers peaks close to expected phonetic split
        dist_norm = abs(t - expected_t) / span
        prior = max(0.35, 1.0 - 0.55 * dist_norm)

        # Vocal syllable boundary signature: local onset peak + slight energy rise
        o_val = float(onset[idx])
        rms_delta = 0.0
        if idx > 0 and idx + 1 < n_frames:
            rms_delta = max(0.0, float(rms[idx + 1]) - float(rms[idx - 1]))
        score = (0.72 * o_val + 0.45 * rms_delta) * prior
        if score > best_score:
            best_score = score
            best_t = t

    return round(max(lo_t, min(hi_t, best_t)), 3)


def refine_line_syllables(
    line_text: str,
    line_start: float,
    line_end: float,
    whisper_words: list[tuple[float, float, str]],
    contour: dict[str, Any],
    *,
    is_isolated_vocal: bool = True,
) -> list[dict[str, Any]]:
    """
    Stage 3: Generate accurate, strictly monotonic per-syllable timestamps inside an
    isolated `[line_start, line_end]` window.

    Returns a list of dicts:
      `{ "text": str, "start": float, "end": float, "word_index": int, "space_after": bool }`
    Guarantees:
      - `syllables[0]["start"] == round(line_start, 3)`
      - `syllables[-1]["end"] == round(line_end, 3)`
      - Reconstructed text `"".join(s["text"] + (" " if s["space_after"] else "")) == line_text.strip()`
    """
    clean_text = re.sub(r"\s+", " ", (line_text or "").strip())
    if not clean_text:
        return []

    raw_words = clean_text.split(" ")
    safe_start = round(max(0.0, float(line_start)), 3)
    safe_end = round(max(safe_start + 0.12, float(line_end)), 3)

    # Pre-syllabify every word so weights reflect exact syllable counts
    word_syllables: list[list[str]] = [syllabify_word(w) for w in raw_words]
    word_weights: list[float] = [
        sum(_syllable_phonetic_weight(s) for s in syls) for syls in word_syllables
    ]

    # Step A: Monotonically anchor words to `stable-ts` words inside this line's window
    matched_words = _match_words_in_line_window(
        raw_words,
        safe_start,
        safe_end,
        whisper_words,
    )

    # Fill any unmatched words strictly inside their surrounding local anchor gap
    n_words = len(raw_words)
    resolved_words: list[tuple[float, float]] = [(safe_start, safe_end)] * n_words

    # Collect indices of anchored words
    anchor_indices = [idx for idx, val in enumerate(matched_words) if val is not None]
    for idx in anchor_indices:
        ws, we = matched_words[idx]  # type: ignore[misc]
        resolved_words[idx] = (ws, we)

    # Interpolate each contiguous unanchored run `[run_s .. run_e]` strictly inside its local bounds
    idx = 0
    while idx < n_words:
        if matched_words[idx] is not None:
            idx += 1
            continue
        run_s = idx
        while idx < n_words and matched_words[idx] is None:
            idx += 1
        run_e = idx  # exclusive

        gap_start = resolved_words[run_s - 1][1] if run_s > 0 else safe_start
        gap_end = resolved_words[run_e][0] if run_e < n_words else safe_end
        if gap_end <= gap_start + 0.04 * (run_e - run_s):
            # Squeeze safely if anchor timestamps were very tight
            gap_end = max(gap_start + 0.05 * (run_e - run_s), gap_end)

        run_weights = word_weights[run_s:run_e]
        total_w = max(0.01, sum(run_weights))
        span = max(0.04, gap_end - gap_start)
        cursor = gap_start
        for k, w_idx in enumerate(range(run_s, run_e)):
            frac = run_weights[k] / total_w
            if k == (run_e - run_s - 1):
                w_end = gap_end
            else:
                expected_boundary = cursor + span * frac
                min_b = cursor + 0.05
                max_b = gap_end - 0.05 * (run_e - 1 - w_idx)
                if max_b > min_b + 0.03:
                    win_half = min(0.18, (max_b - min_b) * 0.35)
                    w_end = _find_best_onset_boundary(
                        expected_boundary,
                        max(min_b, expected_boundary - win_half),
                        min(max_b, expected_boundary + win_half),
                        contour,
                    )
                else:
                    w_end = max(min_b, min(max_b, expected_boundary))
            resolved_words[w_idx] = (round(cursor, 3), round(max(cursor + 0.04, w_end), 3))
            cursor = resolved_words[w_idx][1]

    # Pin first word start & last word end strictly to [safe_start, safe_end]
    resolved_words[0] = (safe_start, max(safe_start + 0.05, resolved_words[0][1]))
    resolved_words[-1] = (min(safe_end - 0.05, resolved_words[-1][0]), safe_end)

    # Guard against any squeezed word window (< 0.065s per syllable) when the line has ample time budget
    total_line_syls = max(1, sum(len(s) for s in word_syllables))
    line_span_sec = max(0.12, safe_end - safe_start)
    if line_span_sec / total_line_syls >= 0.14:
        squeezed = any(
            (resolved_words[w_i][1] - resolved_words[w_i][0])
            < max(0.075, 0.062 * len(word_syllables[w_i]))
            for w_i in range(n_words)
        )
        if squeezed:
            # Re-distribute cleanly across the line window using onset peaks + phonetic weights
            total_w_all = max(0.01, sum(word_weights))
            cur_t = safe_start
            for w_i in range(n_words):
                frac = word_weights[w_i] / total_w_all
                if w_i == n_words - 1:
                    next_t = safe_end
                else:
                    exp_t = cur_t + line_span_sec * frac
                    rem_min = sum(0.065 * len(word_syllables[j]) for j in range(w_i + 1, n_words))
                    min_b = cur_t + 0.065 * len(word_syllables[w_i])
                    max_b = max(min_b, safe_end - rem_min)
                    if max_b > min_b + 0.03:
                        half = min(0.18, (max_b - min_b) * 0.35)
                        next_t = _find_best_onset_boundary(
                            exp_t,
                            max(min_b, exp_t - half),
                            min(max_b, exp_t + half),
                            contour,
                        )
                    else:
                        next_t = min(safe_end, max(min_b, exp_t))
                resolved_words[w_i] = (round(cur_t, 3), round(max(cur_t + 0.04, next_t), 3))
                cur_t = resolved_words[w_i][1]

    # Enforce strict monotonic ordering across word windows
    for w_idx in range(1, n_words):
        prev_s, prev_e = resolved_words[w_idx - 1]
        cur_s, cur_e = resolved_words[w_idx]
        if cur_s < prev_e:
            cur_s = prev_e
        if cur_e <= cur_s + 0.03:
            cur_e = min(safe_end, cur_s + 0.04)
        resolved_words[w_idx] = (round(cur_s, 3), round(cur_e, 3))

    # Step B: Split each word window into per-syllable `[start, end]` using onset refinement + local fallback
    syllables_out: list[dict[str, Any]] = []
    min_syl_dur = 0.05

    for w_idx, (syls, (w_start, w_end)) in enumerate(zip(word_syllables, resolved_words)):
        n_s = len(syls)
        w_span = max(0.05, w_end - w_start)
        if n_s == 1:
            syllables_out.append(
                {
                    "text": syls[0],
                    "start": round(w_start, 3),
                    "end": round(w_end, 3),
                    "word_index": w_idx,
                    "space_after": w_idx < n_words - 1,
                }
            )
            continue

        weights = [_syllable_phonetic_weight(s) for s in syls]
        # Singers frequently sustain the final syllable of the last word in a phrase
        if w_idx == n_words - 1 and w_span >= 0.75:
            weights[-1] *= 1.45

        total_wt = max(0.01, sum(weights))
        boundaries: list[float] = [w_start]
        cum_wt = 0.0

        for s_idx in range(n_s - 1):
            cum_wt += weights[s_idx]
            expected_t = w_start + w_span * (cum_wt / total_wt)
            prev_b = boundaries[-1]
            rem_syls = n_s - 1 - s_idx
            lo_b = prev_b + min_syl_dur
            hi_b = w_end - rem_syls * min_syl_dur
            if hi_b <= lo_b + 0.01:
                b_t = min(w_end, prev_b + (w_end - prev_b) / (rem_syls + 1))
            else:
                half_win = min(0.14, (w_span / n_s) * 0.38)
                b_t = _find_best_onset_boundary(
                    expected_t,
                    max(lo_b, expected_t - half_win),
                    min(hi_b, expected_t + half_win),
                    contour,
                )
            boundaries.append(round(b_t, 3))
        boundaries.append(round(w_end, 3))

        for s_idx, syl_text in enumerate(syls):
            s_t = boundaries[s_idx]
            e_t = max(s_t + 0.02, boundaries[s_idx + 1])
            syllables_out.append(
                {
                    "text": syl_text,
                    "start": round(s_t, 3),
                    "end": round(e_t, 3),
                    "word_index": w_idx,
                    "space_after": (s_idx == n_s - 1) and (w_idx < n_words - 1),
                }
            )

    # Final invariant enforcement: exact endpoints & monotonic order
    if syllables_out:
        syllables_out[0]["start"] = safe_start
        syllables_out[-1]["end"] = safe_end
        for k in range(len(syllables_out)):
            if k > 0 and syllables_out[k]["start"] < syllables_out[k - 1]["end"]:
                syllables_out[k]["start"] = syllables_out[k - 1]["end"]
            if syllables_out[k]["end"] < syllables_out[k]["start"]:
                syllables_out[k]["end"] = syllables_out[k]["start"]

    return syllables_out


# ---------------------------------------------------------------------------
# End-to-End Orchestration for `engine == "studio_syllable"`
# ---------------------------------------------------------------------------

def align_with_studio_syllable(
    vocal_16k: Any,
    *,
    model: Any,
    model_size_label: str,
    duration_sec: float,
    is_isolated_vocal: bool,
    base_vocal_segments: list[tuple[float, float]],
    reference_lyrics: Optional[str] = None,
    strict_reference: bool = True,
    language: Optional[str] = None,
    initial_prompt: Optional[str] = None,
    fallback_transcribe_fn: Optional[
        Callable[[], tuple[list[tuple[float, float, str]], list[tuple[float, float, str]], str]]
    ] = None,
    job_id: Optional[str] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    label_title: str = "",
) -> dict[str, Any]:
    """
    Run the complete 3-stage `Studio Syllable` pipeline:
      1. Singing Pitch/Voicing + Vocal Energy & Onset Contour (`extract_singing_contour`)
      2. `stable-ts` DTW word-level transcription + Anchor-Island local line alignment
         with zero-premature-start snapping & sustained-note tail preservation
      3. Isolated per-line windowed syllable refinement (`refine_line_syllables`)
    """
    def _emit(pct: int, msg: str) -> None:
        if progress_cb is not None:
            progress_cb(pct, msg)

    check_job_canceled(job_id)
    _emit(22, f'Mapping singing pitch, vocal energy & onsets for "{label_title}"...')
    contour = extract_singing_contour(
        vocal_16k,
        sr=16000,
        duration_sec=duration_sec,
        is_isolated_vocal=is_isolated_vocal,
        base_vocal_segments=base_vocal_segments,
    )
    singing_vocal_segments: list[tuple[float, float]] = contour["vocal_segments"]

    # Stage 2a: Detect real singing language on first vocal island (fixes long-intro mis-detection)
    # and run `stable-ts` DTW word-timestamp pass (with safe fallback)
    check_job_canceled(job_id)
    effective_lang = _normalize_iso_language(language)
    if effective_lang is None:
        effective_lang = _detect_language_on_first_vocal_island(
            model,
            vocal_16k,
            singing_vocal_segments,
            sr=16000,
        )

    _emit(32, f'Running Studio Syllable DTW anchoring for "{label_title}"...')
    whisper_segments: list[tuple[float, float, str]] = []
    whisper_words: list[tuple[float, float, str]] = []
    detected_lang = effective_lang or "unknown"
    used_stable_ts = False

    try:
        whisper_segments, whisper_words, detected_lang = run_stable_ts_transcribe(
            model,
            model_size_label,
            vocal_16k,
            language=effective_lang,
            initial_prompt=initial_prompt,
            duration_sec=duration_sec,
            job_id=job_id,
            progress_cb=progress_cb,
            label_title=label_title,
        )
        used_stable_ts = True
    except Exception as exc:
        logger.warning(
            'stable-ts pass failed for "%s" (%s); falling back cleanly to faster-whisper word anchors.',
            label_title,
            exc,
        )

    # Guard against overly sparse output on very soft/whispered ballads
    total_voiced = sum(max(0.0, e - s) for s, e, _ in whisper_segments)
    min_expected = max(3, int(duration_sec / 30.0)) if duration_sec >= 45.0 else 1
    if (len(whisper_segments) < min_expected or len(whisper_words) < min_expected * 2) and fallback_transcribe_fn is not None:
        check_job_canceled(job_id)
        logger.info(
            'Studio Syllable stable-ts returned %d segs / %d words for "%s"; running sensitive fallback pass.',
            len(whisper_segments),
            len(whisper_words),
            label_title,
        )
        fb_segs, fb_words, fb_lang = fallback_transcribe_fn()
        if len(fb_words) > len(whisper_words) or len(fb_segs) > len(whisper_segments):
            whisper_segments, whisper_words, detected_lang = fb_segs, fb_words, fb_lang

    check_job_canceled(job_id)
    has_reference = bool(reference_lyrics and reference_lyrics.strip())
    if not whisper_segments and not (has_reference and strict_reference):
        raise RuntimeError(
            "No vocals or spoken lyrics were detected in this track (instrumental or very quiet vocals)."
        )

    # Stage 2b: Anchor-Island Local Matching respecting [Intro]/[Instrumen]/[Solo]/[Outro] & [mm:ss] pins
    _emit(86, f'Locking vocal islands & eliminating premature starts for "{label_title}"...')
    matched_count = 0
    if has_reference:
        if strict_reference:
            aligned_segments, matched_count = align_structured_lyrics_to_audio(
                whisper_segments,
                reference_lyrics,
                whisper_words=whisper_words,
                vocal_segments=singing_vocal_segments,
                duration_sec=duration_sec,
                honor_pins=True,
                auto_insert_breaks=True,
            )
        else:
            reconciled, matched_count = reconcile_whisper_with_reference(
                whisper_segments,
                reference_lyrics,
            )
            aligned_segments = postprocess_whisper_segments_with_vad(
                reconciled,
                vocal_segments=singing_vocal_segments,
                duration_sec=duration_sec,
                auto_insert_breaks=True,
            )
    else:
        aligned_segments = postprocess_whisper_segments_with_vad(
            whisper_segments,
            vocal_segments=singing_vocal_segments,
            duration_sec=duration_sec,
            auto_insert_breaks=True,
        )

    # Stage 2c + Stage 3: Zero-premature-start snapping, sustained-note preservation & per-syllable refinement
    _emit(93, f'Refining per-syllable karaoke timing for "{label_title}"...')
    n_segs = len(aligned_segments)
    for idx, seg in enumerate(aligned_segments):
        if seg.is_instrumental:
            seg.syllables = None
            continue

        next_start = (
            aligned_segments[idx + 1].start_time
            if idx + 1 < n_segs
            else (duration_sec if duration_sec > seg.end_time else seg.end_time + 2.0)
        )
        prev_end = aligned_segments[idx - 1].end_time if idx > 0 else 0.0

        # Snap start forward out of pre-breath silence (no premature rushing!)
        snapped_start = _snap_start_out_of_silence(
            seg.start_time,
            seg.end_time,
            contour,
            is_isolated_vocal=is_isolated_vocal,
            max_shift_sec=0.80,
        )
        # Never move backward past previous segment or leave less than 0.15s line window
        snapped_start = max(prev_end, min(seg.end_time - 0.15, snapped_start))

        # Preserve sustained vocal tails (belting/vibrato) without crossing into next line
        max_end_allowed = max(seg.end_time, next_start - 0.05)
        snapped_end = _extend_sustained_vocal_tail(
            snapped_start,
            seg.end_time,
            max_end_allowed,
            contour,
            is_isolated_vocal=is_isolated_vocal,
        )
        snapped_end = max(snapped_start + 0.15, snapped_end)

        seg.start_time = round(snapped_start, 3)
        seg.end_time = round(snapped_end, 3)

        # Keep adjacent instrumental break boundaries cleanly contiguous
        if idx > 0 and aligned_segments[idx - 1].is_instrumental:
            if seg.start_time > aligned_segments[idx - 1].start_time + 0.25:
                aligned_segments[idx - 1].end_time = seg.start_time
        if idx + 1 < n_segs and aligned_segments[idx + 1].is_instrumental:
            if aligned_segments[idx + 1].end_time > seg.end_time + 0.25:
                aligned_segments[idx + 1].start_time = seg.end_time

        # Stage 3: Windowed per-syllable refinement inside this line
        syls = refine_line_syllables(
            seg.text,
            seg.start_time,
            seg.end_time,
            whisper_words,
            contour,
            is_isolated_vocal=is_isolated_vocal,
        )
        if syls:
            seg.start_time = syls[0]["start"]
            seg.end_time = syls[-1]["end"]
            seg.syllables = syls

    return {
        "segments": aligned_segments,
        "detected_language": detected_lang,
        "matched_count": matched_count,
        "vocal_segments": singing_vocal_segments,
        "whisper_segment_count": len(whisper_segments),
        "whisper_word_count": len(whisper_words),
        "used_stable_ts": used_stable_ts,
        "contour_frames": int(len(contour["times"])),
    }
