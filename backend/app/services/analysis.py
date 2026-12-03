"""
StudioFlow Phase 3 — Beat/Tempo/Time-Signature Tracking & Beat-Synced 170-Class Chord Engine.

- Beat & downbeat tracker: `beat_this` (PyTorch) with automatic `librosa` fallback.
- Chord recognition: BTC 170-class (`large_voca`) with automatic extended-chord
  chroma Viterbi/HMM fallback ONLY if BTC weights cannot load.
- All heavy ML libraries (`torch`, `beat_this`, `librosa`) are imported lazily inside
  worker threads so FastAPI starts in ~1 second.
"""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
import gc
import json
import logging
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading
import time
from typing import TYPE_CHECKING, Any, Optional

if TYPE_CHECKING:
    import numpy as np

from app.config import BACKEND_DIR, configure_model_cache_env, resolve_storage_path
from app.database import db_session
from app.schemas import (
    ChordSegmentResponse,
    KeySegmentResponse,
    SingleModeAnalysisResponse,
    TrackAnalysisResponse,
)
from app.services.cache_manager import remove_stem_temp_dir
from app.services.job_queue import (
    JobCanceledError,
    check_job_canceled,
    is_job_canceled,
    register_job_process,
    terminate_process_tree,
    unregister_job_process,
    update_job,
)

logger = logging.getLogger("studioflow.analysis")

_model_lock = threading.Lock()
_beat_this_model: Any = None
_beat_this_device: Optional[str] = None
_btc_bundle: Optional[tuple[Any, float, float, str]] = None

NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
NOTE_NAMES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]

# Extended chord templates (pitch-class weights) for resilient fallback decoder
_CHORD_TEMPLATES_SPEC: list[tuple[str, list[int]]] = [
    ("", [0, 4, 7]),
    ("m", [0, 3, 7]),
    ("dim", [0, 3, 6]),
    ("aug", [0, 4, 8]),
    ("sus2", [0, 2, 7]),
    ("sus4", [0, 5, 7]),
    ("6", [0, 4, 7, 9]),
    ("m6", [0, 3, 7, 9]),
    ("7", [0, 4, 7, 10]),
    ("maj7", [0, 4, 7, 11]),
    ("m7", [0, 3, 7, 10]),
    ("mMaj7", [0, 3, 7, 11]),
    ("dim7", [0, 3, 6, 9]),
    ("m7b5", [0, 3, 6, 10]),
]

# Blended Krumhansl-Schmuckler & Temperley major/minor key profiles (computed lazily to keep boot < 1.5s)
_MAJOR_PROFILE_VALUES = (6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88)
_MINOR_PROFILE_VALUES = (6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17)
_TEMPERLEY_MAJOR_VALUES = (5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0)
_TEMPERLEY_MINOR_VALUES = (5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0)
_CACHED_KEY_PROFILES: Optional[tuple[Any, Any]] = None


def _get_key_profiles() -> tuple[np.ndarray, np.ndarray]:
    global _CACHED_KEY_PROFILES
    if _CACHED_KEY_PROFILES is None:
        import numpy as np

        maj = np.array(_MAJOR_PROFILE_VALUES, dtype=np.float64)
        min_p = np.array(_MINOR_PROFILE_VALUES, dtype=np.float64)
        t_maj = np.array(_TEMPERLEY_MAJOR_VALUES, dtype=np.float64)
        t_min = np.array(_TEMPERLEY_MINOR_VALUES, dtype=np.float64)
        blend_maj = 0.5 * (maj / np.linalg.norm(maj)) + 0.5 * (t_maj / np.linalg.norm(t_maj))
        blend_min = 0.5 * (min_p / np.linalg.norm(min_p)) + 0.5 * (t_min / np.linalg.norm(t_min))
        _CACHED_KEY_PROFILES = (blend_maj, blend_min)
    return _CACHED_KEY_PROFILES


_FLAT_KEY_INDICES = {1, 3, 5, 8, 10}  # Db, Eb, F, Ab, Bb prefer flats in key names

_NOTE_TO_PC = {
    "C": 0, "B#": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3,
    "E": 4, "Fb": 4, "F": 5, "E#": 5, "F#": 6, "Gb": 6, "G": 7,
    "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11, "Cb": 11,
}


def _select_torch_device() -> str:
    """Detect NVIDIA CUDA cleanly and verify a tiny tensor kernel runs (guards Blackwell mismatch)."""
    import torch

    if torch.cuda.is_available():
        try:
            _ = (torch.zeros(1, device="cuda") + 1).item()
            return "cuda"
        except Exception as exc:
            logger.warning("CUDA detected but tensor test failed (%s); falling back to CPU.", exc)
    return "cpu"


def _get_beat_this_tracker(device: str) -> Any:
    global _beat_this_model, _beat_this_device
    with _model_lock:
        if _beat_this_model is not None and _beat_this_device == device:
            return _beat_this_model
        configure_model_cache_env()
        from beat_this.inference import File2Beats

        logger.info("Loading beat_this (final0) on %s ...", device)
        tracker = File2Beats(checkpoint_path="final0", device=device, dbn=False)
        _beat_this_model = tracker
        _beat_this_device = device
        return tracker


def _get_btc_bundle(device_str: str) -> tuple[Any, float, float]:
    global _btc_bundle
    with _model_lock:
        if _btc_bundle is not None and _btc_bundle[3] == device_str:
            return _btc_bundle[0], _btc_bundle[1], _btc_bundle[2]
        configure_model_cache_env()
        import torch
        from app.services.btc_model import load_btc_large_voca

        device = torch.device(device_str)
        logger.info("Loading BTC 170-class large_voca model on %s ...", device_str)
        model, mean, std = load_btc_large_voca(device)
        _btc_bundle = (model, mean, std, device_str)
        return model, mean, std


def detect_beats_and_downbeats(
    audio_path: Path,
    device_str: str,
) -> tuple[list[float], list[float], float, str, str]:
    """
    Run `beat_this` to detect beats, downbeats, BPM, and time signature.
    Automatically falls back to `librosa` beat tracking if `beat_this` fails.
    Returns (beats, downbeats, bpm, time_signature, beat_engine).
    """
    import numpy as np
    beats_arr: Optional[np.ndarray] = None
    downbeats_arr: Optional[np.ndarray] = None
    beat_engine = "beat_this"

    try:
        tracker = _get_beat_this_tracker(device_str)
        beats_raw, downbeats_raw = tracker(str(audio_path))
        beats_arr = np.asarray(beats_raw, dtype=np.float64).ravel()
        downbeats_arr = np.asarray(downbeats_raw, dtype=np.float64).ravel()
        logger.info(
            "beat_this detected %d beats and %d downbeats on %s.",
            len(beats_arr),
            len(downbeats_arr),
            device_str,
        )
    except Exception as exc:
        logger.warning("beat_this failed (%s); falling back to librosa beat tracker.", exc)
        beat_engine = "librosa_fallback"
        import librosa

        wav, sr = librosa.load(str(audio_path), sr=22050, mono=True)
        tempo, beat_frames = librosa.beat.beat_track(y=wav, sr=sr, units="frames")
        beats_arr = librosa.frames_to_time(beat_frames, sr=sr).astype(np.float64)
        # Synthesize 4/4 downbeats starting from beat 0 in fallback mode
        downbeats_arr = beats_arr[::4] if len(beats_arr) >= 4 else beats_arr[:1]
        if np.ndim(tempo) > 0:
            tempo_val = float(np.asarray(tempo).ravel()[0])
        else:
            tempo_val = float(tempo)
        logger.info(
            "librosa fallback detected %d beats (est. %.1f BPM).",
            len(beats_arr),
            tempo_val,
        )

    beats = [round(float(t), 4) for t in beats_arr if np.isfinite(t) and t >= 0.0]
    downbeats = [round(float(t), 4) for t in downbeats_arr if np.isfinite(t) and t >= 0.0]

    # Estimate BPM robustly from median inter-beat interval
    bpm = 120.0
    if len(beats) >= 2:
        diffs = np.diff(np.asarray(beats, dtype=np.float64))
        valid_diffs = diffs[(diffs > 0.18) & (diffs < 2.0)]
        if len(valid_diffs) > 0:
            bpm = round(float(60.0 / np.median(valid_diffs)), 1)

    # Infer time signature by counting beats between consecutive downbeats
    time_signature = _infer_time_signature(beats, downbeats, bpm)
    return beats, downbeats, bpm, time_signature, beat_engine


def _infer_time_signature(beats: list[float], downbeats: list[float], bpm: float) -> str:
    if len(downbeats) < 2 or len(beats) < 4:
        return "4/4"

    import numpy as np

    beats_np = np.asarray(beats, dtype=np.float64)
    counts: list[int] = []
    for i in range(len(downbeats) - 1):
        d0 = downbeats[i]
        d1 = downbeats[i + 1]
        if d1 <= d0:
            continue
        # Count beats in [d0 - tol, d1 - tol)
        tol = 0.07
        n_in_bar = int(np.sum((beats_np >= d0 - tol) & (beats_np < d1 - tol)))
        if 2 <= n_in_bar <= 12:
            counts.append(n_in_bar)

    if not counts:
        return "4/4"

    most_common, freq = Counter(counts).most_common(1)[0]
    if most_common == 3:
        return "3/4"
    if most_common == 6:
        return "6/8"
    if most_common == 2:
        return "2/4"
    if most_common == 5:
        return "5/4"
    if most_common == 7:
        return "7/8"
    if most_common == 4:
        return "4/4"
    # Rare bar count fallback
    return f"{most_common}/4" if most_common <= 6 else "4/4"


