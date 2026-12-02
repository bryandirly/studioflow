"""
StudioFlow Phase 4 — High-Precision 3-Stage 6-Stem Separation & Selective Stem Export.

Quality Modes:
- `clean` (Default — 3-Stage Precision Cascade):
  1. Stage 1/3 — Ultra-Clean Vocal Isolation:
     Uses `audio-separator` (`model_bs_roformer_ep_317_sdr_12.9755.ckpt` with overlap=4 on CUDA,
     `UVR-MDX-NET-Inst_HQ_3.onnx` on CPU/fallback, or Demucs `htdemucs_ft` shifts=2) to split
     into crisp `vocals` and a vocal-free `instrumental`.
  2. Stage 2/3 — High-Precision Drums & Bass Isolation (`htdemucs_ft`):
     Runs Demucs `htdemucs_ft` (`shifts=2, overlap=0.25`) strictly on Stage 1's vocal-free
     `instrumental` to extract clean `drums`, `bass`, and a vocal/drum/bass-free `harmonic_residual`.
  3. Stage 3/3 — Dedicated Harmonic Split (Piano, Guitar, Other):
     Runs `BS-Roformer-SW.ckpt` (6-stem BS-RoFormer, cached in `storage/models/audio-separator/`)
     strictly on `harmonic_residual` to extract clean `piano` and `guitar`, deriving `other` as the
     phase-aligned STFT residual with soft non-negativity clamping (falling back to `htdemucs_6s`
     with `shifts=4, overlap=0.35` on CUDA if unavailable), followed by gentle smoothed STFT
     cross-masking & `-45 dB` bleed-tail cleanup.
- `fast` (Quick Single-Pass):
  Single-pass Demucs `htdemucs_6s` (`shifts=1, overlap=0.25`).

All 6 final stems are sample-locked to identical length at 44.1 kHz, encoded into an isolated
staging folder (`storage/cache/mixer_stems/{track_id}_staging_{job_id}/`), verified, and
atomically swapped into `storage/cache/mixer_stems/{track_id}/` so live playback is never
interrupted or corrupted while re-separating. Heavy inference runs inside a dedicated child
Python subprocess (`app.workers.stem_worker`) so FastAPI's event loop and GIL never block.
"""

from __future__ import annotations

from datetime import datetime, timezone
import gc
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from typing import TYPE_CHECKING, Any, Optional
import zipfile

if TYPE_CHECKING:
    import numpy as np

from app.config import (
    BACKEND_DIR,
    CACHE_MIXER_STEMS_DIR,
    CACHE_STEMS_DIR,
    MODELS_AUDIO_SEPARATOR_DIR,
    STORAGE_DIR,
    configure_model_cache_env,
    ensure_storage_dirs,
    resolve_storage_path,
)
from app.database import db_session
from app.routers.health import find_binary
from app.schemas import StemInfoResponse, TrackStemsResponse
from app.services.cache_manager import (
    delete_track_mixer_stems,
    mark_active_cache_path,
    remove_stem_temp_dir,
)
from app.services.detailed_chords import _decode_stereo_wav, _demucs_lock, _write_wav_atomic
from app.services.job_queue import (
    JobCanceledError,
    check_job_canceled,
    is_job_canceled,
    register_job_process,
    terminate_process_tree,
    unregister_job_process,
    update_job,
)

logger = logging.getLogger("studioflow.stems")

STEM_ORDER: tuple[str, ...] = ("vocals", "drums", "bass", "piano", "guitar", "other")
STEM_LABELS: dict[str, str] = {
    "vocals": "Vocals",
    "drums": "Drums",
    "bass": "Bass",
    "piano": "Piano",
    "guitar": "Guitar",
    "other": "Other",
}

STAGE1_ROFORMER_MODEL = "model_bs_roformer_ep_317_sdr_12.9755.ckpt"
STAGE1_MDX_MODEL = "UVR-MDX-NET-Inst_HQ_3.onnx"
STAGE3_ROFORMER_SW_MODEL = "BS-Roformer-SW.ckpt"


def sanitize_filename(name: str, fallback: str = "StudioFlow Track") -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\r\n]+', " ", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    return cleaned[:96] if cleaned else fallback


def _select_torch_device() -> str:
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "cpu"


def _load_demucs_named(model_name: str, device_str: str) -> Any:
    configure_model_cache_env()
    import torch
    from demucs.pretrained import get_model

    logger.info("Loading Demucs %s on %s...", model_name, device_str)
    model = get_model(model_name)
    model.eval()
    model.to(torch.device(device_str))
    return model


def _apply_demucs_model_waveform(
    model_name: str,
    stereo: np.ndarray,
    device_str: str,
    *,
    shifts: int = 1,
    overlap: float = 0.25,
) -> tuple[dict[str, np.ndarray], int]:
    """Run any Demucs model lazily on a `[2, N]` float32 waveform and free memory immediately."""
    import numpy as np
    import torch
    from demucs.apply import apply_model

    with _demucs_lock:
        model = _load_demucs_named(model_name, device_str)
        try:
            sr = int(getattr(model, "samplerate", 44100))
            wav_tensor = torch.from_numpy(np.ascontiguousarray(stereo, dtype=np.float32)).unsqueeze(0).to(
                torch.device(device_str)
            )
            ref = wav_tensor.mean(dim=1)
            ref_mean = ref.mean()
            ref_std = ref.std() + 1e-8
            wav_norm = (wav_tensor - ref_mean) / ref_std

            with torch.no_grad():
                sources = apply_model(
                    model,
                    wav_norm,
                    device=torch.device(device_str),
                    shifts=max(1, int(shifts)),
                    split=True,
                    overlap=float(overlap),
                    progress=False,
                )[0]
            sources_np = (sources * ref_std + ref_mean).detach().cpu().numpy()
            source_names = list(getattr(model, "sources", list(STEM_ORDER)))
            del wav_tensor, wav_norm, sources
        finally:
            del model
            gc.collect()
            if device_str == "cuda":
                torch.cuda.empty_cache()

    stem_arrays: dict[str, np.ndarray] = {}
    for idx, name in enumerate(source_names):
        if idx < sources_np.shape[0]:
            stem_arrays[str(name).lower()] = sources_np[idx]
    return stem_arrays, sr


