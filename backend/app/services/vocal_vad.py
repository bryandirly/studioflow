"""
StudioFlow v1.0.5 — Vocal Isolation & Vocal Activity Envelope (VAD) Engine.

Used by the AI Lyrics Alignment pipeline (strictly decoupled from Chord AI):
1. Reuses cached lossless `vocals.flac` from 6-stem separation when present, or runs
   fast in-memory Demucs `htdemucs` vocal extraction (CUDA-accelerated with clean VRAM
   teardown & bandpass/HPSS CPU fallback) so guitar/piano/drums never fool Whisper or
   cause hallucinated lyrics across intros and instrumental solos.
2. Combines bundled ONNX Silero VAD (`faster_whisper.vad`) with vocal-band RMS energy
   gating (`250–3400 Hz`) to build a precise Vocal Activity Timeline (`vocal_segments`)
   and verified non-vocal instrumental gaps (`intro`, `interlude`, `outro`).
"""

from __future__ import annotations

import gc
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import threading
from typing import TYPE_CHECKING, Any, Optional

if TYPE_CHECKING:
    import numpy as np

from app.config import CACHE_MIXER_STEMS_DIR, configure_model_cache_env, resolve_storage_path
from app.database import db_session
from app.services.job_queue import (
    JobCanceledError,
    check_job_canceled,
    register_job_process,
    terminate_process_tree,
    unregister_job_process,
)

logger = logging.getLogger("studioflow.vocal_vad")

_vocal_demucs_lock = threading.Lock()


def decode_audio_16k_mono(audio_path: Path, job_id: Optional[str] = None) -> np.ndarray:
    """Decode any local audio file cleanly to 16 kHz mono float32 (cancelable)."""
    import numpy as np

    check_job_canceled(job_id)
    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-v",
            "error",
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


def _decode_stereo_44k(audio_path: Path, target_sr: int = 44100, job_id: Optional[str] = None) -> np.ndarray:
    """Decode audio to stereo float32 `[2, N]` for Demucs vocal isolation (cancelable)."""
    import numpy as np

    check_job_canceled(job_id)
    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "0",
            "-i",
            str(audio_path),
            "-f",
            "f32le",
            "-acodec",
            "pcm_f32le",
            "-ac",
            "2",
            "-ar",
            str(target_sr),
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
                interleaved = np.frombuffer(stdout_bytes, dtype=np.float32).copy()
                n_frames = len(interleaved) // 2
                if n_frames > 0:
                    return interleaved[: n_frames * 2].reshape(n_frames, 2).T.copy()
        except subprocess.TimeoutExpired:
            terminate_process_tree(proc)
        finally:
            if job_id:
                unregister_job_process(job_id, proc)

    check_job_canceled(job_id)
    import librosa

    wav, _ = librosa.load(str(audio_path), sr=target_sr, mono=False)
    if wav.ndim == 1:
        wav = np.stack([wav, wav], axis=0)
    elif wav.shape[0] > 2:
        wav = wav[:2]
    return np.ascontiguousarray(wav, dtype=np.float32)


def find_cached_vocal_stem(track_id: str) -> Optional[Path]:
    """Return an existing cached isolated vocal stem for `track_id` if present on disk."""
    if not track_id:
        return None

    # 1. Direct check in persistent mixer_stems folder
    track_dir = CACHE_MIXER_STEMS_DIR / track_id
    for fname in ("vocals.flac", "vocals.wav", "vocals.mp3"):
        cand = track_dir / fname
        if cand.exists() and cand.stat().st_size > 4096:
            return cand

    # 2. Check SQLite `track_stems` table (handles portable paths cleanly)
    try:
        with db_session() as conn:
            row = conn.execute(
                "SELECT stems_json, status FROM track_stems WHERE track_id = ?",
                (track_id,),
            ).fetchone()
        if row and str(row["status"]) == "completed" and row["stems_json"]:
            stems_map = json.loads(row["stems_json"])
            if isinstance(stems_map, dict):
                v_rel = stems_map.get("vocals")
                if isinstance(v_rel, str) and v_rel.strip():
                    v_path = resolve_storage_path(v_rel)
                    if v_path.exists() and v_path.stat().st_size > 4096:
                        return v_path
    except Exception:
        pass

    return None


def _select_vocal_device() -> str:
    try:
        import torch

        if torch.cuda.is_available():
            _ = (torch.zeros(1, device="cuda") + 1).item()
            return "cuda"
    except Exception:
        pass
    return "cpu"


