"""
StudioFlow v1.0.5 — Cover-Resilient Vocal-Isolated AI Lyrics Alignment (`faster-whisper` + Silero VAD).

- Strictly decoupled from Chord AI (never reads or writes `track_chord_analyses`).
- Isolates vocals cleanly first (reuses cached `vocals.flac` from 6-stem mixer if present,
  otherwise runs fast Demucs `htdemucs` vocal extraction with bandpass fallback) so guitar,
  piano, and drums never cause hallucinated lyrics across intros or instrumental solos.
- Builds a Vocal Activity Envelope (`vocal_segments`) combining bundled ONNX Silero VAD
  (`faster_whisper.vad`) + vocal-band RMS gating (`250–3400 Hz`).
- Runs `faster-whisper` with `word_timestamps=True` and aligns reference/edited lyrics
  (including `[Intro]`, `[Instrumen]`, `[Interlude]`, `[Solo]`, `[Outro]`, non-sung section
  headers, and optional `[mm:ss]` time pins) with automatic `>= 4.0s` instrumental break cues.
"""

from __future__ import annotations

import ctypes
import json
import logging
from pathlib import Path
import sys
import threading
from typing import Any, Callable, Optional
import unicodedata

from app.config import MODELS_WHISPER_DIR, configure_model_cache_env, resolve_storage_path
from app.database import db_session
from app.services.job_queue import (
    JobCanceledError,
    check_job_canceled,
    is_job_canceled,
    update_job,
)
from app.services.lyrics import save_track_lyrics_db
from app.services.lyrics_align import (
    AlignedLyricSegment,
    align_structured_lyrics_to_audio,
    build_whisper_initial_prompt,
    parse_reference_lines,
    parse_structured_lyrics,
    postprocess_whisper_segments_with_vad,
    reconcile_whisper_with_reference,
)
from app.services.vocal_vad import (
    decode_audio_16k_mono,
    extract_vocal_activity_envelope,
    prepare_vocal_audio_16k,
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

    lowered = cleaned.lower().strip(" .!?,♪♫[]()\"'…")
    hallucinations = {
        "thank you",
        "thank you very much",
        "thank you so much",
        "thank you for watching",
        "thanks for watching",
        "please subscribe",
        "please subscribe to my channel",
        "subscribe",
        "music",
        "applause",
        "you",
        "subtitles by",
        "amara.org",
        "terima kasih kerana menonton",
        "terima kasih telah menonton",
        "terima kasih sudah menonton",
    }
    if lowered in hallucinations and (no_speech > 0.25 or avg_logprob < -0.55):
        return False
    for bp in (
        "thank you for watching",
        "thanks for watching",
        "terima kasih kerana menonton",
        "terima kasih telah menonton",
        "hit that like button",
        "유료 광고를 포함하고",
        "시청해주셔서 감사합니다",
        "시청해 주셔서 감사합니다",
        "ご視聴ありがとう",
    ):
        if bp in lowered:
            return False

    return True


def _decode_audio_16k_mono(audio_path: Path, job_id: Optional[str] = None) -> Any:
    """Backward-compatible helper delegating to cancelable 16 kHz mono decoder."""
    return decode_audio_16k_mono(audio_path, job_id=job_id)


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


def transcribe_and_align_audio(
    audio_path: Path,
    *,
    track_id: str = "",
    title: str = "",
    duration_sec: float = 0.0,
    model_size: Optional[str] = None,
    language: Optional[str] = None,
    reference_lyrics: Optional[str] = None,
    strict_reference: bool = True,
    engine: str = "studio_syllable",
    job_id: Optional[str] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    allow_demucs_vocals: bool = True,
) -> dict[str, Any]:
    """
    Core end-to-end dual-mode AI lyrics alignment pipeline:
      - `engine="studio_syllable"` (default, v1.0.6): 3-Stage Singing-Aware Local-Window
        engine (`stable-ts` DTW + singing pitch/energy/onset contour + multilingual per-syllable sync).
      - `engine="classic"` (v1.0.5): Fast line-level vocal-isolated Silero-VAD + faster-whisper alignment.
    """
    configure_model_cache_env()
    check_job_canceled(job_id)
    selected_engine = "classic" if str(engine or "").lower() == "classic" else "studio_syllable"

    def _emit(pct: int, msg: str) -> None:
        if progress_cb is not None:
            progress_cb(pct, msg)

    structured_entries = parse_structured_lyrics(reference_lyrics, honor_pins=True)
    ref_sung_lines = [e.text for e in structured_entries if e.kind == "lyric"]
    has_reference = bool(structured_entries)
    initial_prompt = build_whisper_initial_prompt(ref_sung_lines, max_chars=180)

    label_title = title or audio_path.stem
    _emit(8, f'Isolating vocals & mapping singing activity for "{label_title}"...')
    vocal_16k, decoded_dur, vocal_source = prepare_vocal_audio_16k(
        track_id,
        audio_path,
        job_id=job_id,
        allow_demucs=allow_demucs_vocals,
    )
    eff_duration = max(float(duration_sec or 0.0), decoded_dur)
    is_isolated = vocal_source in ("cached_stem", "demucs_htdemucs")

    check_job_canceled(job_id)
    _emit(20, f'Detecting vocal activity & instrumental breaks for "{label_title}"...')
    vad_info = extract_vocal_activity_envelope(
        vocal_16k,
        sr=16000,
        duration_sec=eff_duration,
        is_isolated_vocal=is_isolated,
    )
    vocal_segments: list[tuple[float, float]] = vad_info["vocal_segments"]
    logger.info(
        'Vocal VAD (%s) for "%s": %d vocal spans, %d gaps >= 2s (dur=%.1fs)',
        vocal_source,
        label_title,
        len(vocal_segments),
        len(vad_info["non_vocal_gaps"]),
        eff_duration,
    )

    target_size, target_device, target_compute = _detect_whisper_target(model_size)
    check_job_canceled(job_id)
    _emit(26, f'Loading Whisper ({target_size} on {target_device.upper()}) for "{label_title}"...')
    model, active_size, active_device, _ = _load_whisper_model(
        target_size,
        target_device,
        target_compute,
    )

    check_job_canceled(job_id)
    _emit(
        32,
        (
            f'Aligning lyrics to isolated vocals for "{label_title}" ({active_size}/{active_device.upper()})...'
            if has_reference
            else f'Transcribing isolated vocals for "{label_title}" ({active_size}/{active_device.upper()})...'
        ),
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
                "threshold": 0.24 if is_isolated else 0.30,
                "min_silence_duration_ms": 650,
                "speech_pad_ms": 240,
            }
        else:
            base_kwargs["vad_filter"] = False

        try:
            segments_iter, info = mdl.transcribe(
                vocal_16k,
                word_timestamps=True,
                **base_kwargs,
            )
        except TypeError:
            segments_iter, info = mdl.transcribe(vocal_16k, **base_kwargs)

        detected_lang = (getattr(info, "language", None) or "unknown").lower()
        collected: list[tuple[float, float, str]] = []
        collected_words: list[tuple[float, float, str]] = []
        last_pct = 32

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

            if eff_duration > 0:
                pct = min(88, 32 + int((end_t / eff_duration) * 56))
                if pct >= last_pct + 6:
                    last_pct = pct
                    _emit(
                        pct,
                        f'Listening to "{label_title}" ({detected_lang.upper()}) — {len(collected)} phrases...',
                    )
        return collected, collected_words, detected_lang

    def _run_transcribe(
        mdl: Any,
    ) -> tuple[list[tuple[float, float, str]], list[tuple[float, float, str]], str]:
        collected, collected_words, detected_lang = _collect_segments(mdl, use_vad=True)
        total_voiced = sum(max(0.0, e - s) for s, e, _ in collected)
        min_expected_lines = max(4, int(eff_duration / 28.0)) if eff_duration >= 45.0 else 1
        too_sparse = (
            len(collected) < min_expected_lines
            or (eff_duration >= 45.0 and total_voiced < eff_duration * 0.10)
        )
        if too_sparse:
            check_job_canceled(job_id)
            logger.info(
                'Silero VAD returned only %d phrases (%.1fs voiced / %.1fs) for "%s"; running full vocal pass.',
                len(collected),
                total_voiced,
                eff_duration,
                label_title,
            )
            _emit(38, f'Running sensitive vocal pass for "{label_title}"...')
            full_collected, full_words, full_lang = _collect_segments(mdl, use_vad=False)
            if len(full_collected) > len(collected):
                return full_collected, full_words, full_lang
        return collected, collected_words, detected_lang

    if selected_engine == "studio_syllable":
        from app.services.studio_syllable import align_with_studio_syllable

        def _run_studio(mdl: Any, mdl_size: str) -> dict[str, Any]:
            return align_with_studio_syllable(
                vocal_16k,
                model=mdl,
                model_size_label=mdl_size,
                duration_sec=eff_duration,
                is_isolated_vocal=is_isolated,
                base_vocal_segments=vocal_segments,
                reference_lyrics=reference_lyrics if has_reference else None,
                strict_reference=strict_reference,
                language=language,
                initial_prompt=initial_prompt,
                fallback_transcribe_fn=lambda: _run_transcribe(mdl),
                job_id=job_id,
                progress_cb=progress_cb,
                label_title=label_title,
            )

        try:
            ss_res = _run_studio(model, active_size)
        except JobCanceledError:
            raise
        except Exception as exc:
            if active_device == "cuda":
                logger.warning(
                    "Studio Syllable CUDA runtime error (%s); retrying cleanly on CPU int8 (small).",
                    exc,
                )
                check_job_canceled(job_id)
                _emit(28, f'Switching Studio Syllable to CPU (int8) for "{label_title}"...')
                fb_model, active_size, active_device, _ = _load_whisper_model("small", "cpu", "int8")
                ss_res = _run_studio(fb_model, active_size)
            else:
                raise

        return {
            "segments": ss_res["segments"],
            "detected_language": ss_res["detected_language"],
            "matched_count": ss_res["matched_count"],
            "vocal_source": vocal_source,
            "vocal_segments": ss_res["vocal_segments"],
            "non_vocal_gaps": vad_info["non_vocal_gaps"],
            "whisper_segment_count": ss_res["whisper_segment_count"],
            "whisper_word_count": ss_res["whisper_word_count"],
            "active_model": active_size,
            "active_device": active_device,
            "duration_sec": eff_duration,
            "has_reference": has_reference,
            "engine": "studio_syllable",
            "used_stable_ts": ss_res.get("used_stable_ts", False),
        }

    try:
        whisper_segments, whisper_words, detected_lang = _run_transcribe(model)
    except JobCanceledError:
        raise
    except Exception as exc:
        if active_device == "cuda":
            logger.warning(
                "faster-whisper CUDA runtime error (%s); retrying cleanly on CPU int8 (small).",
                exc,
            )
            check_job_canceled(job_id)
            _emit(28, f'Switching Whisper to CPU (int8) for "{label_title}"...')
            fb_model, active_size, active_device, _ = _load_whisper_model("small", "cpu", "int8")
            whisper_segments, whisper_words, detected_lang = _run_transcribe(fb_model)
        else:
            raise

    from app.services.studio_syllable import filter_hallucinated_whisper_outputs

    whisper_segments, whisper_words = filter_hallucinated_whisper_outputs(
        whisper_segments,
        whisper_words,
        contour=None,
        vocal_segments=vocal_segments,
        duration_sec=eff_duration,
        is_isolated_vocal=is_isolated,
        initial_prompt=initial_prompt,
    )

    check_job_canceled(job_id)
    if not whisper_segments and not (has_reference and strict_reference):
        raise RuntimeError(
            "No vocals or spoken lyrics were detected in this track (instrumental or very quiet vocals)."
        )

    matched_count = 0
    aligned_segments: list[AlignedLyricSegment]

    if has_reference:
        _emit(92, f'Aligning lyrics, breaks & pins for "{label_title}"...')
        if strict_reference:
            aligned_segments, matched_count = align_structured_lyrics_to_audio(
                whisper_segments,
                reference_lyrics,
                whisper_words=whisper_words,
                vocal_segments=vocal_segments,
                duration_sec=eff_duration,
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
                vocal_segments=vocal_segments,
                duration_sec=eff_duration,
                auto_insert_breaks=True,
            )
    else:
        _emit(92, f'Detecting intro, instrumental & outro breaks for "{label_title}"...')
        aligned_segments = postprocess_whisper_segments_with_vad(
            whisper_segments,
            vocal_segments=vocal_segments,
            duration_sec=eff_duration,
            auto_insert_breaks=True,
        )

    return {
        "segments": aligned_segments,
        "detected_language": detected_lang,
        "matched_count": matched_count,
        "vocal_source": vocal_source,
        "vocal_segments": vocal_segments,
        "non_vocal_gaps": vad_info["non_vocal_gaps"],
        "whisper_segment_count": len(whisper_segments),
        "whisper_word_count": len(whisper_words),
        "active_model": active_size,
        "active_device": active_device,
        "duration_sec": eff_duration,
        "has_reference": has_reference,
        "engine": "classic",
    }


def run_whisper_transcription_job(
    job_id: str,
    track_id: str,
    model_size: Optional[str] = None,
    language: Optional[str] = None,
    reference_lyrics: Optional[str] = None,
    strict_reference: bool = True,
    engine: str = "studio_syllable",
) -> None:
    """
    Background worker running Dual-Mode (`Studio Syllable` or `Classic Sync`) AI lyrics alignment
    and saving time-synced lyrics (+ optional per-syllable timing & instrumental break cues) into SQLite `track_lyrics`.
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

    def _on_progress(pct: int, msg: str) -> None:
        update_job(
            job_id,
            status="processing" if pct >= 90 else "running",
            progress=pct,
            message=msg,
            track_id=track_id,
        )

    selected_engine = "classic" if str(engine or "").lower() == "classic" else "studio_syllable"
    result = transcribe_and_align_audio(
        audio_path,
        track_id=track_id,
        title=title,
        duration_sec=duration_sec,
        model_size=model_size,
        language=language,
        reference_lyrics=reference_lyrics,
        strict_reference=strict_reference,
        engine=selected_engine,
        job_id=job_id,
        progress_cb=_on_progress,
        allow_demucs_vocals=True,
    )

    check_job_canceled(job_id)
    aligned_segments: list[AlignedLyricSegment] = result["segments"]
    detected_lang: str = result["detected_language"]
    matched_count: int = int(result["matched_count"])
    has_reference: bool = bool(result["has_reference"])
    active_size: str = str(result["active_model"])

    lrc_lines = [
        f"{_format_lrc_timestamp(seg.start_time)} {seg.text}"
        for seg in aligned_segments
    ]
    plain_lines = [seg.text for seg in aligned_segments]
    segments_payload = json.dumps(
        [
            {
                "start_time": round(seg.start_time, 3),
                "end_time": round(seg.end_time, 3),
                "text": seg.text,
                "is_instrumental": bool(seg.is_instrumental),
                **({"section_label": seg.section_label} if seg.section_label else {}),
                **({"syllables": seg.syllables} if (not seg.is_instrumental and seg.syllables) else {}),
            }
            for seg in aligned_segments
        ],
        ensure_ascii=False,
    )
    lyrics_source = "ai_guided" if has_reference else "ai"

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

    sung_count = sum(1 for s in aligned_segments if not s.is_instrumental)
    break_count = sum(1 for s in aligned_segments if s.is_instrumental)
    syl_count = sum(len(s.syllables) for s in aligned_segments if s.syllables)
    break_note = f", {break_count} breaks" if break_count > 0 else ""
    engine_note = (
        f"Studio Syllable ({syl_count} syllables)"
        if selected_engine == "studio_syllable" and syl_count > 0
        else "Classic Sync"
    )

    completion_msg = (
        f'Lyrics synced for "{title}" ({sung_count} lines{break_note} via {engine_note}).'
        if has_reference and strict_reference
        else (
            f'Transcribed & aligned "{title}" ({sung_count} lines{break_note}, {matched_count} matched via {engine_note}).'
            if matched_count > 0
            else f'Transcribed "{title}" ({detected_lang.upper()}, {sung_count} lines{break_note} via {engine_note} / {active_size}).'
        )
    )
    update_job(
        job_id,
        status="completed",
        progress=100,
        message=completion_msg,
        track_id=track_id,
    )