def run_htdemucs_6s_arrays(
    audio_path: Path,
    device_str: str,
    *,
    shifts: int = 1,
    overlap: float = 0.25,
) -> tuple[dict[str, np.ndarray], int]:
    """Run Demucs `htdemucs_6s` lazily on `audio_path`."""
    stereo = _decode_stereo_wav(audio_path, target_sr=44100)
    return _apply_demucs_model_waveform(
        "htdemucs_6s",
        stereo,
        device_str=device_str,
        shifts=shifts,
        overlap=overlap,
    )


def _match_stage1_outputs(output_files: list[str], out_dir: Path) -> tuple[Optional[Path], Optional[Path]]:
    """Resolve Vocals and Instrumental output files returned by `audio-separator`."""
    vocals_path: Optional[Path] = None
    inst_path: Optional[Path] = None
    for raw_item in output_files:
        p = Path(raw_item)
        if not p.is_absolute():
            p = out_dir / p
        if not p.exists():
            continue
        low = p.name.lower()
        if (
            "instrument" in low
            or "no_vocal" in low
            or "no vocal" in low
            or "(other)" in low
        ):
            inst_path = p
        elif "vocal" in low:
            vocals_path = p
    return vocals_path, inst_path


def _run_stage1_vocal_isolation(
    audio_path: Path,
    staging_dir: Path,
    device_str: str,
) -> tuple[np.ndarray, np.ndarray, int, str]:
    """
    Stage 1 of 2-Stage Clean Cascade:
    Splits input audio into ultra-clean `vocals` and vocal-free `instrumental`.
    Primary: `audio-separator` (`model_bs_roformer_ep_317_sdr_12.9755.ckpt` on CUDA,
             `UVR-MDX-NET-Inst_HQ_3.onnx` on CPU/fallback).
    Fallback: Demucs `htdemucs_ft` (`shifts=2, overlap=0.25`).
    Returns `(vocals_stereo, instrumental_stereo, sample_rate, stage1_label)`.
    """
    import numpy as np

    ensure_storage_dirs()
    configure_model_cache_env()
    target_sr = 44100

    # Primary: audio-separator (BS-RoFormer on CUDA, MDX-Net ONNX on CPU/fallback)
    try:
        import torch
        from audio_separator.separator import Separator

        stage1_dir = staging_dir / "stage1"
        stage1_dir.mkdir(parents=True, exist_ok=True)

        candidates = (
            [
                (STAGE1_ROFORMER_MODEL, "BS-RoFormer (12.97 SDR)"),
                (STAGE1_MDX_MODEL, "UVR-MDX-NET Inst HQ3"),
            ]
            if device_str == "cuda"
            else [
                (STAGE1_MDX_MODEL, "UVR-MDX-NET Inst HQ3"),
                (STAGE1_ROFORMER_MODEL, "BS-RoFormer (12.97 SDR)"),
            ]
        )

        # Decode once to a clean 44.1kHz WAV input so audio-separator never struggles with container quirks
        stage1_in_wav = staging_dir / "stage1_input.wav"
        orig_stereo = _decode_stereo_wav(audio_path, target_sr=target_sr)
        _write_wav_atomic(stage1_in_wav, orig_stereo, target_sr)

        for model_filename, model_label in candidates:
            sep = None
            try:
                logger.info(
                    "Stage 1: Running audio-separator (%s) on %s...",
                    model_filename,
                    device_str.upper(),
                )
                with _demucs_lock:
                    sep = Separator(
                        log_level=logging.WARNING,
                        model_file_dir=str(MODELS_AUDIO_SEPARATOR_DIR),
                        output_dir=str(stage1_dir),
                        output_format="WAV",
                        normalization_threshold=0.99,
                        amplification_threshold=0.0,
                        use_autocast=(device_str == "cuda"),
                        mdxc_params={
                            "segment_size": 256,
                            "override_model_segment_size": False,
                            "batch_size": 2 if device_str == "cuda" else 1,
                            "overlap": 4 if device_str == "cuda" else 2,
                            "pitch_shift": 0,
                        },
                    )
                    sep.load_model(model_filename=model_filename)
                    out_files = sep.separate(str(stage1_in_wav))

                vocals_p, inst_p = _match_stage1_outputs(out_files, stage1_dir)
                if vocals_p is not None and inst_p is not None:
                    vocals_np = _decode_stereo_wav(vocals_p, target_sr=target_sr)
                    inst_np = _decode_stereo_wav(inst_p, target_sr=target_sr)
                    # Clean Stage 1 raw WAVs immediately
                    stage1_in_wav.unlink(missing_ok=True)
                    vocals_p.unlink(missing_ok=True)
                    inst_p.unlink(missing_ok=True)
                    logger.info("Stage 1 complete via %s.", model_label)
                    return vocals_np, inst_np, target_sr, model_label
                logger.warning(
                    "audio-separator (%s) did not return both vocals and instrumental files: %s",
                    model_filename,
                    out_files,
                )
            except Exception as model_exc:
                logger.warning(
                    "Stage 1 model %s failed (%s); trying next Stage 1 candidate...",
                    model_filename,
                    model_exc,
                )
            finally:
                if sep is not None:
                    try:
                        del sep
                    except Exception:
                        pass
                gc.collect()
                if device_str == "cuda":
                    torch.cuda.empty_cache()

        stage1_in_wav.unlink(missing_ok=True)
    except Exception as exc:
        logger.warning(
            "audio-separator unavailable (%s); falling back Stage 1 to Demucs htdemucs_ft.",
            exc,
        )

    # Fallback Stage 1: Demucs htdemucs_ft (`shifts=2`, much cleaner vocals than 6-stem)
    logger.info("Stage 1 fallback: Running Demucs htdemucs_ft (shifts=2) on %s...", device_str.upper())
    orig_stereo = _decode_stereo_wav(audio_path, target_sr=target_sr)
    ft_stems, sr = _apply_demucs_model_waveform(
        "htdemucs_ft",
        orig_stereo,
        device_str=device_str,
        shifts=2,
        overlap=0.25,
    )
    vocals_np = ft_stems["vocals"]
    inst_np = ft_stems["drums"] + ft_stems["bass"] + ft_stems["other"]
    return vocals_np, inst_np, sr, "Demucs htdemucs_ft"