def _isolate_vocals_demucs_16k(
    audio_path: Path,
    *,
    job_id: Optional[str] = None,
) -> Optional[np.ndarray]:
    """Extract clean mono 16 kHz vocal waveform in-memory via Demucs `htdemucs`."""
    import numpy as np
    from scipy.signal import resample_poly

    configure_model_cache_env()
    check_job_canceled(job_id)

    device_str = _select_vocal_device()
    try:
        import torch
        from demucs.apply import apply_model
        from demucs.pretrained import get_model
    except Exception as exc:
        logger.debug("Demucs unavailable for vocal isolation (%s).", exc)
        return None

    for attempt_device in ([device_str, "cpu"] if device_str == "cuda" else ["cpu"]):
        model = None
        try:
            with _vocal_demucs_lock:
                check_job_canceled(job_id)
                logger.info("Running Demucs htdemucs vocal isolation on %s for %s...", attempt_device, audio_path.name)
                model = get_model("htdemucs")
                model.eval()
                model.to(torch.device(attempt_device))
                sr = int(getattr(model, "samplerate", 44100))

                stereo = _decode_stereo_44k(audio_path, target_sr=sr, job_id=job_id)
                check_job_canceled(job_id)

                wav_tensor = torch.from_numpy(stereo).unsqueeze(0).to(torch.device(attempt_device))
                ref = wav_tensor.mean(dim=1)
                ref_mean = ref.mean()
                ref_std = ref.std() + 1e-8
                wav_norm = (wav_tensor - ref_mean) / ref_std

                with torch.no_grad():
                    sources = apply_model(
                        model,
                        wav_norm,
                        device=torch.device(attempt_device),
                        shifts=1,
                        split=True,
                        overlap=0.25,
                        progress=False,
                    )[0]

                source_names = list(getattr(model, "sources", ["drums", "bass", "other", "vocals"]))
                vocals_idx = source_names.index("vocals") if "vocals" in source_names else 3
                vocals_stereo = (sources[vocals_idx] * ref_std + ref_mean).detach().cpu().numpy()  # [2, N]
                del wav_tensor, wav_norm, sources
            check_job_canceled(job_id)

            vocals_mono = np.mean(vocals_stereo, axis=0).astype(np.float32)
            # Resample cleanly from sr (44100) -> 16000 Hz
            from math import gcd

            g = gcd(sr, 16000)
            up = 16000 // g
            down = sr // g
            vocals_16k = resample_poly(vocals_mono, up, down).astype(np.float32)
            # Gentle peak guard
            peak = float(np.max(np.abs(vocals_16k))) if vocals_16k.size else 0.0
            if peak > 0.99:
                vocals_16k = vocals_16k * (0.95 / peak)
            return np.ascontiguousarray(vocals_16k, dtype=np.float32)
        except JobCanceledError:
            raise
        except RuntimeError as exc:
            if attempt_device == "cuda" and "out of memory" in str(exc).lower():
                logger.warning("CUDA OOM during Demucs vocal isolation; falling back to CPU.")
                continue
            logger.warning("Demucs vocal isolation failed on %s (%s).", attempt_device, exc)
            return None
        except Exception as exc:
            logger.warning("Demucs vocal isolation failed on %s (%s).", attempt_device, exc)
            return None
        finally:
            if model is not None:
                del model
            gc.collect()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass

    return None


def _enhance_vocals_bandpass_16k(full_16k: np.ndarray, sr: int = 16000) -> np.ndarray:
    """Lightweight fallback vocal emphasis (bandpass 180–4200 Hz) if Demucs is unavailable."""
    import numpy as np
    from scipy.signal import butter, sosfiltfilt

    if full_16k.size < 64:
        return full_16k
    try:
        sos = butter(4, [180.0 / (0.5 * sr), 4200.0 / (0.5 * sr)], btype="bandpass", output="sos")
        filtered = sosfiltfilt(sos, full_16k).astype(np.float32)
        return np.ascontiguousarray(filtered, dtype=np.float32)
    except Exception:
        return full_16k


def prepare_vocal_audio_16k(
    track_id: str,
    audio_path: Path,
    *,
    job_id: Optional[str] = None,
    allow_demucs: bool = True,
) -> tuple[np.ndarray, float, str]:
    """
    Obtain clean 16 kHz mono vocal audio for Whisper transcription & VAD envelope analysis.

    Returns `(vocal_16k_float32, duration_sec, vocal_source)` where `vocal_source` is
    `"cached_stem"`, `"demucs_htdemucs"`, or `"bandpass_fallback"`.
    """
    check_job_canceled(job_id)

    # 1. Instant reuse of cached 6-stem vocals.flac if available
    cached = find_cached_vocal_stem(track_id)
    if cached is not None:
        logger.info("Reusing cached vocal stem for track=%s (%s).", track_id, cached.name)
        wav = decode_audio_16k_mono(cached, job_id=job_id)
        if wav.size > 0:
            return wav, float(wav.size) / 16000.0, "cached_stem"

    # 2. Fast in-memory Demucs htdemucs vocal isolation (GPU-accelerated, zero accompaniment bleed)
    if allow_demucs:
        isolated = _isolate_vocals_demucs_16k(audio_path, job_id=job_id)
        if isolated is not None and isolated.size > 0:
            return isolated, float(isolated.size) / 16000.0, "demucs_htdemucs"

    # 3. Resilient full-mix bandpass fallback
    full = decode_audio_16k_mono(audio_path, job_id=job_id)
    enhanced = _enhance_vocals_bandpass_16k(full, sr=16000)
    return enhanced, float(enhanced.size) / 16000.0, "bandpass_fallback"