def _fallback_chroma_frame_probs(
    audio_path: Path,
) -> tuple[np.ndarray, np.ndarray, list[str], float]:
    """
    Resilient high-resolution chroma + extended-chord template Viterbi/HMM decoder.
    Used ONLY if pretrained BTC weights cannot be loaded.
    """
    import librosa
    import numpy as np

    wav, sr = librosa.load(str(audio_path), sr=22050, mono=True)
    duration_sec = len(wav) / float(sr) if len(wav) > 0 else 0.0
    if len(wav) == 0:
        return np.zeros((0,)), np.zeros((0, 1)), ["N"], 0.0

    hop = 2048
    chroma = librosa.feature.chroma_cqt(y=wav, sr=sr, hop_length=hop, bins_per_octave=36)
    chroma = chroma / (np.linalg.norm(chroma, axis=0, keepdims=True) + 1e-6)  # [12, T]
    n_frames = chroma.shape[1]

    # Build normalized chord templates (12 roots * 14 qualities + N)
    labels: list[str] = []
    templates: list[np.ndarray] = []
    for root_idx, root_name in enumerate(NOTE_NAMES_SHARP):
        for qual_label, intervals in _CHORD_TEMPLATES_SPEC:
            vec = np.zeros(12, dtype=np.float32)
            for k, interval in enumerate(intervals):
                vec[(root_idx + interval) % 12] = 1.0 if k == 0 else (0.85 if k < 3 else 0.65)
            # Slight complexity regularization so triads win unless 7th/extension is clear
            vec = vec / (np.linalg.norm(vec) + 1e-6)
            penalty = 1.0 if qual_label in ("", "m") else 0.94
            templates.append(vec * penalty)
            labels.append(f"{root_name}{qual_label}")

    # No-chord template (low energy)
    labels.append("N")
    n_classes = len(labels)
    template_mat = np.stack(templates, axis=0)  # [168, 12]

    rms = librosa.feature.rms(y=wav, frame_length=4096, hop_length=hop)[0]
    if len(rms) < n_frames:
        rms = np.pad(rms, (0, n_frames - len(rms)))
    else:
        rms = rms[:n_frames]
    rms_thresh = float(np.percentile(rms, 8)) * 0.6 + 1e-4

    scores = np.zeros((n_frames, n_classes), dtype=np.float32)
    scores[:, :168] = (template_mat @ chroma).T
    scores[:, 168] = np.where(rms < rms_thresh, 0.95, 0.15)

    # Softmax into pseudo-probabilities
    scaled = (scores - np.max(scores, axis=1, keepdims=True)) * 12.0
    exp_s = np.exp(scaled)
    probs = exp_s / (np.sum(exp_s, axis=1, keepdims=True) + 1e-9)

    # Simple Viterbi self-transition smoothing across frames
    stay_prob = 0.88
    trans_log_stay = np.log(stay_prob)
    trans_log_switch = np.log((1.0 - stay_prob) / max(1, n_classes - 1))
    log_emit = np.log(probs + 1e-9)

    dp = np.zeros_like(log_emit)
    back = np.zeros((n_frames, n_classes), dtype=np.int32)
    dp[0] = log_emit[0]
    for t in range(1, n_frames):
        prev_best_idx = int(np.argmax(dp[t - 1]))
        prev_best_val = dp[t - 1, prev_best_idx]
        switch_score = prev_best_val + trans_log_switch
        stay_scores = dp[t - 1] + trans_log_stay
        use_stay = stay_scores >= switch_score
        dp[t] = np.where(use_stay, stay_scores, switch_score) + log_emit[t]
        back[t] = np.where(use_stay, np.arange(n_classes), prev_best_idx)

    path = np.zeros(n_frames, dtype=np.int32)
    path[-1] = int(np.argmax(dp[-1]))
    for t in range(n_frames - 2, -1, -1):
        path[t] = back[t + 1, path[t + 1]]

    # Blend Viterbi path cleanly back into frame probabilities
    smoothed_probs = probs * 0.35
    smoothed_probs[np.arange(n_frames), path] += 0.65

    frame_times = librosa.frames_to_time(np.arange(n_frames), sr=sr, hop_length=hop)
    return frame_times.astype(np.float32), smoothed_probs.astype(np.float32), labels, duration_sec


def _assign_bars_and_beats(
    beats: list[float],
    downbeats: list[float],
    time_signature: str,
    duration_sec: float,
) -> list[tuple[int, int, float, float]]:
    """
    Build contiguous (bar, beat, start_time, end_time) slots aligned to detected downbeats.
    """
    import numpy as np
    try:
        beats_per_bar = max(2, int(time_signature.split("/")[0]))
    except Exception:
        beats_per_bar = 4

    if not beats:
        # Synthetic 120 BPM fallback if no beats were found
        step = 0.5
        total = max(step, duration_sec)
        beats = [round(t, 4) for t in np.arange(0.0, total, step)]

    downbeats_np = np.asarray(downbeats, dtype=np.float64) if downbeats else np.array([], dtype=np.float64)

    slots: list[tuple[int, int, float, float]] = []
    bar_num = 1
    beat_in_bar = 1
    seen_first_downbeat = False

    for i, start_t in enumerate(beats):
        end_t = beats[i + 1] if i + 1 < len(beats) else max(start_t + 0.25, duration_sec)
        if end_t <= start_t:
            continue

        is_downbeat = False
        if len(downbeats_np) > 0:
            dist = float(np.min(np.abs(downbeats_np - start_t)))
            is_downbeat = dist <= 0.08

        if is_downbeat:
            if seen_first_downbeat:
                bar_num += 1
            seen_first_downbeat = True
            beat_in_bar = 1
        else:
            if i > 0:
                beat_in_bar += 1
                if beat_in_bar > beats_per_bar:
                    bar_num += 1
                    beat_in_bar = 1

        slots.append((bar_num, beat_in_bar, round(float(start_t), 4), round(float(end_t), 4)))

    # Guarantee strictly contiguous [start_time, end_time) boundaries with zero rounding gaps
    for idx in range(len(slots) - 1):
        b, bt, s, _ = slots[idx]
        next_start = slots[idx + 1][2]
        slots[idx] = (b, bt, s, next_start)

    return slots


