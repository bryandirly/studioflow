"""
StudioFlow Phase 3 — Multilingual Synced AI Lyrics Transcription (`faster-whisper`).

- Lazy model loading (never imported on FastAPI boot).
- Caches weights strictly inside `/storage/models/whisper` for 100% offline reuse.
- Auto-detects CUDA GPU (`float16`, default `medium`) and gracefully falls back to
  CPU (`int8`, default `small`) without crashing.
"""

from __future__ import annotations

import ctypes
import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import unicodedata
from pathlib import Path
from typing import Any, Optional

from app.config import MODELS_WHISPER_DIR, configure_model_cache_env, resolve_storage_path
from app.database import db_session
from app.services.job_queue import (
    JobCanceledError,
    check_job_canceled,
    is_job_canceled,
    register_job_process,
    terminate_process_tree,
    unregister_job_process,
    update_job,
)
from app.services.lyrics import save_track_lyrics_db
from app.services.lyrics_align import (
    align_reference_lines_to_whisper,
    build_whisper_initial_prompt,
    parse_editable_reference_lines,
    parse_reference_lines,
    reconcile_whisper_with_reference,
)

logger = logging.getLogger("studioflow.whisper")

_whisper_lock = threading.Lock()
_whisper_cache: dict[tuple[str, str, str], Any] = {}
_cuda_libs_preloaded = False


def _preload_cuda_shared_libs() -> None:
    """Preload pip-bundled NVIDIA cuBLAS/cuDNN libraries for CTranslate2 on Linux/WSL."""
    global _cuda_libs_preloaded
    if _cuda_libs_preloaded or sys.platform != "linux":
        return
    _cuda_libs_preloaded = True
    try:
        import site

        roots = [Path(p) for p in site.getsitepackages()]
        for root in roots:
            nvidia_dir = root / "nvidia"
            if not nvidia_dir.is_dir():
                continue
            for rel in (
                "cublas/lib/libcublas.so.12",
                "cublas/lib/libcublasLt.so.12",
                "cudnn/lib/libcudnn.so.9",
            ):
                lib_path = nvidia_dir / rel
                if lib_path.exists():
                    try:
                        ctypes.CDLL(str(lib_path), mode=ctypes.RTLD_GLOBAL)
                    except OSError:
                        pass
    except Exception:
        pass


def _is_valid_lyric_segment(text: str, seg: Any) -> bool:
    """Filter instrumental-intro gibberish and Whisper music hallucinations."""
    cleaned = text.strip()
    if not cleaned:
        return False

    alnum_chars = sum(
        1 for ch in cleaned if unicodedata.category(ch)[0] in ("L", "N")
    )
    if alnum_chars < 2 or (alnum_chars / max(len(cleaned), 1)) < 0.35:
        return False

    no_speech = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
    avg_logprob = float(getattr(seg, "avg_logprob", 0.0) or 0.0)
    if no_speech > 0.72 and avg_logprob < -0.9:
        return False
    if avg_logprob < -1.6:
        return False

    lowered = cleaned.lower().strip(" .!?,♪♫[]()")
    hallucinations = {
        "thank you",
        "thank you for watching",
        "thanks for watching",
        "please subscribe",
        "please subscribe to my channel",
        "subscribe",
        "music",
        "applause",
        "you",
    }
    if lowered in hallucinations and (no_speech > 0.35 or avg_logprob < -0.7):
        return False

    return True


def _decode_audio_16k_mono(audio_path: Path, job_id: Optional[str] = None) -> Any:
    """Decode local audio cleanly to a 16 kHz mono float32 NumPy array (cancelable)."""
    import numpy as np

    check_job_canceled(job_id)
    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-threads",
            "0",
            "-i",
            str(audio_path),
            "-f",
            "f32le",
            "-acodec",
            "pcm_f32le",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-",
        ]
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=(os.name != "nt"),
        )
        if job_id:
            register_job_process(job_id, proc)
        try:
            stdout_bytes, _ = proc.communicate(timeout=90)
            check_job_canceled(job_id)
            if proc.returncode == 0 and stdout_bytes:
                audio = np.frombuffer(stdout_bytes, dtype=np.float32).copy()
                if audio.size > 0:
                    return np.ascontiguousarray(audio, dtype=np.float32)
        except subprocess.TimeoutExpired:
            terminate_process_tree(proc)
        finally:
            if job_id:
                unregister_job_process(job_id, proc)

    check_job_canceled(job_id)
    import librosa

    wav, _ = librosa.load(str(audio_path), sr=16000, mono=True)
    return np.ascontiguousarray(wav, dtype=np.float32)


