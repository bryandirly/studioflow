"""
StudioFlow Phase 3 — Studio-Quality Pitch Transposition Engine (FFmpeg librubberband).

- Shifts pitch by -12..+12 semitones with formant preservation (`formant=preserved`)
  and highest pitch quality (`pitchq=quality`, `transients=crisp`, `phase=laminar`,
  `channels=together`) so vocals and acoustic instruments sound clean and natural.
- Outputs uncompressed PCM `.wav` (`pcm_s16le`) so `t = 0.000` matches original audio
  within < 15ms with ZERO MP3/AAC encoder priming shift.
- Ephemeral session-only cache under `/storage/cache/transposed/{track_id}_{semitones}.wav`,
  governed strictly by LRU cap (max 2 files / 150 MB), 15-min idle TTL, active-session
  release hooks, and startup/shutdown purge in `cache_manager.py`.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
import subprocess
import threading
from typing import Optional

from app.config import CACHE_STEMS_DIR, CACHE_TRANSPOSED_DIR, ensure_storage_dirs
from app.routers.health import find_binary
from app.services.cache_manager import (
    enforce_transposed_lru,
    mark_active_cache_path,
    release_transposed_cache,
    remove_stem_temp_dir,
    touch_transposed_file,
    unmark_active_cache_path,
)

logger = logging.getLogger("studioflow.transpose")

_locks_guard = threading.Lock()
_render_locks: dict[tuple[str, int], threading.Lock] = {}
_rubberband_filter_available: Optional[bool] = None


def _get_render_lock(track_id: str, semitones: int) -> threading.Lock:
    key = (track_id, semitones)
    with _locks_guard:
        lock = _render_locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _render_locks[key] = lock
        return lock


def ffmpeg_has_rubberband(ffmpeg_path: Optional[str] = None) -> bool:
    """Check (and cache) whether the installed FFmpeg supports the `rubberband` filter."""
    global _rubberband_filter_available
    if _rubberband_filter_available is not None:
        return _rubberband_filter_available

    binary = ffmpeg_path or find_binary("ffmpeg")
    if not binary:
        _rubberband_filter_available = False
        return False

    try:
        proc = subprocess.run(
            [binary, "-hide_banner", "-filters"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        _rubberband_filter_available = "rubberband" in (proc.stdout or "")
    except Exception:
        _rubberband_filter_available = False
    return _rubberband_filter_available


def get_transposed_cache_path(track_id: str, semitones: int) -> Path:
    ensure_storage_dirs()
    return CACHE_TRANSPOSED_DIR / f"{track_id}_{semitones}.wav"


def render_transposed_audio(
    track_id: str,
    source_path: Path,
    semitones: int,
) -> tuple[Path, bool, str]:
    """
    Ensure an uncompressed, zero-priming-delay pitch-shifted `.wav` exists for
    `(track_id, semitones)` inside `storage/cache/transposed/`.
    Enforces LRU eviction (max 2 files / 150 MB) automatically.
    Returns `(output_path, was_cached, engine_name)`.
    """
    if semitones < -12 or semitones > 12:
        raise ValueError("Transpose semitones must be between -12 and +12.")
    if semitones == 0:
        return source_path, True, "original"
    if not source_path.exists():
        raise FileNotFoundError("Original track audio file is missing on disk.")

    cache_path = get_transposed_cache_path(track_id, semitones)
    if cache_path.exists() and cache_path.stat().st_size > 1024:
        touch_transposed_file(cache_path)
        return cache_path, True, "ffmpeg_librubberband"

    lock = _get_render_lock(track_id, semitones)
    with lock:
        if cache_path.exists() and cache_path.stat().st_size > 1024:
            touch_transposed_file(cache_path)
            return cache_path, True, "ffmpeg_librubberband"

        ffmpeg_bin = find_binary("ffmpeg")
        if not ffmpeg_bin:
            raise RuntimeError(
                "FFmpeg is required for pitch transposition. Install FFmpeg and verify /api/health."
            )

        pitch_scale = 2.0 ** (semitones / 12.0)
        tmp_out = CACHE_TRANSPOSED_DIR / f"{track_id}_{semitones}.{os.getpid()}.tmp.wav"
        mark_active_cache_path(cache_path)
        mark_active_cache_path(tmp_out)

        try:
            if ffmpeg_has_rubberband(ffmpeg_bin):
                engine = "ffmpeg_librubberband"
                rb_filter = (
                    f"rubberband=pitch={pitch_scale:.8f}"
                    ":formant=preserved"
                    ":pitchq=quality"
                    ":transients=crisp"
                    ":phase=laminar"
                    ":channels=together"
                )
                cmd = [
                    ffmpeg_bin,
                    "-y",
                    "-nostdin",
                    "-v",
                    "error",
                    "-i",
                    str(source_path),
                    "-vn",
                    "-af",
                    rb_filter,
                    "-c:a",
                    "pcm_s16le",
                    str(tmp_out),
                ]
                proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
                if proc.returncode != 0 or not tmp_out.exists() or tmp_out.stat().st_size < 1024:
                    stderr_snippet = (proc.stderr or "").strip()[-400:]
                    raise RuntimeError(
                        f"FFmpeg Rubber Band render failed: {stderr_snippet or 'unknown error'}"
                    )
            else:
                rb_cli = find_binary("rubberband") or find_binary("rubberband-r3")
                sox_bin = find_binary("sox")
                tmp_wav_in = CACHE_TRANSPOSED_DIR / f"{track_id}_{semitones}.{os.getpid()}.in.wav"
                try:
                    if rb_cli:
                        engine = "rubberband_cli"
                        subprocess.run(
                            [ffmpeg_bin, "-y", "-nostdin", "-v", "error", "-i", str(source_path), str(tmp_wav_in)],
                            check=True,
                            capture_output=True,
                        )
                        subprocess.run(
                            [rb_cli, "-F", "-p", str(semitones), str(tmp_wav_in), str(tmp_out)],
                            check=True,
                            capture_output=True,
                        )
                    elif sox_bin:
                        engine = "sox_pitch"
                        subprocess.run(
                            [ffmpeg_bin, "-y", "-nostdin", "-v", "error", "-i", str(source_path), str(tmp_wav_in)],
                            check=True,
                            capture_output=True,
                        )
                        subprocess.run(
                            [sox_bin, str(tmp_wav_in), str(tmp_out), "pitch", str(semitones * 100)],
                            check=True,
                            capture_output=True,
                        )
                    else:
                        engine = "librosa_fallback"
                        import librosa
                        import soundfile as sf

                        wav, sr = librosa.load(str(source_path), sr=44100, mono=False)
                        if wav.ndim == 1:
                            shifted = librosa.effects.pitch_shift(wav, sr=sr, n_steps=float(semitones))
                        else:
                            shifted = librosa.effects.pitch_shift(wav, sr=sr, n_steps=float(semitones), axis=-1).T
                        sf.write(str(tmp_out), shifted, sr, subtype="PCM_16")
                finally:
                    tmp_wav_in.unlink(missing_ok=True)

            os.replace(tmp_out, cache_path)
            touch_transposed_file(cache_path)
            logger.info(
                "Rendered zero-priming transposed WAV for track=%s (%+d st) via %s -> %s",
                track_id,
                semitones,
                engine,
                cache_path.name,
            )
            # Enforce strict session LRU cap (max 2 files / 150 MB), protecting newly rendered file
            enforce_transposed_lru(protected_paths={cache_path})
            return cache_path, False, engine
        except Exception:
            tmp_out.unlink(missing_ok=True)
            raise
        finally:
            unmark_active_cache_path(tmp_out)
            unmark_active_cache_path(cache_path)


def clear_track_caches(track_id: str) -> None:
    """Safely remove all temporary transposed & stem cache files for a deleted track."""
    try:
        release_transposed_cache(track_id=track_id)
    except Exception as exc:
        logger.warning("Failed to clean transposed cache for '%s': %s", track_id, exc)

    try:
        if CACHE_STEMS_DIR.exists():
            for child in list(CACHE_STEMS_DIR.iterdir()):
                if child.is_dir() and (child.name == track_id or child.name.startswith(f"{track_id}_")):
                    remove_stem_temp_dir(child)
    except Exception as exc:
        logger.warning("Failed to clean stem cache for '%s': %s", track_id, exc)