def _merge_intervals(
    intervals: list[tuple[float, float]],
    *,
    merge_gap_sec: float = 1.0,
    min_dur_sec: float = 0.2,
) -> list[tuple[float, float]]:
    if not intervals:
        return []
    ordered = sorted(
        [(max(0.0, float(s)), max(float(s), float(e))) for s, e in intervals if e > s],
        key=lambda x: x[0],
    )
    if not ordered:
        return []
    merged: list[tuple[float, float]] = [ordered[0]]
    for s, e in ordered[1:]:
        ps, pe = merged[-1]
        if s <= pe + merge_gap_sec:
            merged[-1] = (ps, max(pe, e))
        else:
            merged.append((s, e))
    return [(round(s, 3), round(e, 3)) for s, e in merged if (e - s) >= min_dur_sec]


def extract_vocal_activity_envelope(
    vocal_16k: np.ndarray,
    *,
    sr: int = 16000,
    duration_sec: Optional[float] = None,
    is_isolated_vocal: bool = True,
) -> dict[str, Any]:
    """
    Build a high-precision Vocal Activity Timeline (`vocal_segments`) and verified
    non-vocal instrumental breaks (`non_vocal_gaps`) from 16 kHz vocal audio.

    Combines:
    - Bundled ONNX Silero VAD (`faster_whisper.vad.get_speech_timestamps`)
    - Vocal-band (`250–3400 Hz`) RMS energy envelope (catches sustained sung notes
      while suppressing quiet Demucs stem bleed during solos/intros).
    """
    import numpy as np
    from scipy.signal import butter, sosfiltfilt

    eff_dur = float(duration_sec) if (duration_sec and duration_sec > 0) else (float(vocal_16k.size) / float(sr))
    if vocal_16k.size < sr // 4 or eff_dur <= 0.25:
        return {
            "duration_sec": round(eff_dur, 3),
            "vocal_segments": [],
            "non_vocal_gaps": [(0.0, round(eff_dur, 3), "intro")] if eff_dur >= 2.0 else [],
            "rms_hop_sec": 0.05,
            "rms_envelope": [],
            "rms_active_threshold": 0.01,
        }

    # 1. Vocal-band RMS envelope (50ms hop, 100ms window) in 250–3400 Hz singing core
    try:
        sos = butter(4, [250.0 / (0.5 * sr), 3400.0 / (0.5 * sr)], btype="bandpass", output="sos")
        vb_audio = sosfiltfilt(sos, vocal_16k).astype(np.float32)
    except Exception:
        vb_audio = vocal_16k

    hop_samples = int(sr * 0.05)  # 50 ms
    win_samples = int(sr * 0.10)  # 100 ms
    n_frames = max(1, 1 + max(0, vb_audio.size - win_samples) // hop_samples)
    rms = np.zeros(n_frames, dtype=np.float32)
    for i in range(n_frames):
        s_idx = i * hop_samples
        frame = vb_audio[s_idx : s_idx + win_samples]
        if frame.size > 0:
            rms[i] = float(np.sqrt(np.mean(frame * frame) + 1e-12))

    # Smooth lightly over 3 frames (150ms) to suppress transient bleed clicks
    if n_frames >= 3:
        kernel = np.array([0.25, 0.5, 0.25], dtype=np.float32)
        rms_smooth = np.convolve(rms, kernel, mode="same")
    else:
        rms_smooth = rms

    positive_rms = rms_smooth[rms_smooth > 1e-5]
    p90 = float(np.percentile(positive_rms, 90)) if positive_rms.size > 0 else 0.05
    p15 = float(np.percentile(positive_rms, 15)) if positive_rms.size > 0 else 0.002

    # Threshold separating genuine singing from quiet reverb/instrument bleed
    if is_isolated_vocal:
        active_thresh = max(0.010, p90 * 0.14, p15 * 2.2)
        bleed_floor = max(0.006, p90 * 0.085)
    else:
        active_thresh = max(0.020, p90 * 0.24, p15 * 2.6)
        bleed_floor = max(0.010, p90 * 0.14)

    # 2. Silero VAD speech/singing intervals via bundled ONNX model in faster_whisper
    vad_spans: list[tuple[float, float]] = []
    try:
        from faster_whisper.vad import VadOptions, get_speech_timestamps

        vad_opts = VadOptions(
            threshold=0.28 if is_isolated_vocal else 0.42,
            neg_threshold=0.16 if is_isolated_vocal else 0.25,
            min_speech_duration_ms=240,
            min_silence_duration_ms=650,
            speech_pad_ms=140,
        )
        raw_ts = get_speech_timestamps(vocal_16k, vad_options=vad_opts, sampling_rate=sr)
        for item in raw_ts:
            st = max(0.0, float(item["start"]) / float(sr))
            en = min(eff_dur, float(item["end"]) / float(sr))
            if en - st < 0.20:
                continue
            # Verify span actually has vocal-band energy above bleed floor (kills guitar/cymbal bleed!)
            f0 = max(0, min(n_frames - 1, int(st / 0.05)))
            f1 = max(f0 + 1, min(n_frames, int(en / 0.05) + 1))
            span_p80 = float(np.percentile(rms_smooth[f0:f1], 80))
            if span_p80 >= bleed_floor:
                vad_spans.append((st, en))
    except Exception as exc:
        logger.debug("Silero VAD pass skipped (%s); relying on vocal-band RMS envelope.", exc)

    # 3. Sustained vocal-RMS spans (catches long belted/held singing notes that speech VAD misses)
    rms_spans: list[tuple[float, float]] = []
    if is_isolated_vocal:
        in_span = False
        s_frame = 0
        for i, val in enumerate(rms_smooth):
            if val >= active_thresh and not in_span:
                in_span = True
                s_frame = i
            elif val < bleed_floor and in_span:
                in_span = False
                st = s_frame * 0.05
                en = i * 0.05
                if en - st >= 0.35:
                    rms_spans.append((st, en))
        if in_span:
            st = s_frame * 0.05
            en = min(eff_dur, n_frames * 0.05)
            if en - st >= 0.35:
                rms_spans.append((st, en))

    # 4. Fuse Silero VAD + vocal-RMS spans, tightening leading/trailing silence tails
    combined_raw = vad_spans + rms_spans
    merged = _merge_intervals(combined_raw, merge_gap_sec=1.05, min_dur_sec=0.28)

    # Trim dead silence at edges of each merged vocal span using bleed_floor
    tightened: list[tuple[float, float]] = []
    for st, en in merged:
        f0 = max(0, min(n_frames - 1, int(st / 0.05)))
        f1 = max(f0 + 1, min(n_frames, int(en / 0.05) + 1))
        seg_rms = rms_smooth[f0:f1]
        active_indices = np.where(seg_rms >= bleed_floor)[0]
        if active_indices.size == 0:
            continue
        t_st = max(0.0, (f0 + int(active_indices[0])) * 0.05 - 0.06)
        t_en = min(eff_dur, (f0 + int(active_indices[-1]) + 1) * 0.05 + 0.08)
        if t_en - t_st >= 0.25:
            tightened.append((round(t_st, 3), round(t_en, 3)))

    vocal_segments = _merge_intervals(tightened, merge_gap_sec=0.95, min_dur_sec=0.25)

    # 5. Extract verified non-vocal gaps (>= 2.0s) for intro / interlude / outro detection
    non_vocal_gaps: list[tuple[float, float, str]] = []
    if not vocal_segments:
        if eff_dur >= 2.0:
            non_vocal_gaps.append((0.0, round(eff_dur, 3), "intro"))
    else:
        first_v = vocal_segments[0][0]
        if first_v >= 2.0:
            non_vocal_gaps.append((0.0, round(first_v, 3), "intro"))
        for idx in range(len(vocal_segments) - 1):
            g_start = vocal_segments[idx][1]
            g_end = vocal_segments[idx + 1][0]
            if g_end - g_start >= 2.0:
                non_vocal_gaps.append((round(g_start, 3), round(g_end, 3), "interlude"))
        last_v = vocal_segments[-1][1]
        if eff_dur - last_v >= 2.0:
            non_vocal_gaps.append((round(last_v, 3), round(eff_dur, 3), "outro"))

    return {
        "duration_sec": round(eff_dur, 3),
        "vocal_segments": vocal_segments,
        "non_vocal_gaps": non_vocal_gaps,
        "rms_hop_sec": 0.05,
        "rms_envelope": [round(float(x), 5) for x in rms_smooth.tolist()],
        "rms_active_threshold": round(float(active_thresh), 5),
    }