def _format_lrc_timestamp(seconds: float) -> str:
    sec = max(0.0, float(seconds))
    mins = int(sec // 60)
    rem = sec - mins * 60
    return f"[{mins:02d}:{rem:05.2f}]"


def _detect_whisper_target(requested_model: Optional[str]) -> tuple[str, str, str]:
    """Select (model_size, device, compute_type) adapting cleanly to GPU vs CPU."""
    try:
        import torch

        if torch.cuda.is_available():
            _ = (torch.zeros(1, device="cuda") + 1).item()
            return (requested_model or "medium", "cuda", "float16")
    except Exception:
        pass
    return (requested_model or "small", "cpu", "int8")


def _load_whisper_model(
    model_size: str,
    device: str,
    compute_type: str,
) -> tuple[Any, str, str, str]:
    """Load faster-whisper model lazily, with automatic GPU -> CPU int8 fallback."""
    configure_model_cache_env()
    MODELS_WHISPER_DIR.mkdir(parents=True, exist_ok=True)

    with _whisper_lock:
        key = (model_size, device, compute_type)
        if key in _whisper_cache:
            return _whisper_cache[key], model_size, device, compute_type

        if device == "cuda":
            _preload_cuda_shared_libs()

        from faster_whisper import WhisperModel

        try:
            logger.info(
                "Loading faster-whisper model='%s' on device='%s' (%s)...",
                model_size,
                device,
                compute_type,
            )
            model = WhisperModel(
                model_size,
                device=device,
                compute_type=compute_type,
                download_root=str(MODELS_WHISPER_DIR),
            )
            _whisper_cache[key] = model
            return model, model_size, device, compute_type
        except Exception as exc:
            if device == "cuda":
                logger.warning(
                    "faster-whisper CUDA init failed (%s); falling back to CPU int8 (small).",
                    exc,
                )
                fallback_size = model_size if model_size in ("tiny", "base", "small") else "small"
                fb_key = (fallback_size, "cpu", "int8")
                if fb_key in _whisper_cache:
                    return _whisper_cache[fb_key], fallback_size, "cpu", "int8"
                model = WhisperModel(
                    fallback_size,
                    device="cpu",
                    compute_type="int8",
                    download_root=str(MODELS_WHISPER_DIR),
                )
                _whisper_cache[fb_key] = model
                return model, fallback_size, "cpu", "int8"
            raise


def run_whisper_transcription_job(
    job_id: str,
    track_id: str,
    model_size: Optional[str] = None,
    language: Optional[str] = None,
    reference_lyrics: Optional[str] = None,
    strict_reference: bool = True,
) -> None:
    """
    Background worker transcribing multilingual time-synced lyrics via faster-whisper.
    When `reference_lyrics` is supplied:
    - `strict_reference=True` (default): Strictly preserves every user-edited line,
      spelling, punctuation, and line break while aligning timestamps against Whisper's
      audio segments & word timestamps via monotonic sequence alignment, and automatically
      re-generating Latin romanization for non-Latin lines.
    - `strict_reference=False`: Partial-lyrics fuzzy reconciliation preserving unmatched
      Whisper segments.
    """
    configure_model_cache_env()
    check_job_canceled(job_id)

    with db_session() as conn:
        row = conn.execute(
            "SELECT id, title, file_path, duration_sec FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()
    if row is None:
        raise RuntimeError("Track not found in database.")

    title = str(row["title"])
    duration_sec = float(row["duration_sec"] or 0.0)
    audio_path = resolve_storage_path(str(row["file_path"]))
    if not audio_path.exists():
        raise RuntimeError("Local audio file is missing on disk.")

    ref_lines = (
        parse_editable_reference_lines(reference_lyrics)
        if strict_reference
        else parse_reference_lines(reference_lyrics)
    )
    initial_prompt = build_whisper_initial_prompt(ref_lines, max_chars=180)

    check_job_canceled(job_id)
    update_job(
        job_id,
        status="running",
        progress=6,
        message=f'Detecting hardware & preparing Whisper for "{title}"...',
        track_id=track_id,
    )

    target_size, target_device, target_compute = _detect_whisper_target(model_size)
    check_job_canceled(job_id)
    update_job(
        job_id,
        status="running",
        progress=12,
        message=f'Loading Whisper ({target_size} on {target_device.upper()}) for "{title}"...',
        track_id=track_id,
    )

    model, active_size, active_device, _ = _load_whisper_model(
        target_size,
        target_device,
        target_compute,
    )

    check_job_canceled(job_id)
    update_job(
        job_id,
        status="running",
        progress=18,
        message=f'Decoding audio for "{title}"...',
        track_id=track_id,
    )
    audio_16k = _decode_audio_16k_mono(audio_path, job_id=job_id)

    check_job_canceled(job_id)
    update_job(
        job_id,
        status="running",
        progress=26,
        message=(
            f'Re-syncing timestamps to your lyrics for "{title}" ({active_size}/{active_device.upper()})...'
            if ref_lines
            else f'Transcribing multilingual lyrics for "{title}" ({active_size}/{active_device.upper()})...'
        ),
        track_id=track_id,
    )

    def _collect_segments(
        mdl: Any,
        *,
        use_vad: bool,
    ) -> tuple[list[tuple[float, float, str]], list[tuple[float, float, str]], str]:
        check_job_canceled(job_id)
        base_kwargs: dict[str, Any] = {
            "language": language.strip() if language and language.strip() else None,
            "initial_prompt": initial_prompt,
            "no_speech_threshold": 0.72,
            "compression_ratio_threshold": 2.2,
            "beam_size": 5,
            "condition_on_previous_text": False,
        }
        if use_vad:
            base_kwargs["vad_filter"] = True
            base_kwargs["vad_parameters"] = {
                "threshold": 0.25,
                "min_silence_duration_ms": 800,
                "speech_pad_ms": 400,
            }
        else:
            base_kwargs["vad_filter"] = False

        try:
            segments_iter, info = mdl.transcribe(
                audio_16k,
                word_timestamps=True,
                **base_kwargs,
            )
        except TypeError:
            segments_iter, info = mdl.transcribe(audio_16k, **base_kwargs)

        detected_lang = (getattr(info, "language", None) or "unknown").lower()
        collected: list[tuple[float, float, str]] = []
        collected_words: list[tuple[float, float, str]] = []
        last_pct = 26

        for seg in segments_iter:
            check_job_canceled(job_id)
            text = (seg.text or "").strip()
            if not _is_valid_lyric_segment(text, seg):
                continue
            words = getattr(seg, "words", None)
            if words and len(words) > 0:
                first_w = words[0]
                last_w = words[-1]
                start_t = max(0.0, float(getattr(first_w, "start", seg.start)))
                end_t = max(start_t + 0.2, float(getattr(last_w, "end", seg.end)))
                for w_obj in words:
                    w_txt = str(getattr(w_obj, "word", "") or "").strip()
                    if not w_txt:
                        continue
                    ws = max(0.0, float(getattr(w_obj, "start", start_t)))
                    we = max(ws + 0.05, float(getattr(w_obj, "end", ws + 0.1)))
                    collected_words.append((round(ws, 3), round(we, 3), w_txt))
            else:
                start_t = max(0.0, float(seg.start))
                end_t = max(start_t + 0.2, float(seg.end))

            collected.append((round(start_t, 3), round(end_t, 3), text))

            if duration_sec > 0:
                pct = min(88, 26 + int((end_t / duration_sec) * 62))
                if pct >= last_pct + 6:
                    last_pct = pct
                    update_job(
                        job_id,
                        status="running",
                        progress=pct,
                        message=f'Transcribing "{title}" ({detected_lang.upper()}) — {len(collected)} lines...',
                        track_id=track_id,
                    )
        return collected, collected_words, detected_lang

    def _run_transcribe(
        mdl: Any,
    ) -> tuple[list[tuple[float, float, str]], list[tuple[float, float, str]], str]:
        collected, collected_words, detected_lang = _collect_segments(mdl, use_vad=True)
        total_voiced = sum(max(0.0, e - s) for s, e, _ in collected)
        min_expected_lines = max(4, int(duration_sec / 25.0)) if duration_sec >= 45.0 else 1
        too_sparse = (
            len(collected) < min_expected_lines
            or (duration_sec >= 45.0 and total_voiced < duration_sec * 0.12)
        )
        if too_sparse:
            check_job_canceled(job_id)
            logger.info(
                'Silero VAD returned only %d lines (%.1fs voiced / %.1fs) for "%s"; retrying music-aware full-mix pass.',
                len(collected),
                total_voiced,
                duration_sec,
                title,
            )
            update_job(
                job_id,
                status="running",
                progress=32,
                message=f'Running full-mix vocal pass for "{title}"...',
                track_id=track_id,
            )
            full_collected, full_words, full_lang = _collect_segments(mdl, use_vad=False)
            if len(full_collected) > len(collected):
                return full_collected, full_words, full_lang
        return collected, collected_words, detected_lang

    try:
        segments, words, detected_lang = _run_transcribe(model)
    except JobCanceledError:
        raise
    except Exception as exc:
        if active_device == "cuda":
            logger.warning(
                "faster-whisper CUDA runtime error (%s); retrying cleanly on CPU int8 (small).",
                exc,
            )
            check_job_canceled(job_id)
            update_job(
                job_id,
                status="running",
                progress=22,
                message=f'Switching Whisper to CPU (int8) for "{title}"...',
                track_id=track_id,
            )
            fb_model, active_size, active_device, _ = _load_whisper_model("small", "cpu", "int8")
            segments, words, detected_lang = _run_transcribe(fb_model)
        else:
            raise

    check_job_canceled(job_id)
    if not segments and not (ref_lines and strict_reference):
        raise RuntimeError(
            "No vocals or spoken lyrics were detected in this track (instrumental or very quiet vocals)."
        )

    matched_count = 0
    if ref_lines:
        update_job(
            job_id,
            status="processing",
            progress=92,
            message=f'Aligning timestamps to your corrected lyrics for "{title}"...',
            track_id=track_id,
        )
        if strict_reference:
            segments, matched_count = align_reference_lines_to_whisper(
                segments,
                reference_lyrics,
                whisper_words=words,
                duration_sec=duration_sec,
            )
        else:
            segments, matched_count = reconcile_whisper_with_reference(
                segments,
                reference_lyrics,
            )

    check_job_canceled(job_id)
    lrc_lines = [f"{_format_lrc_timestamp(start)} {text}" for start, _, text in segments]
    plain_lines = [text for _, _, text in segments]
    segments_payload = json.dumps(
        [
            {"start_time": round(start, 3), "end_time": round(end, 3), "text": text}
            for start, end, text in segments
        ]
    )
    lyrics_source = "ai_guided" if ref_lines else "ai"

    if is_job_canceled(job_id):
        raise JobCanceledError("Canceled by user.")

    save_track_lyrics_db(
        track_id,
        synced_lyrics="\n".join(lrc_lines),
        plain_lyrics="\n".join(plain_lines),
        segments_json=segments_payload,
        lyrics_source=lyrics_source,
        lyrics_offset_ms=0,
        detected_language=detected_lang,
    )

    with db_session() as conn:
        conn.execute(
            "UPDATE tracks SET detected_language = ? WHERE id = ?",
            (detected_lang, track_id),
        )

    completion_msg = (
        f'Lyrics re-synced from your edits for "{title}" ({len(segments)} synced lines).'
        if ref_lines and strict_reference
        else (
            f'Transcribed & aligned "{title}" ({len(segments)} synced lines, {matched_count} matched from reference).'
            if matched_count > 0
            else f'Transcribed "{title}" ({detected_lang.upper()}, {len(segments)} synced lines via Whisper {active_size}).'
        )
    )
    update_job(
        job_id,
        status="completed",
        progress=100,
        message=completion_msg,
        track_id=track_id,
    )