def _estimate_local_key_prior_per_beat(
    beat_probs: np.ndarray,
    labels: list[str],
    window_beats: int = 32,
) -> np.ndarray:
    """
    Compute a gentle, modulation-safe local diatonic compatibility bonus `[N_beats, C]`
    directly from beat-pooled chord probabilities (100% audio-only).

    Provides a mild log-likelihood nudge (+0.14 for diatonic triads/7ths, +0.06 for
    secondary dominants/borrowed chords) so ambiguous noisy frames settle cleanly
    on harmonically coherent chords without suppressing genuine modulations or jazz extensions.
    """
    import numpy as np

    n_beats, n_classes = beat_probs.shape
    prior = np.zeros((n_beats, n_classes), dtype=np.float64)
    if n_beats == 0 or n_classes == 0:
        return prior

    # Precompute root pitch-class & quality bucket for each class label
    class_roots = np.full(n_classes, -1, dtype=np.int32)
    class_buckets: list[str] = ["none"] * n_classes
    class_pc_mat = np.zeros((n_classes, 12), dtype=np.float64)
    for c_idx, lbl in enumerate(labels):
        r_pc, bucket, pc_vec = _chord_to_pc_and_role(lbl)
        if r_pc is not None:
            class_roots[c_idx] = r_pc
            class_buckets[c_idx] = bucket
            class_pc_mat[c_idx] = pc_vec

    # Beat-level expected pitch-class histogram [N_beats, 12]
    beat_pc = beat_probs.astype(np.float64) @ class_pc_mat
    blend_major, blend_minor = _get_key_profiles()
    profiles = np.zeros((24, 12), dtype=np.float64)
    for tonic in range(12):
        mp = np.roll(blend_major, tonic)
        mp = mp - np.mean(mp)
        profiles[tonic] = mp / (np.linalg.norm(mp) + 1e-9)
        mnp = np.roll(blend_minor, tonic)
        mnp = mnp - np.mean(mnp)
        profiles[12 + tonic] = mnp / (np.linalg.norm(mnp) + 1e-9)

    # Precompute diatonic compatibility bonus [24_keys, n_classes]
    key_class_bonus = np.zeros((24, n_classes), dtype=np.float64)
    for c_idx in range(n_classes):
        r_pc = int(class_roots[c_idx])
        if r_pc < 0:
            continue
        bkt = class_buckets[c_idx]
        # Major keys 0..11
        for tonic in range(12):
            deg = (r_pc - tonic) % 12
            if (deg in (0, 5, 7) and bkt in ("maj", "dom", "sus")) or (
                deg in (2, 4, 9) and bkt == "min"
            ) or (deg == 11 and bkt == "dim"):
                key_class_bonus[tonic, c_idx] = 0.14
            elif deg in (2, 4, 9) and bkt in ("dom", "maj"):  # Secondary dominants (V/V, V/vi, V/ii)
                key_class_bonus[tonic, c_idx] = 0.06
            elif deg in (5, 10, 8) and bkt in ("min", "maj"):  # Modal interchange (iv, bVII, bVI)
                key_class_bonus[tonic, c_idx] = 0.05
        # Minor keys 12..23
        for tonic in range(12):
            deg = (r_pc - tonic) % 12
            k_i = 12 + tonic
            if (deg in (0, 5) and bkt == "min") or (
                deg == 7 and bkt in ("maj", "dom", "min", "sus")
            ) or (deg in (3, 8, 10) and bkt in ("maj", "dom")) or (deg == 2 and bkt == "dim"):
                key_class_bonus[k_i, c_idx] = 0.14
            elif deg in (0, 5) and bkt in ("maj", "dom"):
                key_class_bonus[k_i, c_idx] = 0.05

    # Sliding cumulative window sum of beat pitch-class profiles (fast O(N))
    half = max(8, window_beats // 2)
    csum = np.vstack([np.zeros((1, 12), dtype=np.float64), np.cumsum(beat_pc, axis=0)])
    for i in range(n_beats):
        lo = max(0, i - half)
        hi = min(n_beats, i + half + 1)
        win_vec = csum[hi] - csum[lo]
        if float(np.sum(win_vec)) <= 1e-6:
            continue
        centered = win_vec - np.mean(win_vec)
        norm = float(np.linalg.norm(centered))
        if norm <= 1e-9:
            continue
        corrs = profiles @ (centered / norm)
        best_key = int(np.argmax(corrs))
        if corrs[best_key] >= 0.35:
            prior[i] = key_class_bonus[best_key]

    return prior


def _quantize_chords_to_beats(
    frame_times: np.ndarray,
    frame_probs: np.ndarray,
    labels: list[str],
    beats: list[float],
    downbeats: list[float],
    time_signature: str,
    duration_sec: float,
) -> list[ChordSegmentResponse]:
    """
    Align frame-level chord predictions onto the detected beat & downbeat grid using:
    1. Transient-trimmed per-beat probability pooling (avoiding attack/release bleed).
    2. Modulation-safe local diatonic key compatibility prior (100% audio-only).
    3. Metric-position-aware musical Viterbi HMM decoding (favoring chord changes on
       downbeats and strong mid-bar beats while eliminating 1-beat phantom glitches,
       yet preserving genuine passing chords, 7ths/extensions, and key modulations).
    """
    import numpy as np

    slots = _assign_bars_and_beats(beats, downbeats, time_signature, duration_sec)
    if not slots or len(frame_times) == 0:
        return []

    n_beats = len(slots)
    n_classes = len(labels)
    x_idx = labels.index("X") if "X" in labels else -1

    try:
        beats_per_bar = max(2, int(time_signature.split("/")[0]))
    except Exception:
        beats_per_bar = 4

    # 1. Transient-trimmed beat probability pooling [N_beats, C]
    beat_probs = np.zeros((n_beats, n_classes), dtype=np.float64)
    for i, (_, _, start_t, end_t) in enumerate(slots):
        span = max(0.0, end_t - start_t)
        pad_l = min(0.035, span * 0.06)
        pad_r = min(0.025, span * 0.04)
        a = start_t + pad_l
        b = max(a + 0.02, end_t - pad_r)

        mask = (frame_times >= a) & (frame_times < b)
        if not np.any(mask):
            mask = (frame_times >= start_t) & (frame_times < end_t)
        if not np.any(mask):
            nearest = int(np.argmin(np.abs(frame_times - 0.5 * (start_t + end_t))))
            pooled = frame_probs[nearest].astype(np.float64)
        else:
            pooled = np.mean(frame_probs[mask], axis=0, dtype=np.float64)

        # Suppress unknown class 'X' so clean musical chords or 'N' are always chosen
        if x_idx >= 0 and pooled[x_idx] > 0.0:
            pooled = pooled.copy()
            pooled[x_idx] = 0.0
            s_p = float(np.sum(pooled))
            if s_p > 1e-8:
                pooled /= s_p
            elif "N" in labels:
                pooled[labels.index("N")] = 1.0

        beat_probs[i] = pooled

    # 2. Gentle modulation-safe local key compatibility prior (audio-only)
    key_prior = _estimate_local_key_prior_per_beat(beat_probs, labels, window_beats=max(24, beats_per_bar * 8))
    log_emit = np.log(np.clip(beat_probs, 1e-6, 1.0)) + key_prior

    # 3. Metric-position-aware Viterbi HMM decoding across beats
    # Staying on the current chord has 0.0 transition penalty; switching costs less on
    # downbeats (beat 1) and strong half-bar beats (beat 3 in 4/4, beat 4 in 6/8)
    # than on weak offbeats (beat 2 / beat 4).
    strong_mid_beat = 3 if beats_per_bar == 4 else (4 if beats_per_bar == 6 else -1)

    dp = np.zeros((n_beats, n_classes), dtype=np.float64)
    back = np.zeros((n_beats, n_classes), dtype=np.int32)
    dp[0] = log_emit[0]

    for t in range(1, n_beats):
        beat_num = slots[t][1]
        if beat_num == 1:
            switch_pen = -0.58  # Downbeat: natural harmonic change point
        elif beat_num == strong_mid_beat:
            switch_pen = -0.92  # Half-bar strong beat (e.g. beat 3 in 4/4)
        else:
            switch_pen = -1.42  # Weak beat: require clear acoustic confidence to switch

        prev_best_idx = int(np.argmax(dp[t - 1]))
        prev_best_val = float(dp[t - 1, prev_best_idx])
        switch_val = prev_best_val + switch_pen

        stay_scores = dp[t - 1]
        use_stay = stay_scores >= switch_val
        dp[t] = np.where(use_stay, stay_scores, switch_val) + log_emit[t]
        back[t] = np.where(use_stay, np.arange(n_classes, dtype=np.int32), prev_best_idx)

    path = np.zeros(n_beats, dtype=np.int32)
    path[-1] = int(np.argmax(dp[-1]))
    for t in range(n_beats - 2, -1, -1):
        path[t] = back[t + 1, path[t + 1]]

    smoothed = [labels[int(c_idx)] for c_idx in path]

    # Final safety pass: eliminate any stray 1-beat non-downbeat sandwich glitch
    for i in range(1, len(smoothed) - 1):
        if smoothed[i - 1] == smoothed[i + 1] and smoothed[i] != smoothed[i - 1]:
            if slots[i][1] != 1 or smoothed[i] == "N":
                smoothed[i] = smoothed[i - 1]

    return [
        ChordSegmentResponse(
            bar=bar,
            beat=beat,
            start_time=start_t,
            end_time=end_t,
            chord=chord,
        )
        for (bar, beat, start_t, end_t), chord in zip(slots, smoothed)
    ]


_FLAT_SPELLING_KEYS = {
    "F Major", "Bb Major", "Eb Major", "Ab Major", "Db Major", "Gb Major",
    "D Minor", "G Minor", "C Minor", "F Minor", "Bb Minor", "Eb Minor",
}
_SHARP_SPELLING_KEYS = {
    "G Major", "D Major", "A Major", "E Major", "B Major", "F# Major",
    "E Minor", "B Minor", "F# Minor", "C# Minor", "G# Minor",
}
# Natural pop/jazz spelling for neutral C Major / A Minor (prefers Bb & Eb over A# & D#, keeps F#, C#, G#)
_NEUTRAL_KEY_NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"]


# Musically accurate chord-tone bass spelling relative to chord root spelling
# Prevents enharmonically awkward intervals like `D/Gb` (must be `D/F#`), `A/Db` (`A/C#`),
# `E/Ab` (`E/G#`), `B/Eb` (`B/D#`), or `Gm/A#` (`Gm/Bb`) regardless of parent key!
_MAJOR_THIRD_SPELLINGS: dict[str, str] = {
    "C": "E", "C#": "F", "Db": "F", "D": "F#", "D#": "G", "Eb": "G",
    "E": "G#", "F": "A", "F#": "A#", "Gb": "Bb", "G": "B", "G#": "C",
    "Ab": "C", "A": "C#", "A#": "D", "Bb": "D", "B": "D#",
}
_MINOR_THIRD_SPELLINGS: dict[str, str] = {
    "C": "Eb", "C#": "E", "Db": "E", "D": "F", "D#": "F#", "Eb": "Gb",
    "E": "G", "F": "Ab", "F#": "A", "Gb": "A", "G": "Bb", "G#": "B",
    "Ab": "B", "A": "C", "A#": "C#", "Bb": "Db", "B": "D",
}
_PERFECT_FIFTH_SPELLINGS: dict[str, str] = {
    "C": "G", "C#": "G#", "Db": "Ab", "D": "A", "D#": "A#", "Eb": "Bb",
    "E": "B", "F": "C", "F#": "C#", "Gb": "Db", "G": "D", "G#": "D#",
    "Ab": "Eb", "A": "E", "A#": "F", "Bb": "F", "B": "F#",
}


def _respell_chord_symbol_for_key(symbol: str, key_name: str) -> str:
    """Respell chord root and optional `/Bass` slash note cleanly for `key_name`."""
    clean = (symbol or "").strip()
    if not clean or clean in ("N", "X", "-"):
        return clean

    if key_name in _FLAT_SPELLING_KEYS:
        table = NOTE_NAMES_FLAT
    elif key_name in _SHARP_SPELLING_KEYS:
        table = NOTE_NAMES_SHARP
    else:
        table = _NEUTRAL_KEY_NOTE_NAMES

    slash_parts = clean.split("/", 1)
    base = slash_parts[0]
    bass_raw = slash_parts[1].strip() if len(slash_parts) > 1 else None

    root_str = base[:2] if len(base) >= 2 and base[1] in ("#", "b") else base[:1]
    qual = base[len(root_str) :]
    root_pc = _NOTE_TO_PC.get(root_str)
    if root_pc is None:
        return clean

    spelled_root = table[root_pc]
    spelled_base = f"{spelled_root}{qual}"
    if bass_raw:
        bass_pc = _NOTE_TO_PC.get(bass_raw)
        if bass_pc is not None:
            interval = (bass_pc - root_pc) % 12
            q_low = qual.lower()
            is_minor_qual = q_low.startswith("m") and not q_low.startswith("maj")
            if interval == 4 and not is_minor_qual and spelled_root in _MAJOR_THIRD_SPELLINGS:
                spelled_bass = _MAJOR_THIRD_SPELLINGS[spelled_root]
            elif interval == 3 and (is_minor_qual or q_low.startswith("dim")) and spelled_root in _MINOR_THIRD_SPELLINGS:
                spelled_bass = _MINOR_THIRD_SPELLINGS[spelled_root]
            elif interval == 7 and not q_low.startswith("dim") and not q_low.startswith("aug") and spelled_root in _PERFECT_FIFTH_SPELLINGS:
                spelled_bass = _PERFECT_FIFTH_SPELLINGS[spelled_root]
            else:
                spelled_bass = table[bass_pc]
            return f"{spelled_base}/{spelled_bass}"
        return f"{spelled_base}/{bass_raw}"
    return spelled_base


def respell_chords_for_key_segments(
    chords: list[ChordSegmentResponse],
    key_segments: list[KeySegmentResponse],
    fallback_key: str = "C Major",
) -> list[ChordSegmentResponse]:
    """
    Apply key-consistent enharmonic spelling to every chord root and slash bass note
    (e.g., `Bb`, `Eb`, `Gm`, `Bb/D` in F/Eb/Bb Major; `F#m`, `C#m`, `D/F#` in A/D/E Major),
    adapting automatically across mid-song key modulations.
    """
    if not chords:
        return chords

    def _key_for_bar(bar_num: int, t_mid: float) -> str:
        for ks in key_segments:
            if ks.start_bar <= bar_num <= ks.end_bar:
                return ks.key
        for ks in key_segments:
            if ks.start_time - 0.05 <= t_mid <= ks.end_time + 0.05:
                return ks.key
        return key_segments[0].key if key_segments else fallback_key

    return [
        ChordSegmentResponse(
            bar=seg.bar,
            beat=seg.beat,
            start_time=seg.start_time,
            end_time=seg.end_time,
            chord=_respell_chord_symbol_for_key(
                seg.chord,
                _key_for_bar(seg.bar, 0.5 * (seg.start_time + seg.end_time)),
            ),
        )
        for seg in chords
    ]


def estimate_key_from_chords(chords: list[ChordSegmentResponse]) -> str:
    """Estimate overall musical key (e.g. 'Eb Major', 'A Minor') from weighted chord progression."""
    import numpy as np

    pc_weights = np.zeros(12, dtype=np.float64)
    total_dur = 0.0

    for seg in chords:
        symbol = seg.chord.strip()
        if not symbol or symbol in ("N", "X"):
            continue
        dur = max(0.05, seg.end_time - seg.start_time)

        # Parse root + quality
        root = symbol[:2] if len(symbol) >= 2 and symbol[1] in ("#", "b") else symbol[:1]
        qual = symbol[len(root) :]
        root_pc = _NOTE_TO_PC.get(root)
        if root_pc is None:
            continue

        # Weight chord tones strongly (root > 3rd > 5th > 7th)
        pc_weights[root_pc] += dur * 2.0
        if qual.startswith("m") and not qual.startswith("maj"):
            pc_weights[(root_pc + 3) % 12] += dur * 1.4
            if "b5" in qual or "dim" in qual:
                pc_weights[(root_pc + 6) % 12] += dur * 0.8
            else:
                pc_weights[(root_pc + 7) % 12] += dur * 1.0
        elif qual.startswith("dim"):
            pc_weights[(root_pc + 3) % 12] += dur * 1.2
            pc_weights[(root_pc + 6) % 12] += dur * 0.9
        elif qual.startswith("aug"):
            pc_weights[(root_pc + 4) % 12] += dur * 1.2
            pc_weights[(root_pc + 8) % 12] += dur * 0.9
        elif qual.startswith("sus2"):
            pc_weights[(root_pc + 2) % 12] += dur * 1.0
            pc_weights[(root_pc + 7) % 12] += dur * 1.0
        elif qual.startswith("sus4"):
            pc_weights[(root_pc + 5) % 12] += dur * 1.0
            pc_weights[(root_pc + 7) % 12] += dur * 1.0
        else:
            pc_weights[(root_pc + 4) % 12] += dur * 1.4
            pc_weights[(root_pc + 7) % 12] += dur * 1.0

        total_dur += dur

    if total_dur <= 0.0 or np.sum(pc_weights) <= 0.0:
        return "Unknown Key"

    blend_major, blend_minor = _get_key_profiles()
    best_score = -1e9
    best_pc = 0
    best_mode = "Major"

    for tonic in range(12):
        rotated = np.roll(pc_weights, -tonic)
        maj_corr = float(np.corrcoef(rotated, blend_major)[0, 1])
        min_corr = float(np.corrcoef(rotated, blend_minor)[0, 1])
        if np.isfinite(maj_corr) and maj_corr > best_score:
            best_score = maj_corr
            best_pc = tonic
            best_mode = "Major"
        if np.isfinite(min_corr) and min_corr > best_score:
            best_score = min_corr
            best_pc = tonic
            best_mode = "Minor"

    return _format_key_name(best_pc, best_mode)


def _format_key_name(tonic_pc: int, mode: str) -> str:
    note_name = (
        NOTE_NAMES_FLAT[tonic_pc]
        if (mode == "Major" and tonic_pc in _FLAT_KEY_INDICES)
        or (mode == "Minor" and tonic_pc in {3, 5, 8, 10})
        else NOTE_NAMES_SHARP[tonic_pc]
    )
    return f"{note_name} {mode}"


def _chord_to_pc_and_role(symbol: str) -> tuple[Optional[int], str, np.ndarray]:
    """Return `(root_pc, quality_bucket, 12-dim pitch-class weight vector)` for a chord symbol."""
    import numpy as np

    vec = np.zeros(12, dtype=np.float64)
    clean = symbol.strip()
    if not clean or clean in ("N", "X", "-"):
        return None, "none", vec

    slash_parts = clean.split("/", 1)
    base = slash_parts[0]
    bass_str = slash_parts[1] if len(slash_parts) > 1 else None

    root = base[:2] if len(base) >= 2 and base[1] in ("#", "b") else base[:1]
    qual = base[len(root) :]
    root_pc = _NOTE_TO_PC.get(root)
    if root_pc is None:
        return None, "none", vec

    vec[root_pc] += 2.0
    q_low = qual.lower()
    if q_low.startswith("m") and not q_low.startswith("maj"):
        bucket = "min"
        vec[(root_pc + 3) % 12] += 1.4
        if "b5" in q_low or "dim" in q_low:
            bucket = "dim"
            vec[(root_pc + 6) % 12] += 0.9
        else:
            vec[(root_pc + 7) % 12] += 1.0
        if "7" in q_low or "9" in q_low or "11" in q_low:
            vec[(root_pc + 10) % 12] += 0.65
    elif q_low.startswith("dim"):
        bucket = "dim"
        vec[(root_pc + 3) % 12] += 1.2
        vec[(root_pc + 6) % 12] += 0.95
    elif q_low.startswith("aug"):
        bucket = "aug"
        vec[(root_pc + 4) % 12] += 1.2
        vec[(root_pc + 8) % 12] += 0.9
    elif q_low.startswith("sus2"):
        bucket = "sus"
        vec[(root_pc + 2) % 12] += 1.0
        vec[(root_pc + 7) % 12] += 1.0
    elif q_low.startswith("sus4") or q_low.startswith("7sus4"):
        bucket = "sus"
        vec[(root_pc + 5) % 12] += 1.0
        vec[(root_pc + 7) % 12] += 1.0
        if "7" in q_low:
            vec[(root_pc + 10) % 12] += 0.6
    else:
        bucket = "dom" if (q_low.startswith("7") or q_low.startswith("9") or q_low.startswith("11") or q_low.startswith("13")) else "maj"
        vec[(root_pc + 4) % 12] += 1.4
        vec[(root_pc + 7) % 12] += 1.0
        if q_low.startswith("maj"):
            vec[(root_pc + 11) % 12] += 0.65
        elif bucket == "dom":
            vec[(root_pc + 10) % 12] += 0.7

    if bass_str:
        bass_pc = _NOTE_TO_PC.get(bass_str.strip())
        if bass_pc is not None:
            vec[bass_pc] += 0.55

    return root_pc, bucket, vec


def _compute_beat_chroma_fast(
    audio_path: Path,
    chords: list[ChordSegmentResponse],
) -> Optional[np.ndarray]:
    """Extract lightweight beat-averaged harmonic CQT chroma `[N, 12]` for key modulation analysis."""
    if not chords or not audio_path.exists():
        return None
    try:
        import librosa
        import numpy as np

        sr = 22050
        hop = 1024
        wav, _ = librosa.load(str(audio_path), sr=sr, mono=True)
        if len(wav) == 0:
            return None
        chroma = librosa.feature.chroma_cqt(
            y=wav,
            sr=sr,
            hop_length=hop,
            fmin=librosa.note_to_hz("C2"),
            n_octaves=5,
            bins_per_octave=24,
            norm=None,
        )
        times = librosa.frames_to_time(np.arange(chroma.shape[1]), sr=sr, hop_length=hop)
        out = np.zeros((len(chords), 12), dtype=np.float64)
        for i, seg in enumerate(chords):
            i0 = int(np.searchsorted(times, seg.start_time, side="left"))
            i1 = int(np.searchsorted(times, seg.end_time, side="right"))
            if i1 <= i0:
                i0 = min(i0, chroma.shape[1] - 1)
                i1 = i0 + 1
            vec = np.mean(chroma[:, i0:i1], axis=1)
            mx = float(np.max(vec))
            if mx > 1e-6:
                out[i] = vec / mx
        return out
    except Exception as exc:
        logger.debug("Fast CQT chroma skipped for modulation detection: %s", exc)
        return None


def _key_state_name(state_idx: int) -> str:
    tonic = state_idx % 12
    mode = "Major" if state_idx < 12 else "Minor"
    return _format_key_name(tonic, mode)


def _diatonic_functional_bonus(root_pc: int, bucket: str) -> np.ndarray:
    """Return 24-state functional harmonic gravity vector for a chord `(root_pc, bucket)`."""
    import numpy as np

    bonus = np.zeros(24, dtype=np.float64)
    # Major keys (states 0..11)
    for tonic in range(12):
        deg = (root_pc - tonic) % 12
        if deg == 0 and bucket in ("maj", "sus"):
            bonus[tonic] += 0.48  # Tonic I
        elif deg == 7 and bucket in ("maj", "dom", "sus"):
            bonus[tonic] += 0.34  # Dominant V / V7
        elif deg == 5 and bucket in ("maj", "sus"):
            bonus[tonic] += 0.24  # Subdominant IV
        elif deg == 9 and bucket == "min":
            bonus[tonic] += 0.14  # vi
        elif deg == 2 and bucket == "min":
            bonus[tonic] += 0.14  # ii
        elif deg == 4 and bucket == "min":
            bonus[tonic] += 0.10  # iii
        elif deg == 11 and bucket == "dim":
            bonus[tonic] += 0.12  # vii°

    # Minor keys (states 12..23)
    for tonic in range(12):
        deg = (root_pc - tonic) % 12
        idx = 12 + tonic
        if deg == 0 and bucket == "min":
            bonus[idx] += 0.48  # Tonic i
        elif deg == 7 and bucket in ("maj", "dom", "min"):
            bonus[idx] += 0.34 if bucket in ("maj", "dom") else 0.18  # V / V7 (harmonic minor) or v
        elif deg == 5 and bucket == "min":
            bonus[idx] += 0.24  # Subdominant iv
        elif deg == 8 and bucket == "maj":
            bonus[idx] += 0.16  # bVI
        elif deg == 10 and bucket in ("maj", "dom"):
            bonus[idx] += 0.16  # bVII
        elif deg == 3 and bucket == "maj":
            bonus[idx] += 0.12  # bIII
        elif deg == 2 and bucket == "dim":
            bonus[idx] += 0.14  # ii° / m7b5

    return bonus


def detect_key_and_modulations(
    chords: list[ChordSegmentResponse],
    audio_path: Optional[Path] = None,
    beat_chroma: Optional[np.ndarray] = None,
    min_segment_bars: int = 4,
) -> tuple[str, list[KeySegmentResponse]]:
    """
    Sliding-window + Viterbi HMM key & modulation detector over bar-level chord
    progressions and harmonic CQT chroma.

    - Brief 1–3 bar passing/borrowed chords will NOT cause key jitter.
    - Genuine key changes lasting 4+ bars transition cleanly at the bar boundary.
    - Returns `(primary_key, key_segments)`.
    """
    import numpy as np

    if not chords:
        return "Unknown Key", []

    if beat_chroma is None and audio_path is not None:
        beat_chroma = _compute_beat_chroma_fast(audio_path, chords)

    # Group beats cleanly by bar number preserving chronological bar order
    bar_order: list[int] = []
    bar_beats: dict[int, list[int]] = {}
    for idx, seg in enumerate(chords):
        if seg.bar not in bar_beats:
            bar_order.append(seg.bar)
            bar_beats[seg.bar] = []
        bar_beats[seg.bar].append(idx)

    n_bars = len(bar_order)
    if n_bars == 0:
        return "Unknown Key", []

    bar_pc = np.zeros((n_bars, 12), dtype=np.float64)
    bar_func = np.zeros((n_bars, 24), dtype=np.float64)
    bar_has_harmony = np.zeros(n_bars, dtype=bool)
    bar_times: list[tuple[float, float]] = []

    for m, bar_num in enumerate(bar_order):
        indices = bar_beats[bar_num]
        start_t = chords[indices[0]].start_time
        end_t = chords[indices[-1]].end_time
        bar_times.append((start_t, end_t))

        chord_vec = np.zeros(12, dtype=np.float64)
        func_vec = np.zeros(24, dtype=np.float64)
        chroma_vec = np.zeros(12, dtype=np.float64)
        total_dur = 0.0
        chord_dur = 0.0

        for b_idx in indices:
            seg = chords[b_idx]
            dur = max(0.05, seg.end_time - seg.start_time)
            total_dur += dur
            root_pc, bucket, pc_w = _chord_to_pc_and_role(seg.chord)
            if root_pc is not None:
                chord_vec += pc_w * dur
                func_vec += _diatonic_functional_bonus(root_pc, bucket) * dur
                chord_dur += dur
            if beat_chroma is not None and b_idx < len(beat_chroma):
                chroma_vec += beat_chroma[b_idx] * dur

        if chord_dur > 0:
            bar_has_harmony[m] = True
            c_norm = chord_vec / (np.linalg.norm(chord_vec) + 1e-9)
            if beat_chroma is not None and np.linalg.norm(chroma_vec) > 1e-6:
                ch_norm = chroma_vec / (np.linalg.norm(chroma_vec) + 1e-9)
                bar_pc[m] = 0.68 * c_norm + 0.32 * ch_norm
            else:
                bar_pc[m] = c_norm
            bar_func[m] = func_vec / chord_dur
        elif beat_chroma is not None and np.linalg.norm(chroma_vec) > 1e-6:
            bar_pc[m] = chroma_vec / (np.linalg.norm(chroma_vec) + 1e-9)

    if not np.any(bar_has_harmony):
        return "Unknown Key", []

    # Precompute 24 z-normalized key profile vectors (12 Major + 12 Minor)
    blend_major, blend_minor = _get_key_profiles()
    profiles = np.zeros((24, 12), dtype=np.float64)
    for tonic in range(12):
        maj_p = np.roll(blend_major, tonic)
        min_p = np.roll(blend_minor, tonic)
        maj_p = maj_p - np.mean(maj_p)
        min_p = min_p - np.mean(min_p)
        profiles[tonic] = maj_p / (np.linalg.norm(maj_p) + 1e-9)
        profiles[12 + tonic] = min_p / (np.linalg.norm(min_p) + 1e-9)

    # 5-bar centered Gaussian sliding window emissions [M, 24]
    win_offsets = (-2, -1, 0, 1, 2)
    win_weights = (0.50, 0.85, 1.00, 0.85, 0.50)
    emissions = np.zeros((n_bars, 24), dtype=np.float64)

    for m in range(n_bars):
        if not bar_has_harmony[m]:
            # Flat zero emission across silent/no-chord bars so key stays steady
            continue
        w_pc = np.zeros(12, dtype=np.float64)
        w_fn = np.zeros(24, dtype=np.float64)
        w_sum = 0.0
        for off, wt in zip(win_offsets, win_weights):
            nb = m + off
            if 0 <= nb < n_bars and bar_has_harmony[nb]:
                w_pc += wt * bar_pc[nb]
                w_fn += wt * bar_func[nb]
                w_sum += wt
        if w_sum <= 0:
            continue
        w_pc = w_pc - np.mean(w_pc)
        norm = float(np.linalg.norm(w_pc))
        corr = (profiles @ (w_pc / norm)) if norm > 1e-9 else np.zeros(24, dtype=np.float64)
        emissions[m] = corr + 0.72 * (w_fn / w_sum)

    # Build 24x24 transition penalty matrix tuned so 1-3 bar borrowed chords don't flip,
    # while genuine 4+ bar modulations switch cleanly at the bar boundary.
    trans = np.full((24, 24), -2.55, dtype=np.float64)
    for k in range(24):
        trans[k, k] = 0.0
        t_pc = k % 12
        is_maj = k < 12
        # Closely related modulations (fifth/fourth, +1/+2 semitone pop lift, parallel, relative)
        related: set[int] = set()
        if is_maj:
            related.add((t_pc + 7) % 12)        # V Major
            related.add((t_pc + 5) % 12)        # IV Major
            related.add((t_pc + 1) % 12)        # +1 st truck-driver lift
            related.add((t_pc + 2) % 12)        # +2 st lift
            related.add(12 + ((t_pc + 9) % 12)) # Relative minor
            related.add(12 + t_pc)              # Parallel minor
        else:
            related.add(12 + ((t_pc + 7) % 12))
            related.add(12 + ((t_pc + 5) % 12))
            related.add(12 + ((t_pc + 1) % 12))
            related.add(12 + ((t_pc + 2) % 12))
            related.add((t_pc + 3) % 12)        # Relative major
            related.add(t_pc)                   # Parallel major
        for r in related:
            if r != k:
                trans[k, r] = -2.10

    # Viterbi decoding across bars
    dp = np.zeros((n_bars, 24), dtype=np.float64)
    back = np.zeros((n_bars, 24), dtype=np.int32)
    dp[0] = emissions[0]

    for m in range(1, n_bars):
        # scores[prev, curr] = dp[m-1, prev] + trans[prev, curr]
        scores = dp[m - 1][:, None] + trans
        best_prev = np.argmax(scores, axis=0)
        dp[m] = scores[best_prev, np.arange(24)] + emissions[m]
        back[m] = best_prev

    path = np.zeros(n_bars, dtype=np.int32)
    path[-1] = int(np.argmax(dp[-1]))
    for m in range(n_bars - 2, -1, -1):
        path[m] = back[m + 1, path[m + 1]]

    # Group contiguous bar spans `[start_m, end_m, state]`
    def _group_spans(p: np.ndarray) -> list[list[int]]:
        spans: list[list[int]] = []
        s = 0
        for idx in range(1, len(p)):
            if p[idx] != p[s]:
                spans.append([s, idx - 1, int(p[s])])
                s = idx
        spans.append([s, len(p) - 1, int(p[s])])
        return spans

    spans = _group_spans(path)

    # Merge any short micro-segment (< min_segment_bars) into strongest neighboring key
    if n_bars >= min_segment_bars + 2:
        changed = True
        while changed and len(spans) > 1:
            changed = False
            for idx, (s, e, st) in enumerate(spans):
                if (e - s + 1) < min_segment_bars:
                    # Pick neighbor with better emission support over [s..e]
                    left_st = spans[idx - 1][2] if idx > 0 else None
                    right_st = spans[idx + 1][2] if idx + 1 < len(spans) else None
                    if left_st is not None and right_st is not None:
                        l_score = float(np.mean(emissions[s : e + 1, left_st]))
                        r_score = float(np.mean(emissions[s : e + 1, right_st]))
                        target_st = left_st if l_score >= r_score else right_st
                    else:
                        target_st = left_st if left_st is not None else right_st
                    if target_st is not None:
                        path[s : e + 1] = target_st
                        spans = _group_spans(path)
                        changed = True
                        break

    # Build final KeySegmentResponse list with normalized confidence
    key_segments: list[KeySegmentResponse] = []
    for s, e, st in spans:
        seg_em = emissions[s : e + 1]
        active_mask = bar_has_harmony[s : e + 1]
        if np.any(active_mask):
            mean_em = np.mean(seg_em[active_mask], axis=0)
            chosen_score = float(mean_em[st])
            # Exclude relative/self when measuring margin against runner-up
            other = np.delete(mean_em, st)
            runner_up = float(np.max(other)) if len(other) > 0 else 0.0
            margin = max(0.0, chosen_score - runner_up)
            confidence = round(min(0.99, max(0.45, 0.52 + margin * 1.15)), 2)
        else:
            confidence = 0.5

        key_segments.append(
            KeySegmentResponse(
                start_time=round(bar_times[s][0], 4),
                end_time=round(bar_times[e][1], 4),
                start_bar=int(bar_order[s]),
                end_bar=int(bar_order[e]),
                key=_key_state_name(st),
                confidence=confidence,
            )
        )

    primary_key = key_segments[0].key if key_segments else estimate_key_from_chords(chords)
    return primary_key, key_segments


def _parse_analysis_row_to_mode(row: sqlite3.Row, mode: str) -> SingleModeAnalysisResponse:
    row_keys = set(row.keys())
    try:
        beats = [float(x) for x in json.loads(row["beats_json"] or "[]")]
    except Exception:
        beats = []
    try:
        downbeats = [float(x) for x in json.loads(row["downbeats_json"] or "[]")]
    except Exception:
        downbeats = []
    try:
        raw_chords = json.loads(row["chords_json"] or "[]")
        chords = [ChordSegmentResponse(**item) for item in raw_chords]
    except Exception:
        chords = []
    try:
        raw_keys = json.loads(row["key_segments_json"] or "[]") if "key_segments_json" in row_keys else []
        key_segments = [KeySegmentResponse(**item) for item in raw_keys]
    except Exception:
        key_segments = []

    if not key_segments and chords and row["estimated_key"] and row["estimated_key"] != "Unknown Key":
        key_segments = [
            KeySegmentResponse(
                start_time=chords[0].start_time,
                end_time=chords[-1].end_time,
                start_bar=chords[0].bar,
                end_bar=chords[-1].bar,
                key=str(row["estimated_key"]),
                confidence=0.8,
            )
        ]

    return SingleModeAnalysisResponse(
        mode=mode,
        bpm=float(row["bpm"]) if row["bpm"] is not None else None,
        time_signature=row["time_signature"],
        estimated_key=row["estimated_key"],
        key_segments=key_segments,
        beats=beats,
        downbeats=downbeats,
        chords=chords,
        chord_engine=row["chord_engine"],
        beat_engine=row["beat_engine"],
        analysis_status=row["analysis_status"] or "idle",
        analysis_error=row["analysis_error"],
        analyzed_at=row["analyzed_at"],
    )


def get_track_analysis_db(
    track_id: str,
    requested_mode: Optional[str] = None,
) -> TrackAnalysisResponse:
    """
    Return dual-mode chord analysis (`analyses: { normal, detailed }`) alongside
    backward-compatible top-level fields populated from the selected/active mode.
    """
    with db_session() as conn:
        track_row = conn.execute(
            "SELECT active_chord_mode FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()
        mode_rows = conn.execute(
            "SELECT * FROM track_chord_analyses WHERE track_id = ?",
            (track_id,),
        ).fetchall()

        analyses: dict[str, Optional[SingleModeAnalysisResponse]] = {
            "normal": None,
            "detailed": None,
        }
        for mrow in mode_rows:
            m = "detailed" if str(mrow["mode"]).lower() == "detailed" else "normal"
            analyses[m] = _parse_analysis_row_to_mode(mrow, m)

        # Fallback read from legacy single-mode table if no dual-mode row exists yet
        if analyses["normal"] is None and analyses["detailed"] is None:
            legacy = conn.execute(
                "SELECT * FROM track_analysis WHERE track_id = ?",
                (track_id,),
            ).fetchone()
            if legacy is not None and (legacy["analysis_status"] or "idle") != "idle":
                m = "detailed" if str(legacy["chord_mode"] or "").lower() == "detailed" else "normal"
                analyses[m] = _parse_analysis_row_to_mode(legacy, m)

    stored_mode = "normal"
    if track_row is not None and track_row["active_chord_mode"] in ("normal", "detailed"):
        stored_mode = str(track_row["active_chord_mode"])

    available_modes = [
        m
        for m in ("normal", "detailed")
        if analyses[m] is not None
        and analyses[m].analysis_status == "completed"
        and len(analyses[m].chords) > 0
    ]

    if requested_mode in ("normal", "detailed"):
        active_mode = requested_mode
    elif stored_mode in available_modes:
        active_mode = stored_mode
    elif available_modes:
        active_mode = available_modes[-1]
    elif analyses[stored_mode] is not None:
        active_mode = stored_mode
    elif analyses["detailed"] is not None:
        active_mode = "detailed"
    else:
        active_mode = "normal"

    selected = analyses.get(active_mode)
    if selected is None:
        return TrackAnalysisResponse(
            track_id=track_id,
            chord_mode=active_mode,
            analysis_status="idle",
            active_mode=active_mode,
            available_modes=available_modes,
            analyses=analyses,
        )

    return TrackAnalysisResponse(
        track_id=track_id,
        bpm=selected.bpm,
        time_signature=selected.time_signature,
        estimated_key=selected.estimated_key,
        key_segments=selected.key_segments,
        beats=selected.beats,
        downbeats=selected.downbeats,
        chords=selected.chords,
        chord_mode=active_mode,
        chord_engine=selected.chord_engine,
        beat_engine=selected.beat_engine,
        analysis_status=selected.analysis_status,
        analysis_error=selected.analysis_error,
        analyzed_at=selected.analyzed_at,
        active_mode=active_mode,
        available_modes=available_modes,
        analyses=analyses,
    )


def set_active_chord_mode_db(track_id: str, mode: str) -> None:
    normalized = "detailed" if mode == "detailed" else "normal"
    with db_session() as conn:
        conn.execute(
            "UPDATE tracks SET active_chord_mode = ? WHERE id = ?",
            (normalized, track_id),
        )


def _set_analysis_status_db(
    track_id: str,
    mode: str,
    status: str,
    error: Optional[str] = None,
) -> None:
    normalized = "detailed" if mode == "detailed" else "normal"
    with db_session() as conn:
        # Preserve existing completed chords while a re-analysis is running
        existing = conn.execute(
            "SELECT analysis_status, chords_json FROM track_chord_analyses WHERE track_id = ? AND mode = ?",
            (track_id, normalized),
        ).fetchone()
        if (
            status == "running"
            and existing is not None
            and existing["analysis_status"] == "completed"
            and existing["chords_json"]
            and existing["chords_json"] != "[]"
        ):
            conn.execute(
                "UPDATE track_chord_analyses SET analysis_error = NULL WHERE track_id = ? AND mode = ?",
                (track_id, normalized),
            )
            return

        conn.execute(
            """
            INSERT INTO track_chord_analyses (track_id, mode, analysis_status, analysis_error)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(track_id, mode) DO UPDATE SET
                analysis_status = excluded.analysis_status,
                analysis_error = excluded.analysis_error
            """,
            (track_id, normalized, status, error),
        )


def _clear_torch_cuda_cache() -> None:
    torch_mod = sys.modules.get("torch")
    if torch_mod is None:
        return
    try:
        gc.collect()
        if torch_mod.cuda.is_available():
            torch_mod.cuda.empty_cache()
    except Exception:
        pass


def _restore_or_reset_analysis_status_db(
    track_id: str,
    mode: str,
    fallback_status: str = "idle",
    error: Optional[str] = None,
) -> None:
    """Restore `'completed'` if prior chords exist, else set `fallback_status`."""
    normalized = "detailed" if mode == "detailed" else "normal"
    with db_session() as conn:
        existing = conn.execute(
            "SELECT chords_json FROM track_chord_analyses WHERE track_id = ? AND mode = ?",
            (track_id, normalized),
        ).fetchone()
        if existing is not None and existing["chords_json"] and existing["chords_json"] != "[]":
            conn.execute(
                "UPDATE track_chord_analyses SET analysis_status = 'completed', analysis_error = NULL WHERE track_id = ? AND mode = ?",
                (track_id, normalized),
            )
            return
        conn.execute(
            """
            INSERT INTO track_chord_analyses (track_id, mode, analysis_status, analysis_error)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(track_id, mode) DO UPDATE SET
                analysis_status = excluded.analysis_status,
                analysis_error = excluded.analysis_error
            """,
            (track_id, normalized, fallback_status, error),
        )


def run_chord_analysis_subprocess(
    job_id: str,
    track_id: str,
    mode: str = "normal",
    timeout_sec: Optional[float] = None,
) -> None:
    """
    Launch chord & modulation analysis in an isolated child Python subprocess
    (`app.workers.chord_worker`) with instant process-tree cancellation and a
    per-job watchdog timeout so no single track can hang or deadlock the server.
    """
    normalized_mode = "detailed" if mode == "detailed" else "normal"
    effective_timeout = (
        float(timeout_sec)
        if timeout_sec is not None
        else (480.0 if normalized_mode == "detailed" else 240.0)
    )

    check_job_canceled(job_id)

    cmd = [
        sys.executable,
        "-m",
        "app.workers.chord_worker",
        "--job",
        job_id,
        "--track",
        track_id,
        "--mode",
        normalized_mode,
    ]
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    logger.info(
        "Launching isolated chord worker subprocess for job=%s track=%s (mode=%s, timeout=%ds)",
        job_id,
        track_id,
        normalized_mode,
        int(effective_timeout),
    )

    proc = subprocess.Popen(
        cmd,
        cwd=str(BACKEND_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        start_new_session=(os.name != "nt"),
    )
    register_job_process(job_id, proc)

    tail_lines: list[str] = []

    def _drain_stdout() -> None:
        if proc.stdout is None:
            return
        try:
            for line in proc.stdout:
                clean = line.rstrip()
                if clean:
                    tail_lines.append(clean)
                    if len(tail_lines) > 25:
                        tail_lines.pop(0)
                    if "[ERROR]" in clean or "[WARNING]" in clean or "[INFO]" in clean:
                        logger.info("[chord_worker] %s", clean)
        except Exception:
            pass

    reader = threading.Thread(target=_drain_stdout, daemon=True)
    reader.start()

    start_mono = time.monotonic()
    timed_out = False
    try:
        while proc.poll() is None:
            if is_job_canceled(job_id):
                terminate_process_tree(proc)
                raise JobCanceledError("Canceled by user.")
            if (time.monotonic() - start_mono) > effective_timeout:
                timed_out = True
                logger.error(
                    "Chord worker watchdog timed out after %ds for job=%s track=%s (%s).",
                    int(effective_timeout),
                    job_id,
                    track_id,
                    normalized_mode,
                )
                terminate_process_tree(proc)
                break
            time.sleep(0.25)

        returncode = proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        terminate_process_tree(proc)
        returncode = -9
    finally:
        unregister_job_process(job_id, proc)
        reader.join(timeout=2.0)

    if is_job_canceled(job_id):
        _restore_or_reset_analysis_status_db(track_id, normalized_mode, fallback_status="idle", error=None)
        raise JobCanceledError("Canceled by user.")

    if timed_out:
        msg = (
            f"Chord analysis timed out after {int(effective_timeout // 60)} min — "
            "click Retry or try Normal (Fast) mode."
        )
        _restore_or_reset_analysis_status_db(track_id, normalized_mode, fallback_status="failed", error=msg)
        update_job(job_id, status="failed", message=msg, error_message=msg, track_id=track_id)
        raise RuntimeError(msg)

    if returncode != 0:
        with db_session() as conn:
            row = conn.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None or row["status"] not in ("completed", "failed", "canceled"):
            summary = (
                tail_lines[-1]
                if tail_lines
                else f"Chord worker exited unexpectedly (code {returncode})."
            )
            clean_summary = summary[:380]
            _restore_or_reset_analysis_status_db(
                track_id,
                normalized_mode,
                fallback_status="failed",
                error=clean_summary,
            )
            update_job(
                job_id,
                status="failed",
                message=clean_summary,
                error_message=clean_summary,
                track_id=track_id,
            )
        else:
            # Ensure track_chord_analyses never stays stuck in 'running' after a crash
            _restore_or_reset_analysis_status_db(
                track_id,
                normalized_mode,
                fallback_status="failed",
                error="Chord analysis failed — click Retry to run again.",
            )
        raise RuntimeError(f"Chord worker subprocess failed (exit code {returncode}).")


def run_chord_analysis_job(
    job_id: str,
    track_id: str,
    mode: str = "normal",
) -> None:
    """
    Background worker executing beat-synced chord & modulation detection.
    - `mode='normal'`: Fast `beat_this` + BTC 170-class + Viterbi key modulation.
    - `mode='detailed'`: Hybrid Demucs `htdemucs` harmonic/bass isolation + `beat_this`
      (on full mix) + BTC 170-class on clean harmonic mix + CQT extended chord &
      bass-stem inversion refinement + Viterbi key modulation.
    """
    import numpy as np

    configure_model_cache_env()
    normalized_mode = "detailed" if mode == "detailed" else "normal"
    check_job_canceled(job_id)
    _set_analysis_status_db(track_id, normalized_mode, "running", None)
    stem_temp_dir: Optional[Path] = None

    try:
        with db_session() as conn:
            track_row = conn.execute(
                "SELECT id, title, file_path, duration_sec FROM tracks WHERE id = ?",
                (track_id,),
            ).fetchone()
        if track_row is None:
            raise RuntimeError("Track not found in database.")

        title = str(track_row["title"])
        audio_path = resolve_storage_path(str(track_row["file_path"]))
        if not audio_path.exists():
            raise RuntimeError("Local audio file is missing on disk.")

        check_job_canceled(job_id)
        update_job(
            job_id,
            status="running",
            progress=6,
            message=f'Initializing hardware for "{title}" ({normalized_mode} mode)...',
            track_id=track_id,
        )
        device_str = _select_torch_device()

        harmonic_path: Path = audio_path
        bass_path: Optional[Path] = None
        separator_engine: Optional[str] = None

        if normalized_mode == "detailed":
            check_job_canceled(job_id)
            update_job(
                job_id,
                status="running",
                progress=12,
                message=f'Separating harmonic & bass stems for "{title}"...',
                track_id=track_id,
            )
            from app.services.detailed_chords import separate_harmonic_and_bass

            harmonic_path, bass_path, separator_engine, stem_temp_dir = separate_harmonic_and_bass(
                track_id=track_id,
                audio_path=audio_path,
                device_str=device_str,
                job_id=job_id,
            )

        check_job_canceled(job_id)
        update_job(
            job_id,
            status="running",
            progress=44 if normalized_mode == "detailed" else 16,
            message=f'Tracking beats & downbeats for "{title}"...',
            track_id=track_id,
        )

        # Always run beat_this on the original full mix so drums & transients stay razor tight
        try:
            beats, downbeats, bpm, time_signature, beat_engine = detect_beats_and_downbeats(
                audio_path,
                device_str=device_str,
            )
        except RuntimeError as exc:
            if device_str == "cuda" and "out of memory" in str(exc).lower():
                logger.warning("CUDA OOM during beat tracking; clearing VRAM and retrying on CPU.")
                _clear_torch_cuda_cache()
                beats, downbeats, bpm, time_signature, beat_engine = detect_beats_and_downbeats(
                    audio_path,
                    device_str="cpu",
                )
            else:
                raise

        check_job_canceled(job_id)
        update_job(
            job_id,
            status="running",
            progress=62 if normalized_mode == "detailed" else 50,
            message=(
                f'Detected {bpm:.0f} BPM ({time_signature}). Running detailed chord & bass analysis...'
                if normalized_mode == "detailed"
                else f'Detected {bpm:.0f} BPM ({time_signature}). Running BTC 170-class chord recognition...'
            ),
            track_id=track_id,
        )

        chord_engine = "btc_large_voca"
        try:
            import torch
            from app.services.btc_model import IDX_TO_CHORD_DISPLAY, predict_btc_frame_probs

            try:
                model, mean, std = _get_btc_bundle(device_str)
                frame_times, frame_probs, audio_duration = predict_btc_frame_probs(
                    harmonic_path,
                    model=model,
                    mean=mean,
                    std=std,
                    device=torch.device(device_str),
                )
            except RuntimeError as gpu_exc:
                if device_str == "cuda" and "out of memory" in str(gpu_exc).lower():
                    logger.warning("CUDA OOM during BTC inference; clearing VRAM and retrying on CPU.")
                    _clear_torch_cuda_cache()
                    model, mean, std = _get_btc_bundle("cpu")
                    frame_times, frame_probs, audio_duration = predict_btc_frame_probs(
                        harmonic_path,
                        model=model,
                        mean=mean,
                        std=std,
                        device=torch.device("cpu"),
                    )
                else:
                    raise
            labels = IDX_TO_CHORD_DISPLAY
        except JobCanceledError:
            raise
        except Exception as exc:
            logger.warning(
                "BTC 170-class model unavailable (%s); using chroma Viterbi fallback.",
                exc,
            )
            chord_engine = "chroma_viterbi_fallback"
            frame_times, frame_probs, labels, audio_duration = _fallback_chroma_frame_probs(
                harmonic_path
            )

        check_job_canceled(job_id)
        update_job(
            job_id,
            status="processing",
            progress=80 if normalized_mode == "detailed" else 82,
            message="Quantizing chords onto beat & bar grid...",
            track_id=track_id,
        )

        effective_duration = audio_duration or float(track_row["duration_sec"] or 0.0)
        chords = _quantize_chords_to_beats(
            frame_times=frame_times,
            frame_probs=frame_probs,
            labels=labels,
            beats=beats,
            downbeats=downbeats,
            time_signature=time_signature,
            duration_sec=effective_duration,
        )

        beat_chroma: Optional[np.ndarray] = None
        if normalized_mode == "detailed" and bass_path is not None:
            check_job_canceled(job_id)
            update_job(
                job_id,
                status="processing",
                progress=88,
                message="Running extended-chord, bass inversion & modulation analysis...",
                track_id=track_id,
            )
            from app.services.detailed_chords import refine_chords_detailed

            chords, beat_chroma = refine_chords_detailed(
                chords=chords,
                harmonic_path=harmonic_path,
                bass_path=bass_path,
            )
            if chord_engine == "btc_large_voca":
                if separator_engine == "cached_6stem_harmonic":
                    chord_engine = "hybrid_6stem_btc"
                elif separator_engine == "demucs_htdemucs":
                    chord_engine = "hybrid_demucs_btc"
                else:
                    chord_engine = "hybrid_hpss_btc"
        else:
            check_job_canceled(job_id)
            update_job(
                job_id,
                status="processing",
                progress=90,
                message="Detecting musical key & modulations...",
                track_id=track_id,
            )

        check_job_canceled(job_id)
        estimated_key, key_segments = detect_key_and_modulations(
            chords=chords,
            audio_path=harmonic_path if beat_chroma is None else None,
            beat_chroma=beat_chroma,
        )
        # Apply key-consistent enharmonic spelling (e.g. Bb/Eb in F Major, F#/C# in A Major)
        chords = respell_chords_for_key_segments(chords, key_segments, fallback_key=estimated_key)
        analyzed_at = datetime.now(timezone.utc).isoformat()

        chords_payload = [c.model_dump() for c in chords]
        key_segments_payload = [k.model_dump() for k in key_segments]
        key_segments_json = json.dumps(key_segments_payload)
        beats_json = json.dumps(beats)
        downbeats_json = json.dumps(downbeats)
        chords_json = json.dumps(chords_payload)

        # Final atomic cancellation guard: a canceled job must NEVER commit partial/stale chords
        check_job_canceled(job_id)
        with db_session() as conn:
            jrow = conn.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if jrow is not None and str(jrow["status"]) == "canceled":
                raise JobCanceledError("Canceled by user.")

            # Primary Dual-Mode persistence (strictly scoped to `(track_id, normalized_mode)`)
            conn.execute(
                """
                INSERT INTO track_chord_analyses (
                    track_id, mode, bpm, time_signature, estimated_key, key_segments_json,
                    beats_json, downbeats_json, chords_json,
                    chord_engine, beat_engine,
                    analysis_status, analysis_error, analyzed_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', NULL, ?)
                ON CONFLICT(track_id, mode) DO UPDATE SET
                    bpm = excluded.bpm,
                    time_signature = excluded.time_signature,
                    estimated_key = excluded.estimated_key,
                    key_segments_json = excluded.key_segments_json,
                    beats_json = excluded.beats_json,
                    downbeats_json = excluded.downbeats_json,
                    chords_json = excluded.chords_json,
                    chord_engine = excluded.chord_engine,
                    beat_engine = excluded.beat_engine,
                    analysis_status = 'completed',
                    analysis_error = NULL,
                    analyzed_at = excluded.analyzed_at
                """,
                (
                    track_id,
                    normalized_mode,
                    bpm,
                    time_signature,
                    estimated_key,
                    key_segments_json,
                    beats_json,
                    downbeats_json,
                    chords_json,
                    chord_engine,
                    beat_engine,
                    analyzed_at,
                ),
            )
            # Keep legacy `track_analysis` table mirrored for backward compatibility
            conn.execute(
                """
                INSERT INTO track_analysis (
                    track_id, bpm, time_signature, estimated_key, key_segments_json,
                    beats_json, downbeats_json, chords_json,
                    chord_mode, chord_engine, beat_engine,
                    analysis_status, analysis_error, analyzed_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', NULL, ?)
                ON CONFLICT(track_id) DO UPDATE SET
                    bpm = excluded.bpm,
                    time_signature = excluded.time_signature,
                    estimated_key = excluded.estimated_key,
                    key_segments_json = excluded.key_segments_json,
                    beats_json = excluded.beats_json,
                    downbeats_json = excluded.downbeats_json,
                    chords_json = excluded.chords_json,
                    chord_mode = excluded.chord_mode,
                    chord_engine = excluded.chord_engine,
                    beat_engine = excluded.beat_engine,
                    analysis_status = 'completed',
                    analysis_error = NULL,
                    analyzed_at = excluded.analyzed_at
                """,
                (
                    track_id,
                    bpm,
                    time_signature,
                    estimated_key,
                    key_segments_json,
                    beats_json,
                    downbeats_json,
                    chords_json,
                    normalized_mode,
                    chord_engine,
                    beat_engine,
                    analyzed_at,
                ),
            )
            conn.execute(
                "UPDATE tracks SET bpm = ?, time_signature = ?, active_chord_mode = ? WHERE id = ?",
                (bpm, time_signature, normalized_mode, track_id),
            )

        key_summary = (
            " → ".join(seg.key for seg in key_segments)
            if len(key_segments) > 1
            else estimated_key
        )
        engine_note = (
            "Detailed Hybrid"
            if normalized_mode == "detailed"
            else ("BTC 170" if chord_engine == "btc_large_voca" else "Chroma Fallback")
        )
        update_job(
            job_id,
            status="completed",
            progress=100,
            message=f'Analyzed "{title}" — {bpm:.0f} BPM • {time_signature} • {key_summary} ({engine_note}).',
            track_id=track_id,
        )
    except JobCanceledError:
        _restore_or_reset_analysis_status_db(track_id, normalized_mode, fallback_status="idle", error=None)
        raise
    except BaseException as exc:
        if is_job_canceled(job_id):
            _restore_or_reset_analysis_status_db(track_id, normalized_mode, fallback_status="idle", error=None)
            raise JobCanceledError("Canceled by user.") from exc
        _restore_or_reset_analysis_status_db(
            track_id,
            normalized_mode,
            fallback_status="failed",
            error=str(exc).strip()[:300] or "Chord analysis failed.",
        )
        raise
    finally:
        # Immediately remove temporary Demucs/HPSS stem .wav folder and release CUDA VRAM
        if stem_temp_dir is not None:
            try:
                remove_stem_temp_dir(stem_temp_dir)
            except Exception as cleanup_exc:
                logger.warning("Stem temp cleanup failed for %s: %s", stem_temp_dir, cleanup_exc)
        _clear_torch_cuda_cache()