def _derive_clamped_other_residual(
    harmonic_residual: np.ndarray,
    piano: np.ndarray,
    guitar: np.ndarray,
    sr: int,
) -> np.ndarray:
    """
    Derive `other` as the phase-aligned residual `harmonic_residual - piano - guitar`
    with STFT soft non-negativity magnitude clamping so `|other| <= |harmonic_residual|`
    in every bin (zero phasing boost, zero distortion, preserves strings/synths/brass).
    """
    import numpy as np
    from scipy.ndimage import uniform_filter1d
    from scipy.signal import istft, stft

    n = min(harmonic_residual.shape[1], piano.shape[1], guitar.shape[1])
    if n < 4096:
        return np.clip(harmonic_residual[:, :n] - piano[:, :n] - guitar[:, :n], -1.0, 1.0).astype(
            np.float32
        )

    nperseg = 2048
    noverlap = 1536
    out_channels: list[np.ndarray] = []
    for ch in range(2):
        _, _, zh = stft(harmonic_residual[ch, :n], fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        _, _, zp = stft(piano[ch, :n], fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        _, _, zg = stft(guitar[ch, :n], fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        zr = zh - zp - zg
        mag_h = np.abs(zh)
        mag_r = np.abs(zr)
        scale = np.minimum(1.0, mag_h / (mag_r + 1e-8)).astype(np.float32)
        scale = uniform_filter1d(scale, size=3, axis=1, mode="nearest")
        _, rec = istft(zr * scale, fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        out_channels.append(rec[:n].astype(np.float32))
    return np.stack(out_channels, axis=0)


def _match_stage3_sw_outputs(output_files: list[str], out_dir: Path) -> dict[str, Path]:
    """Map BS-Roformer-SW output filenames to canonical stem keys."""
    found: dict[str, Path] = {}
    for raw_item in output_files:
        p = Path(raw_item)
        if not p.is_absolute():
            p = out_dir / p
        if not p.exists():
            continue
        low = p.name.lower()
        for key in ("piano", "guitar", "other"):
            if f"({key})" in low or f"_{key}_" in low:
                found[key] = p
                break
    return found


def _run_stage3_harmonic_split(
    harmonic_residual: np.ndarray,
    sr: int,
    staging_dir: Path,
    device_str: str,
) -> tuple[dict[str, np.ndarray], int, str]:
    """
    Stage 3/3 of Clean Cascade:
    Splits the vocal-free, drum-free, bass-free `harmonic_residual` into
    `piano`, `guitar`, and `other`.
    Primary: `BS-Roformer-SW.ckpt` (6-stem BS-RoFormer, extracting piano & guitar
             and deriving phase-aligned clamped `other`).
    Fallback: Demucs `htdemucs_6s` (`shifts=4, overlap=0.35` on CUDA / `shifts=2` on CPU)
              strictly on `harmonic_residual`, discarding its dummy vocals/drums/bass.
    """
    import numpy as np

    ensure_storage_dirs()
    configure_model_cache_env()

    # Primary: BS-Roformer-SW.ckpt via audio-separator
    try:
        import torch
        from audio_separator.separator import Separator

        stage3_dir = staging_dir / "stage3_sw"
        stage3_dir.mkdir(parents=True, exist_ok=True)
        stage3_in_wav = staging_dir / "stage3_harmonic_input.wav"
        _write_wav_atomic(stage3_in_wav, harmonic_residual, sr)

        sep = None
        try:
            logger.info(
                "Stage 3: Running audio-separator (%s) on %s...",
                STAGE3_ROFORMER_SW_MODEL,
                device_str.upper(),
            )
            with _demucs_lock:
                sep = Separator(
                    log_level=logging.WARNING,
                    model_file_dir=str(MODELS_AUDIO_SEPARATOR_DIR),
                    output_dir=str(stage3_dir),
                    output_format="WAV",
                    normalization_threshold=0.99,
                    amplification_threshold=0.0,
                    use_autocast=(device_str == "cuda"),
                    mdxc_params={
                        "segment_size": 256,
                        "override_model_segment_size": False,
                        "batch_size": 2 if device_str == "cuda" else 1,
                        "overlap": 4 if device_str == "cuda" else 2,
                        "pitch_shift": 0,
                    },
                )
                sep.load_model(model_filename=STAGE3_ROFORMER_SW_MODEL)
                out_files = sep.separate(str(stage3_in_wav))

            mapped = _match_stage3_sw_outputs(out_files, stage3_dir)
            if "piano" in mapped and "guitar" in mapped:
                piano_np = _decode_stereo_wav(mapped["piano"], target_sr=sr)
                guitar_np = _decode_stereo_wav(mapped["guitar"], target_sr=sr)
                # Align before residual subtraction
                n_ref = harmonic_residual.shape[1]
                aligned_pg = _align_stem_lengths(
                    {"piano": piano_np, "guitar": guitar_np}, n_ref
                )
                other_np = _derive_clamped_other_residual(
                    harmonic_residual,
                    aligned_pg["piano"],
                    aligned_pg["guitar"],
                    sr,
                )
                stage3_in_wav.unlink(missing_ok=True)
                shutil.rmtree(stage3_dir, ignore_errors=True)
                logger.info("Stage 3 complete via BS-RoFormer-SW.")
                return (
                    {
                        "piano": aligned_pg["piano"],
                        "guitar": aligned_pg["guitar"],
                        "other": other_np,
                    },
                    sr,
                    "BS-RoFormer-SW",
                )
            logger.warning(
                "BS-Roformer-SW did not return piano/guitar outputs: %s; falling back to htdemucs_6s.",
                out_files,
            )
        finally:
            if sep is not None:
                try:
                    del sep
                except Exception:
                    pass
            stage3_in_wav.unlink(missing_ok=True)
            shutil.rmtree(stage3_dir, ignore_errors=True)
            gc.collect()
            if device_str == "cuda":
                torch.cuda.empty_cache()
    except Exception as exc:
        logger.warning(
            "Stage 3 BS-Roformer-SW unavailable (%s); falling back to htdemucs_6s on harmonic residual.",
            exc,
        )

    # Fallback Stage 3: High-shift htdemucs_6s strictly on clean harmonic_residual
    shifts = 4 if device_str == "cuda" else 2
    overlap = 0.35 if device_str == "cuda" else 0.25
    logger.info(
        "Stage 3 fallback: Running Demucs htdemucs_6s (shifts=%d, overlap=%.2f) on %s...",
        shifts,
        overlap,
        device_str.upper(),
    )
    inst_stems, sr3 = _apply_demucs_model_waveform(
        "htdemucs_6s",
        harmonic_residual,
        device_str=device_str,
        shifts=shifts,
        overlap=overlap,
    )
    out_sr = sr3 or sr
    return (
        {
            "piano": inst_stems["piano"],
            "guitar": inst_stems["guitar"],
            "other": inst_stems["other"],
        },
        out_sr,
        f"Demucs htdemucs_6s (shifts={shifts})",
    )


def _apply_soft_bleed_cleanup(
    stem_arrays: dict[str, np.ndarray],
    sr: int,
) -> dict[str, np.ndarray]:
    """
    Apply gentle, artifact-free soft spectral cross-masking & `-45 dB` bleed-tail gate
    across melodic sibling stems (`piano`, `guitar`, `other`).
    - Shared stereo magnitude mask preserves stereo width and phase coherence.
    - Leaves dominant musical harmonics (`dominance >= 0.28`) untouched at exact gain `1.0`.
    - Softly attenuates only quiet cross-bleed tails (soft floor `0.10`, smoothed in time
      and frequency) so soloed Piano sounds cleaner while retaining natural sustain.
    """
    import numpy as np
    from scipy.ndimage import uniform_filter1d
    from scipy.signal import istft, stft

    siblings = [name for name in ("piano", "guitar", "other") if name in stem_arrays]
    if len(siblings) < 2:
        return stem_arrays

    n_samples = min(stem_arrays[name].shape[1] for name in siblings)
    if n_samples < 4096:
        return stem_arrays

    nperseg = 2048
    noverlap = 1536  # 75% overlap for smooth Hann COLA reconstruction

    stfts_l: dict[str, np.ndarray] = {}
    stfts_r: dict[str, np.ndarray] = {}
    mags: dict[str, np.ndarray] = {}

    for name in siblings:
        sig = stem_arrays[name][:, :n_samples]
        _, _, zl = stft(sig[0], fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        _, _, zr = stft(sig[1], fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        stfts_l[name] = zl
        stfts_r[name] = zr
        # Stereo RMS magnitude [F, T]
        mags[name] = np.sqrt(0.5 * (np.abs(zl) ** 2 + np.abs(zr) ** 2) + 1e-16).astype(np.float32)

    total_mag = np.zeros_like(mags[siblings[0]])
    for name in siblings:
        total_mag += mags[name]
    total_mag += 1e-8

    # Soft dominance threshold + -45 dB bleed-tail gate (10^(-45/20) ≈ 0.00562)
    dom_knee = 0.28
    min_soft_gain = 0.10
    gate_db_ratio = 10.0 ** (-45.0 / 20.0)

    cleaned = dict(stem_arrays)
    for name in siblings:
        mag = mags[name]
        peak_mag = float(np.max(mag))
        if peak_mag < 1e-7:
            continue

        ratio = mag / total_mag
        # Gentle temporal (5-frame ~58ms) & spectral (3-bin) smoothing to prevent musical noise
        ratio_smooth = uniform_filter1d(ratio, size=5, axis=1, mode="nearest")
        ratio_smooth = uniform_filter1d(ratio_smooth, size=3, axis=0, mode="nearest")

        # Smoothstep ramp from `min_soft_gain` (at ratio=0) to `1.0` (at ratio>=dom_knee)
        t = np.clip(ratio_smooth / dom_knee, 0.0, 1.0)
        dom_gain = min_soft_gain + (1.0 - min_soft_gain) * (t * t * (3.0 - 2.0 * t))

        # Ultra-quiet -45 dB tail cleanup (only where signal is both very quiet AND non-dominant)
        quiet_thresh = peak_mag * gate_db_ratio
        mag_smooth = uniform_filter1d(mag, size=7, axis=1, mode="nearest")
        q_t = np.clip(mag_smooth / (quiet_thresh + 1e-10), 0.0, 1.0)
        tail_gain = 0.08 + 0.92 * (q_t * q_t * (3.0 - 2.0 * q_t))

        # Combine gently: full gain where stem dominates, smooth suppression in quiet bleed pockets
        final_mask = np.where(ratio_smooth >= 0.40, 1.0, np.minimum(dom_gain, tail_gain)).astype(np.float32)

        _, rec_l = istft(stfts_l[name] * final_mask, fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        _, rec_r = istft(stfts_r[name] * final_mask, fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)

        out_stereo = np.stack([rec_l[:n_samples], rec_r[:n_samples]], axis=0).astype(np.float32)
        cleaned[name] = out_stereo

    return cleaned


def _align_stem_lengths(
    stem_arrays: dict[str, np.ndarray],
    target_samples: int,
) -> dict[str, np.ndarray]:
    """Ensure every stem has identical `[2, target_samples]` shape for sample-locked playback."""
    import numpy as np

    aligned: dict[str, np.ndarray] = {}
    for name, arr in stem_arrays.items():
        if arr.ndim == 1:
            arr = np.stack([arr, arr], axis=0)
        elif arr.shape[0] > 2:
            arr = arr[:2]
        cur = arr.shape[1]
        if cur > target_samples:
            aligned[name] = np.ascontiguousarray(arr[:, :target_samples], dtype=np.float32)
        elif cur < target_samples:
            pad = target_samples - cur
            aligned[name] = np.ascontiguousarray(
                np.pad(arr, ((0, 0), (0, pad)), mode="constant"),
                dtype=np.float32,
            )
        else:
            aligned[name] = np.ascontiguousarray(arr, dtype=np.float32)
    return aligned


def _encode_wav_to_flac(wav_path: Path, flac_path: Path) -> None:
    """Encode raw PCM WAV to sample-accurate zero-priming-drift lossless FLAC via FFmpeg."""
    ffmpeg_bin = find_binary("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("FFmpeg is required to encode lossless FLAC stems.")

    flac_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_flac = flac_path.with_suffix(f".{os.getpid()}.tmp.flac")
    cmd = [
        ffmpeg_bin,
        "-y",
        "-nostdin",
        "-v",
        "error",
        "-i",
        str(wav_path),
        "-c:a",
        "flac",
        "-compression_level",
        "5",
        str(tmp_flac),
    ]
    try:
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False)
        if proc.returncode != 0 or not tmp_flac.exists() or tmp_flac.stat().st_size == 0:
            raise RuntimeError(f"FFmpeg FLAC encode failed: {(proc.stderr or '').strip()[:300]}")
        os.replace(tmp_flac, flac_path)
    except Exception:
        tmp_flac.unlink(missing_ok=True)
        raise


def _set_stems_status_db(
    track_id: str,
    status: str,
    error: Optional[str] = None,
    quality: Optional[str] = None,
) -> None:
    now = datetime.now(timezone.utc).isoformat()
    q_val = quality if quality in ("clean", "fast") else "clean"
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO track_stems (
                track_id, model_name, separation_quality, stems_json, status, error, created_at, updated_at
            )
            VALUES (?, 'htdemucs_6s', ?, '{}', ?, ?, ?, ?)
            ON CONFLICT(track_id) DO UPDATE SET
                status = excluded.status,
                error = excluded.error,
                updated_at = excluded.updated_at
            """,
            (track_id, q_val, status, error, now, now),
        )


def get_track_stems_db(track_id: str) -> TrackStemsResponse:
    with db_session() as conn:
        row = conn.execute(
            "SELECT * FROM track_stems WHERE track_id = ?",
            (track_id,),
        ).fetchone()

    if row is None:
        return TrackStemsResponse(track_id=track_id, status="idle")

    row_keys = set(row.keys())
    try:
        raw_map = json.loads(row["stems_json"] or "{}")
        if not isinstance(raw_map, dict):
            raw_map = {}
    except Exception:
        raw_map = {}

    stems_list: list[StemInfoResponse] = []
    total_bytes = 0
    for name in STEM_ORDER:
        meta = raw_map.get(name)
        if not isinstance(meta, dict):
            continue
        rel_path = meta.get("path")
        if not rel_path:
            continue
        try:
            abs_path = resolve_storage_path(str(rel_path))
        except ValueError:
            continue
        if not abs_path.exists() or not abs_path.is_file():
            continue
        try:
            size_bytes = int(abs_path.stat().st_size)
        except OSError:
            size_bytes = int(meta.get("bytes") or 0)
        total_bytes += size_bytes
        stems_list.append(
            StemInfoResponse(
                name=name,
                label=STEM_LABELS.get(name, name.title()),
                bytes=size_bytes,
                mb=round(size_bytes / (1024 * 1024), 2),
                format=str(meta.get("format") or abs_path.suffix.lstrip(".") or "flac"),
                stream_url=f"/api/tracks/{track_id}/stems/{name}",
            )
        )

    status = str(row["status"] or "idle")
    if status == "completed" and len(stems_list) == 0:
        status = "idle"

    separation_quality = (
        str(row["separation_quality"] or "fast")
        if "separation_quality" in row_keys
        else "fast"
    )
    pipeline_label = (
        str(row["pipeline_label"])
        if "pipeline_label" in row_keys and row["pipeline_label"]
        else ("Single-Pass Demucs htdemucs_6s" if separation_quality == "fast" else None)
    )

    return TrackStemsResponse(
        track_id=track_id,
        model_name=str(row["model_name"] or "htdemucs_6s"),
        separation_quality=separation_quality,
        pipeline_label=pipeline_label,
        status=status,
        error=row["error"],
        stems=stems_list,
        total_bytes=total_bytes,
        total_mb=round(total_bytes / (1024 * 1024), 2),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def get_saved_stem_path(track_id: str, stem_name: str) -> Optional[Path]:
    """Return resolved absolute path to a persisted mixer stem if available on disk."""
    clean_stem = (stem_name or "").strip().lower()
    if clean_stem not in STEM_LABELS:
        return None
    with db_session() as conn:
        row = conn.execute(
            "SELECT stems_json, status FROM track_stems WHERE track_id = ?",
            (track_id,),
        ).fetchone()
    if row is not None and row["stems_json"]:
        try:
            raw_map = json.loads(row["stems_json"])
            entry = raw_map.get(clean_stem) if isinstance(raw_map, dict) else None
            if isinstance(entry, dict) and entry.get("path"):
                candidate = resolve_storage_path(str(entry["path"]))
                if candidate.exists() and candidate.is_file():
                    return candidate
        except Exception:
            pass

    fallback = CACHE_MIXER_STEMS_DIR / track_id / f"{clean_stem}.flac"
    if fallback.exists() and fallback.is_file():
        return fallback
    return None


def delete_track_stems_and_db(track_id: str) -> dict[str, int | float]:
    """Delete persisted mixer stems on disk AND remove the SQLite `track_stems` row."""
    result = delete_track_mixer_stems(track_id)
    with db_session() as conn:
        conn.execute("DELETE FROM track_stems WHERE track_id = ?", (track_id,))
    return result


def _atomic_swap_mixer_dir(
    staging_out_dir: Path,
    target_dir: Path,
    backup_dir: Path,
) -> None:
    """
    Atomically promote `staging_out_dir` into `target_dir` so live stems are NEVER
    partially written or missing while separation runs. Falls back cleanly to per-file
    atomic `os.replace` if Windows/WSL2 DrvFs holds a transient reader lock on `target_dir`.
    """
    if backup_dir.exists():
        shutil.rmtree(backup_dir, ignore_errors=True)

    swapped = False
    for attempt in range(3):
        try:
            if target_dir.exists():
                os.replace(target_dir, backup_dir)
            try:
                os.replace(staging_out_dir, target_dir)
                swapped = True
                break
            except Exception:
                # Roll back immediately if promoting staging dir fails
                if backup_dir.exists() and not target_dir.exists():
                    try:
                        os.replace(backup_dir, target_dir)
                    except Exception:
                        pass
                raise
        except PermissionError:
            if attempt < 2:
                time.sleep(0.25)
                continue
            logger.warning(
                "Directory rename blocked by transient file lock on %s; using per-file atomic replace.",
                target_dir.name,
            )
            break

    if not swapped:
        target_dir.mkdir(parents=True, exist_ok=True)
        for flac_file in sorted(staging_out_dir.glob("*.flac")):
            dst = target_dir / flac_file.name
            os.replace(flac_file, dst)
        shutil.rmtree(staging_out_dir, ignore_errors=True)
    elif backup_dir.exists():
        shutil.rmtree(backup_dir, ignore_errors=True)


def run_stem_separation_subprocess(
    job_id: str,
    track_id: str,
    quality: str = "clean",
) -> None:
    """
    Launch stem separation in an isolated child Python subprocess (`app.workers.stem_worker`)
    so PyTorch / NumPy / FFmpeg never contend for FastAPI's GIL or block audio streaming,
    and user cancellation terminates the process tree cleanly.
    """
    import threading

    check_job_canceled(job_id)
    norm_quality = "fast" if quality == "fast" else "clean"
    cmd = [
        sys.executable,
        "-m",
        "app.workers.stem_worker",
        "--job",
        job_id,
        "--track",
        track_id,
        "--quality",
        norm_quality,
    ]
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    logger.info("Launching isolated stem worker subprocess for job=%s track=%s (%s)", job_id, track_id, norm_quality)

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

    def _drain() -> None:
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
                        logger.info("[stem_worker] %s", clean)
        except Exception:
            pass

    reader = threading.Thread(target=_drain, daemon=True)
    reader.start()

    try:
        while proc.poll() is None:
            if is_job_canceled(job_id):
                terminate_process_tree(proc)
                raise JobCanceledError("Canceled by user.")
            time.sleep(0.25)
        returncode = proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        terminate_process_tree(proc)
        returncode = -9
    finally:
        unregister_job_process(job_id, proc)
        reader.join(timeout=2.0)

    if is_job_canceled(job_id):
        raise JobCanceledError("Canceled by user.")

    if returncode != 0:
        # Ensure job row reflects failure if the subprocess exited unexpectedly (e.g., OOM/SIGKILL)
        with db_session() as conn:
            row = conn.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None or row["status"] not in ("completed", "failed", "canceled"):
            summary = tail_lines[-1] if tail_lines else f"Stem worker exited with code {returncode}."
            update_job(
                job_id,
                status="failed",
                message=summary[:390],
                error_message=summary[:390],
                track_id=track_id,
            )
        raise RuntimeError(f"Stem worker subprocess failed (exit code {returncode}).")


def run_stem_separation_job(
    job_id: str,
    track_id: str,
    quality: str = "clean",
) -> None:
    """
    Execute 6-stem separation (`clean` 3-stage precision cascade or `fast` single-pass),
    encode all 6 sample-locked lossless `.flac` stems into an isolated staging folder,
    verify them, and atomically swap into `storage/cache/mixer_stems/{track_id}/`.
    Unconditionally deletes all temporary `.wav` and staging directories in `finally:`.
    """
    import numpy as np
    import soundfile as sf

    configure_model_cache_env()
    ensure_storage_dirs()
    norm_quality = "fast" if quality == "fast" else "clean"

    # Preserve existing completed stems in DB while re-separating so live playback & UI never break!
    existing_before = get_track_stems_db(track_id)
    has_existing_completed = (
        existing_before.status == "completed" and len(existing_before.stems) == 6
    )
    if not has_existing_completed:
        _set_stems_status_db(track_id, "running", None, quality=norm_quality)

    staging_dir = CACHE_STEMS_DIR / f"mixstage_{track_id}_{job_id}"
    staging_dir.mkdir(parents=True, exist_ok=True)
    mark_active_cache_path(staging_dir)

    staging_out_dir = CACHE_MIXER_STEMS_DIR / f"{track_id}_staging_{job_id}"
    backup_dir = CACHE_MIXER_STEMS_DIR / f"{track_id}_old_{job_id}"
    target_dir = CACHE_MIXER_STEMS_DIR / track_id

    try:
        with db_session() as conn:
            track_row = conn.execute(
                "SELECT id, title, file_path FROM tracks WHERE id = ?",
                (track_id,),
            ).fetchone()
        if track_row is None:
            raise RuntimeError("Track not found in database.")

        title = str(track_row["title"])
        audio_path = resolve_storage_path(str(track_row["file_path"]))
        if not audio_path.exists():
            raise RuntimeError("Local audio file is missing on disk.")

        device_str = _select_torch_device()

        if norm_quality == "clean":
            # Stage 1/3: Ultra-Clean Vocal Isolation (BS-RoFormer 12.97 SDR overlap=4 / MDX-Net / htdemucs_ft)
            update_job(
                job_id,
                status="running",
                progress=8,
                message=f'Stage 1/3: Isolating vocals for "{title}" ({device_str.upper()})...',
                track_id=track_id,
            )
            vocals_np, instrumental_np, sr, stage1_label = _run_stage1_vocal_isolation(
                audio_path=audio_path,
                staging_dir=staging_dir,
                device_str=device_str,
            )
            target_samples = vocals_np.shape[1]

            # Stage 2/3: High-Precision Drums & Bass Isolation (`htdemucs_ft` shifts=2 on vocal-free instrumental)
            update_job(
                job_id,
                status="running",
                progress=38,
                message=f'Stage 2/3: Extracting drums & bass for "{title}"...',
                track_id=track_id,
            )
            ft_stems, sr2 = _apply_demucs_model_waveform(
                "htdemucs_ft",
                instrumental_np,
                device_str=device_str,
                shifts=2,
                overlap=0.25,
            )
            sr = sr2 or sr
            drums_np = ft_stems["drums"]
            bass_np = ft_stems["bass"]
            harmonic_residual_np = ft_stems["other"]
            del instrumental_np, ft_stems
            gc.collect()

            # Stage 3/3: Dedicated Harmonic Split (BS-RoFormer-SW or high-shift htdemucs_6s on harmonic_residual)
            update_job(
                job_id,
                status="running",
                progress=64,
                message=f'Stage 3/3: Separating piano, guitar & other for "{title}"...',
                track_id=track_id,
            )
            harmonic_stems, sr3, stage3_label = _run_stage3_harmonic_split(
                harmonic_residual=harmonic_residual_np,
                sr=sr,
                staging_dir=staging_dir,
                device_str=device_str,
            )
            sr = sr3 or sr
            del harmonic_residual_np
            gc.collect()

            raw_six: dict[str, np.ndarray] = {
                "vocals": vocals_np,
                "drums": drums_np,
                "bass": bass_np,
                "piano": harmonic_stems["piano"],
                "guitar": harmonic_stems["guitar"],
                "other": harmonic_stems["other"],
            }
            aligned_six = _align_stem_lengths(raw_six, target_samples)

            update_job(
                job_id,
                status="running",
                progress=80,
                message=f'Refining piano & instrument isolation for "{title}"...',
                track_id=track_id,
            )
            stem_arrays = _apply_soft_bleed_cleanup(aligned_six, sr)
            model_name_db = f"3stage:{stage1_label}+htdemucs_ft+{stage3_label}"
            pipeline_label = f"{stage1_label} → htdemucs_ft → {stage3_label} (3-Stage Clean)"
        else:
            # Fast Mode: Single-pass htdemucs_6s (`shifts=1`)
            update_job(
                job_id,
                status="running",
                progress=12,
                message=f'Running fast single-pass 6-stem separation for "{title}" ({device_str.upper()})...',
                track_id=track_id,
            )
            raw_six, sr = run_htdemucs_6s_arrays(
                audio_path,
                device_str=device_str,
                shifts=1,
                overlap=0.25,
            )
            first_arr = next(iter(raw_six.values()))
            stem_arrays = _align_stem_lengths(raw_six, first_arr.shape[1])
            model_name_db = "htdemucs_6s"
            pipeline_label = "Demucs htdemucs_6s (Fast Single-Pass)"

        update_job(
            job_id,
            status="running",
            progress=84,
            message=f'Encoding 6 sample-aligned lossless stems for "{title}"...',
            track_id=track_id,
        )

        # Encode into isolated staging directory (NEVER touch live target_dir until all 6 pass verification)
        staging_out_dir.mkdir(parents=True, exist_ok=True)
        stems_payload: dict[str, dict[str, Any]] = {}
        verified_frames: set[int] = set()

        ordered_present = [name for name in STEM_ORDER if name in stem_arrays]
        if len(ordered_present) != 6:
            raise RuntimeError(
                f"Expected 6 stems from separation, got {len(ordered_present)}: {ordered_present}"
            )

        for idx, stem_name in enumerate(ordered_present):
            tmp_wav = staging_dir / f"{stem_name}.wav"
            staged_flac = staging_out_dir / f"{stem_name}.flac"
            _write_wav_atomic(tmp_wav, stem_arrays[stem_name], sr)
            _encode_wav_to_flac(tmp_wav, staged_flac)
            tmp_wav.unlink(missing_ok=True)

            info = sf.info(str(staged_flac))
            size_bytes = int(staged_flac.stat().st_size)
            if size_bytes <= 0 or info.frames <= 0:
                raise RuntimeError(f"Encoded stem '{stem_name}' failed verification (empty file).")
            verified_frames.add(int(info.frames))

            final_flac = target_dir / f"{stem_name}.flac"
            rel_path = final_flac.relative_to(STORAGE_DIR).as_posix()
            stems_payload[stem_name] = {
                "path": rel_path,
                "bytes": size_bytes,
                "format": "flac",
            }
            pct = 84 + int(((idx + 1) / len(ordered_present)) * 13)
            update_job(
                job_id,
                status="running",
                progress=min(97, pct),
                message=f'Encoded {STEM_LABELS.get(stem_name, stem_name)} stem ({idx + 1}/{len(ordered_present)})...',
                track_id=track_id,
            )

        if len(verified_frames) != 1:
            raise RuntimeError(f"Stem frame counts are misaligned across 6 stems: {verified_frames}")

        # Atomic swap staging_out_dir -> target_dir, then persist new DB metadata & updated_at version token
        _atomic_swap_mixer_dir(staging_out_dir, target_dir, backup_dir)

        now = datetime.now(timezone.utc).isoformat()
        with db_session() as conn:
            conn.execute(
                """
                INSERT INTO track_stems (
                    track_id, model_name, separation_quality, pipeline_label,
                    stems_json, status, error, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, 'completed', NULL, ?, ?)
                ON CONFLICT(track_id) DO UPDATE SET
                    model_name = excluded.model_name,
                    separation_quality = excluded.separation_quality,
                    pipeline_label = excluded.pipeline_label,
                    stems_json = excluded.stems_json,
                    status = 'completed',
                    error = NULL,
                    updated_at = excluded.updated_at
                """,
                (
                    track_id,
                    model_name_db,
                    norm_quality,
                    pipeline_label,
                    json.dumps(stems_payload),
                    now,
                    now,
                ),
            )

        total_mb = sum(item["bytes"] for item in stems_payload.values()) / (1024 * 1024)
        mode_tag = "Clean 3-Stage" if norm_quality == "clean" else "Fast"
        update_job(
            job_id,
            status="completed",
            progress=100,
            message=f'Separated 6 stems ({mode_tag}) for "{title}" ({total_mb:.1f} MB ready for Mixer).',
            track_id=track_id,
        )
    except Exception as exc:
        logger.exception("6-stem separation failed for track=%s", track_id)
        if not has_existing_completed:
            _set_stems_status_db(track_id, "failed", str(exc)[:300], quality=norm_quality)
        raise
    finally:
        # Unconditionally delete all temporary WAV files and any unpromoted staging folder
        try:
            remove_stem_temp_dir(staging_dir)
        except Exception as cleanup_exc:
            logger.warning("Failed to clean stem staging dir %s: %s", staging_dir, cleanup_exc)
        if staging_out_dir.exists():
            shutil.rmtree(staging_out_dir, ignore_errors=True)
        if backup_dir.exists():
            shutil.rmtree(backup_dir, ignore_errors=True)


def isolate_single_stem_temp(
    track_id: str,
    audio_path: Path,
    instrument: str,
    device_str: str,
    job_id: str,
) -> tuple[Path, Path]:
    """
    On-demand single-instrument isolation inside a temporary folder under `storage/cache/stems/`.
    Caller MUST delete `temp_dir` in `finally:`.
    Returns `(stem_wav_path, temp_dir)`.
    """
    clean_inst = instrument.strip().lower()
    if clean_inst not in STEM_LABELS:
        raise ValueError(f"Unsupported stem instrument: {instrument}")

    ensure_storage_dirs()
    temp_dir = CACHE_STEMS_DIR / f"sheet_{track_id}_{job_id}"
    temp_dir.mkdir(parents=True, exist_ok=True)
    mark_active_cache_path(temp_dir)

    if clean_inst == "vocals":
        vocals_np, _, sr, _ = _run_stage1_vocal_isolation(
            audio_path=audio_path,
            staging_dir=temp_dir,
            device_str=device_str,
        )
        out_wav = temp_dir / "vocals.wav"
        _write_wav_atomic(out_wav, vocals_np, sr)
        return out_wav, temp_dir

    stem_arrays, sr = run_htdemucs_6s_arrays(audio_path, device_str=device_str, shifts=1)
    if clean_inst not in stem_arrays:
        raise RuntimeError(f"Demucs htdemucs_6s did not output expected stem '{clean_inst}'.")

    out_wav = temp_dir / f"{clean_inst}.wav"
    _write_wav_atomic(out_wav, stem_arrays[clean_inst], sr)
    return out_wav, temp_dir


def _convert_stem_to_format(src_path: Path, dst_path: Path, fmt: str) -> None:
    ffmpeg_bin = find_binary("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("FFmpeg is required to export audio stems.")

    if fmt == "mp3":
        codec_args = ["-c:a", "libmp3lame", "-q:a", "2"]
    elif fmt == "wav":
        codec_args = ["-c:a", "pcm_s16le"]
    else:
        raise ValueError(f"Unsupported export format: {fmt}")

    cmd = [
        ffmpeg_bin,
        "-y",
        "-nostdin",
        "-v",
        "error",
        "-i",
        str(src_path),
        *codec_args,
        str(dst_path),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False)
    if proc.returncode != 0 or not dst_path.exists() or dst_path.stat().st_size == 0:
        raise RuntimeError(f"FFmpeg stem conversion failed: {(proc.stderr or '').strip()[:300]}")


def export_selected_stems(
    track_id: str,
    track_title: str,
    selected_stems: list[str],
    mode: str,
    fmt: str,
) -> tuple[Path, str, str, Path]:
    """
    Export selected stems for download:
    - 1 stem -> single `.mp3` or `.wav`
    - 2+ stems & `mode='separate'` -> `.zip` archive containing each stem in `fmt`
    - 2+ stems & `mode='merged'` -> FFmpeg `amix` custom backing mix (`normalize=0` + soft limiter)
    """
    ensure_storage_dirs()
    ffmpeg_bin = find_binary("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("FFmpeg is missing. Install FFmpeg to export stems.")

    requested_set = {s.strip().lower() for s in selected_stems if s and s.strip()}
    if not requested_set:
        raise ValueError("Select at least one stem to download.")

    invalid = [s for s in requested_set if s not in STEM_LABELS]
    if invalid:
        raise ValueError(f"Invalid stem name(s): {', '.join(sorted(invalid))}")

    ordered_paths: list[tuple[str, Path]] = []
    for name in STEM_ORDER:
        if name not in requested_set:
            continue
        stem_path = get_saved_stem_path(track_id, name)
        if stem_path is None:
            raise FileNotFoundError(
                f"Stem '{STEM_LABELS[name]}' is not separated yet for this track."
            )
        ordered_paths.append((name, stem_path))

    if not ordered_paths:
        raise FileNotFoundError("No separated stems are available for this track.")

    safe_title = sanitize_filename(track_title)
    temp_dir = Path(tempfile.mkdtemp(prefix=f"export_{track_id[:8]}_", dir=str(CACHE_STEMS_DIR)))
    mark_active_cache_path(temp_dir)
    media_type = "audio/mpeg" if fmt == "mp3" else "audio/wav"

    try:
        if len(ordered_paths) == 1:
            stem_name, src_path = ordered_paths[0]
            stem_label = STEM_LABELS[stem_name]
            filename = f"{safe_title} - {stem_label}.{fmt}"
            out_path = temp_dir / filename
            _convert_stem_to_format(src_path, out_path, fmt)
            return out_path, filename, media_type, temp_dir

        if mode == "separate":
            zip_filename = f"{safe_title} - Selected Stems.zip"
            zip_path = temp_dir / zip_filename
            with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_STORED) as zf:
                for stem_name, src_path in ordered_paths:
                    stem_label = STEM_LABELS[stem_name]
                    entry_name = f"{safe_title} - {stem_label}.{fmt}"
                    converted = temp_dir / entry_name
                    _convert_stem_to_format(src_path, converted, fmt)
                    zf.write(converted, arcname=entry_name)
                    converted.unlink(missing_ok=True)
            return zip_path, zip_filename, "application/zip", temp_dir

        mix_filename = f"{safe_title} - Custom Mix.{fmt}"
        mix_path = temp_dir / mix_filename
        input_args: list[str] = []
        filter_inputs: list[str] = []
        for idx, (_, src_path) in enumerate(ordered_paths):
            input_args.extend(["-i", str(src_path)])
            filter_inputs.append(f"[{idx}:a]")

        filter_complex = (
            f"{''.join(filter_inputs)}"
            f"amix=inputs={len(ordered_paths)}:duration=longest:dropout_transition=0:normalize=0,"
            f"alimiter=limit=0.95:attack=5:release=50[out]"
        )
        codec_args = (
            ["-c:a", "libmp3lame", "-q:a", "2"]
            if fmt == "mp3"
            else ["-c:a", "pcm_s16le"]
        )
        cmd = [
            ffmpeg_bin,
            "-y",
            "-nostdin",
            "-v",
            "error",
            *input_args,
            "-filter_complex",
            filter_complex,
            "-map",
            "[out]",
            *codec_args,
            str(mix_path),
        ]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False)
        if proc.returncode != 0 or not mix_path.exists() or mix_path.stat().st_size == 0:
            raise RuntimeError(f"FFmpeg custom stem mix failed: {(proc.stderr or '').strip()[:300]}")
        return mix_path, mix_filename, media_type, temp_dir
    except Exception:
        remove_stem_temp_dir(temp_dir)
        raise
