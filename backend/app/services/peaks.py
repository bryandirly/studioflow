"""
StudioFlow Phase 5 — Fast Cached Waveform Peak Generator.

Generates ~1000 normalized amplitude peaks per track via FFmpeg low-rate mono PCM
decimation (< 0.15s) and caches compact JSON (~5 KB) inside `storage/cache/peaks/{track_id}.json`
so WaveSurfer.js renders waveforms immediately without downloading & decoding the full audio
buffer on every track switch.
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import subprocess
from typing import Any, Optional

from app.config import CACHE_PEAKS_DIR, ensure_storage_dirs
from app.routers.health import find_binary

logger = logging.getLogger("studioflow.peaks")

DEFAULT_PEAK_COUNT = 1000
DECODE_SAMPLE_RATE = 8000


def _peaks_file_path(track_id: str) -> Path:
    ensure_storage_dirs()
    clean_id = (track_id or "").strip()
    if not clean_id or "/" in clean_id or "\\" in clean_id or ".." in clean_id:
        raise ValueError("Invalid track_id for waveform peaks.")
    return CACHE_PEAKS_DIR / f"{clean_id}.json"


def _compute_peaks_from_audio(
    audio_path: Path,
    *,
    num_peaks: int = DEFAULT_PEAK_COUNT,
) -> tuple[list[float], float]:
    """Decode audio to 8 kHz mono PCM via FFmpeg and compute normalized max-abs peaks."""
    import numpy as np

    ffmpeg_bin = find_binary("ffmpeg")
    samples: Optional[np.ndarray] = None
    sr = DECODE_SAMPLE_RATE

    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-v",
            "error",
            "-i",
            str(audio_path),
            "-ac",
            "1",
            "-ar",
            str(DECODE_SAMPLE_RATE),
            "-f",
            "s16le",
            "-acodec",
            "pcm_s16le",
            "-",
        ]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False, timeout=25)
        if proc.returncode == 0 and proc.stdout:
            pcm = np.frombuffer(proc.stdout, dtype=np.int16)
            if pcm.size > 0:
                samples = pcm.astype(np.float32) / 32768.0

    if samples is None or samples.size == 0:
        import librosa

        y, loaded_sr = librosa.load(str(audio_path), sr=DECODE_SAMPLE_RATE, mono=True)
        sr = int(loaded_sr)
        samples = np.asarray(y, dtype=np.float32)

    total_samples = int(samples.size)
    duration_sec = round(total_samples / float(sr), 3) if total_samples > 0 else 0.0
    if total_samples == 0:
        return [0.0] * min(num_peaks, 64), 0.0

    target = max(64, min(int(num_peaks), total_samples))
    usable = (total_samples // target) * target
    if usable >= target:
        chunks = np.abs(samples[:usable]).reshape(target, usable // target)
        raw_peaks = chunks.max(axis=1)
    else:
        raw_peaks = np.abs(samples)

    max_val = float(raw_peaks.max()) if raw_peaks.size > 0 else 0.0
    if max_val > 1e-6:
        norm = raw_peaks / max_val
    else:
        norm = raw_peaks

    peaks = [round(float(v), 3) for v in norm.tolist()]
    return peaks, duration_sec


def get_or_generate_peaks(
    track_id: str,
    audio_path: Path,
    duration_hint: float = 0.0,
    *,
    num_peaks: int = DEFAULT_PEAK_COUNT,
) -> dict[str, Any]:
    """Return cached waveform peaks JSON, computing and caching on first request."""
    cache_path = _peaks_file_path(track_id)
    audio_mtime = audio_path.stat().st_mtime if audio_path.exists() else 0.0

    if cache_path.exists():
        try:
            cache_mtime = cache_path.stat().st_mtime
            if cache_mtime >= audio_mtime:
                payload = json.loads(cache_path.read_text(encoding="utf-8"))
                if isinstance(payload, dict) and isinstance(payload.get("peaks"), list) and payload["peaks"]:
                    return {
                        "track_id": track_id,
                        "peaks": payload["peaks"],
                        "duration_sec": float(payload.get("duration_sec") or duration_hint or 0.0),
                        "sample_count": len(payload["peaks"]),
                        "cached": True,
                    }
        except Exception as exc:
            logger.debug("Ignoring corrupted peak cache for %s: %s", track_id, exc)

    peaks, decoded_duration = _compute_peaks_from_audio(audio_path, num_peaks=num_peaks)
    final_duration = float(duration_hint) if duration_hint and duration_hint > 0 else decoded_duration
    data = {
        "track_id": track_id,
        "duration_sec": round(final_duration, 3),
        "peaks": peaks,
        "sample_count": len(peaks),
    }

    # Atomic write so concurrent requests never read partial JSON
    tmp_path = cache_path.with_suffix(f".{os.getpid()}.tmp.json")
    try:
        tmp_path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        os.replace(str(tmp_path), str(cache_path))
    except Exception as exc:
        logger.warning("Could not write waveform peak cache for %s: %s", track_id, exc)
        tmp_path.unlink(missing_ok=True)

    return {**data, "cached": False}
