"""
StudioFlow Phase 3 — Detailed Hybrid Chord Pipeline (Demucs + BTC + CQT Extensions + Bass Inversions).

Used exclusively when the user selects `Detailed` chord detection mode:
1. Separates clean harmonic content (`bass + other`, removing vocals & drums) and isolated
   `bass` via Demucs `htdemucs`, cached locally under `/storage/cache/stems/{track_id}/`
   (model weights cached inside `/storage/models/torch/`). Falls back cleanly to librosa
   HPSS + low-pass bass extraction if Demucs cannot run.
2. Refines BTC 170-class harmonic predictions with high-resolution CQT chroma scoring for
   extended harmonies (`add9`, `9`, `maj9`, `m9`, `11`, `m11`, `13`, `7sus4`, `7b9`, `7#9`)
   when upper-extension pitch classes have clear harmonic prominence.
3. Analyzes the isolated bass stem (`C1..B3` low-register CQT) per beat to attach accurate
   slash-chord inversions and pedal basses (e.g., `C/E`, `G/B`, `F/G`, `Am7/G`).
"""

from __future__ import annotations

import gc
import logging
import os
from pathlib import Path
import subprocess
import threading
from typing import TYPE_CHECKING, Any, Optional

if TYPE_CHECKING:
    import numpy as np

from app.config import (
    CACHE_MIXER_STEMS_DIR,
    CACHE_STEMS_DIR,
    configure_model_cache_env,
    ensure_storage_dirs,
)
from app.routers.health import find_binary
from app.schemas import ChordSegmentResponse
from app.services.cache_manager import mark_active_cache_path
from app.services.job_queue import (
    JobCanceledError,
    check_job_canceled,
    register_job_process,
    terminate_process_tree,
    unregister_job_process,
)

logger = logging.getLogger("studioflow.detailed_chords")

_demucs_lock = threading.Lock()

NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
_NOTE_TO_PC = {
    "C": 0, "B#": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3,
    "E": 4, "Fb": 4, "F": 5, "E#": 5, "F#": 6, "Gb": 6, "G": 7,
    "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11, "Cb": 11,
}


def _decode_stereo_wav(
    audio_path: Path,
    target_sr: int = 44100,
    job_id: Optional[str] = None,
) -> np.ndarray:
    """Decode audio reliably to stereo float32 `[2, N]` via FFmpeg (cancelable & bounded)."""
    import numpy as np

    check_job_canceled(job_id)
    ffmpeg_bin = find_binary("ffmpeg")
    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-v",
            "error",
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
            logger.warning("FFmpeg decode timed out for %s; falling back to librosa.", audio_path.name)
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


def _load_demucs_model(device_str: str) -> Any:
    configure_model_cache_env()
    import torch
    from demucs.pretrained import get_model

    logger.info("Loading Demucs htdemucs on %s for Detailed chord isolation...", device_str)
    model = get_model("htdemucs")
    model.eval()
    model.to(torch.device(device_str))
    return model


def _write_wav_atomic(path: Path, data: np.ndarray, sr: int) -> None:
    import numpy as np
    import soundfile as sf

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{os.getpid()}.tmp.wav")
    try:
        # soundfile expects [samples, channels]
        audio_out = data.T if data.ndim == 2 and data.shape[0] <= 2 else data
        peak = float(np.max(np.abs(audio_out))) if audio_out.size else 0.0
        if peak > 0.98:
            audio_out = audio_out * (0.95 / peak)
        sf.write(str(tmp), np.ascontiguousarray(audio_out, dtype=np.float32), sr, subtype="PCM_16")
        os.replace(tmp, path)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def separate_harmonic_and_bass(
    track_id: str,
    audio_path: Path,
    device_str: str,
    job_id: Optional[str] = None,
) -> tuple[Path, Path, str, Path]:
    """
    Isolate clean harmonic (`bass + other`) and `bass` stems inside a dedicated
    per-job temporary folder `/storage/cache/stems/{track_id}_{job_id}/`.
    The caller MUST delete `stem_dir` inside a `try ... finally` block once chord
    analysis completes or fails.
    Returns `(harmonic_path, bass_path, separator_engine, stem_dir)`.
    """
    import numpy as np

    ensure_storage_dirs()
    folder_name = f"{track_id}_{job_id}" if job_id else f"{track_id}_{os.getpid()}"
    stem_dir = CACHE_STEMS_DIR / folder_name
    stem_dir.mkdir(parents=True, exist_ok=True)
    mark_active_cache_path(stem_dir)

    harmonic_path = stem_dir / "harmonic.wav"
    bass_path = stem_dir / "bass.wav"

    # Fast-path: If 6-stem lossless mixer stems already exist, sum purely harmonic stems
    # (`piano + guitar + other + bass`, zero vocals & zero drums) directly!
    check_job_canceled(job_id)
    mixer_dir = CACHE_MIXER_STEMS_DIR / track_id
    if mixer_dir.is_dir():
        try:
            import soundfile as sf

            cached_bass = next(
                (mixer_dir / f for f in ("bass.flac", "bass.wav") if (mixer_dir / f).exists()),
                None,
            )
            cached_harm_files = [
                p
                for name in ("piano", "guitar", "other", "bass")
                for p in (mixer_dir / f"{name}.flac", mixer_dir / f"{name}.wav")
                if p.exists()
            ]
            # Deduplicate by stem prefix in case both .flac and .wav exist
            seen_stems: set[str] = set()
            unique_harm_files: list[Path] = []
            for p in cached_harm_files:
                if p.stem not in seen_stems:
                    seen_stems.add(p.stem)
                    unique_harm_files.append(p)
            if cached_bass is not None and len(unique_harm_files) >= 2:
                bass_data, bass_sr = sf.read(str(cached_bass), dtype="float32", always_2d=True)
                min_len = bass_data.shape[0]
                parts: list[np.ndarray] = []
                for hp in unique_harm_files:
                    check_job_canceled(job_id)
                    arr, h_sr = sf.read(str(hp), dtype="float32", always_2d=True)
                    if h_sr != bass_sr:
                        parts = []
                        break
                    min_len = min(min_len, arr.shape[0])
                    parts.append(arr)
                if parts and min_len > bass_sr // 2:
                    harm_mix = np.zeros((min_len, bass_data.shape[1]), dtype=np.float32)
                    for arr in parts:
                        harm_mix += arr[:min_len, : harm_mix.shape[1]]
                    _write_wav_atomic(bass_path, bass_data[:min_len].T, bass_sr)
                    _write_wav_atomic(harmonic_path, harm_mix.T, bass_sr)
                    logger.info(
                        "Reused cached vocal/drum-free 6-stem harmonic+bass mix for track=%s (%d stems).",
                        track_id,
                        len(parts),
                    )
                    return harmonic_path, bass_path, "cached_6stem_harmonic", stem_dir
        except JobCanceledError:
            raise
        except Exception as exc:
            logger.debug("Cached 6-stem reuse skipped (%s); falling back to Demucs htdemucs.", exc)

    # Primary: Demucs htdemucs (removes vocals & drums cleanly; unloaded immediately after caching WAVs to keep RAM low)
    check_job_canceled(job_id)
    try:
        import torch
        from demucs.apply import apply_model

        with _demucs_lock:
            check_job_canceled(job_id)
            model = _load_demucs_model(device_str)
            try:
                sr = int(getattr(model, "samplerate", 44100))
                stereo = _decode_stereo_wav(audio_path, target_sr=sr, job_id=job_id)  # [2, N]
                check_job_canceled(job_id)

                wav_tensor = torch.from_numpy(stereo).unsqueeze(0).to(torch.device(device_str))
                ref = wav_tensor.mean(dim=1)
                ref_mean = ref.mean()
                ref_std = ref.std() + 1e-8
                wav_norm = (wav_tensor - ref_mean) / ref_std

                with torch.no_grad():
                    sources = apply_model(
                        model,
                        wav_norm,
                        device=torch.device(device_str),
                        shifts=1,
                        split=True,
                        overlap=0.25,
                        progress=False,
                    )[0]
                sources = (sources * ref_std + ref_mean).detach().cpu().numpy()  # [S, 2, N]
                source_names = list(getattr(model, "sources", ["drums", "bass", "other", "vocals"]))
                del wav_tensor, wav_norm
            finally:
                del model
                gc.collect()
                if device_str == "cuda":
                    torch.cuda.empty_cache()

        check_job_canceled(job_id)
        bass_idx = source_names.index("bass") if "bass" in source_names else 1
        other_idx = source_names.index("other") if "other" in source_names else 2

        bass_wav = sources[bass_idx]
        other_wav = sources[other_idx]
        harmonic_wav = bass_wav + other_wav

        _write_wav_atomic(bass_path, bass_wav, sr)
        _write_wav_atomic(harmonic_path, harmonic_wav, sr)

        logger.info("Demucs htdemucs separated temp harmonic & bass stems for track=%s on %s.", track_id, device_str)
        return harmonic_path, bass_path, "demucs_htdemucs", stem_dir
    except JobCanceledError:
        raise
    except Exception as exc:
        logger.warning(
            "Demucs separation failed (%s); falling back to librosa HPSS harmonic/bass isolation.",
            exc,
        )

    # Fallback: librosa HPSS harmonic isolation + low-pass bass extraction
    check_job_canceled(job_id)
    import librosa
    from scipy.signal import butter, sosfiltfilt

    wav, sr = librosa.load(str(audio_path), sr=22050, mono=True)
    check_job_canceled(job_id)
    harmonic_mono = librosa.effects.harmonic(wav, margin=2.5).astype(np.float32)

    # Low-pass filter (< 230 Hz) to isolate fundamental bass energy
    sos = butter(4, 230.0 / (0.5 * sr), btype="low", output="sos")
    bass_mono = sosfiltfilt(sos, harmonic_mono).astype(np.float32)

    check_job_canceled(job_id)
    _write_wav_atomic(harmonic_path, harmonic_mono, sr)
    _write_wav_atomic(bass_path, bass_mono, sr)
    return harmonic_path, bass_path, "hpss_fallback", stem_dir


def _parse_chord_root_qual(symbol: str) -> tuple[Optional[int], str, str]:
    clean = symbol.strip()
    if not clean or clean in ("N", "X", "-"):
        return None, "", ""
    base = clean.split("/", 1)[0]
    root = base[:2] if len(base) >= 2 and base[1] in ("#", "b") else base[:1]
    qual = base[len(root) :]
    return _NOTE_TO_PC.get(root), root, qual


def _chord_tone_intervals(qual: str) -> set[int]:
    """Return pitch-class intervals belonging to a chord quality (for inversion validation)."""
    q = qual.lower()
    if q.startswith("dim7"):
        return {0, 3, 6, 9}
    if q.startswith("m7b5") or q.startswith("hdim"):
        return {0, 3, 6, 10}
    if q.startswith("dim"):
        return {0, 3, 6}
    if q.startswith("aug"):
        return {0, 4, 8}
    if q.startswith("sus2"):
        return {0, 2, 7}
    if q.startswith("sus4") or q.startswith("7sus4"):
        return {0, 5, 7, 10} if "7" in q else {0, 5, 7}
    if q.startswith("mmaj7"):
        return {0, 3, 7, 11}
    if q.startswith("m6"):
        return {0, 3, 7, 9}
    if q.startswith("m11"):
        return {0, 3, 7, 10, 2, 5}
    if q.startswith("m9"):
        return {0, 3, 7, 10, 2}
    if q.startswith("m7"):
        return {0, 3, 7, 10}
    if q.startswith("m"):
        return {0, 3, 7}
    if q.startswith("maj9"):
        return {0, 4, 7, 11, 2}
    if q.startswith("maj7"):
        return {0, 4, 7, 11}
    if q.startswith("add9"):
        return {0, 4, 7, 2}
    if q.startswith("13"):
        return {0, 4, 7, 10, 2, 9}
    if q.startswith("11"):
        return {0, 4, 7, 10, 2, 5}
    if q.startswith("9"):
        return {0, 4, 7, 10, 2}
    if q.startswith("7b9"):
        return {0, 4, 7, 10, 1}
    if q.startswith("7#9"):
        return {0, 4, 7, 10, 3}
    if q.startswith("7"):
        return {0, 4, 7, 10}
    if q.startswith("6"):
        return {0, 4, 7, 9}
    return {0, 4, 7}


def _extract_beat_chroma_and_bass(
    chords: list[ChordSegmentResponse],
    harmonic_path: Path,
    bass_path: Path,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Compute per-beat harmonic CQT chroma `[N, 12]`, low-register bass pitch-class energy
    `[N, 12]`, strict fundamental-octave (`C1..B2`) bass pitch-class energy `[N, 12]`,
    and bass RMS energy `[N]`.
    """
    import numpy as np
    import librosa

    n_beats = len(chords)
    if n_beats == 0:
        return np.zeros((0, 12)), np.zeros((0, 12)), np.zeros((0, 12)), np.zeros((0,))

    sr = 22050
    hop = 512

    harm_wav, _ = librosa.load(str(harmonic_path), sr=sr, mono=True)
    harm_chroma = librosa.feature.chroma_cqt(
        y=harm_wav,
        sr=sr,
        hop_length=hop,
        fmin=librosa.note_to_hz("C2"),
        n_octaves=5,
        bins_per_octave=36,
        norm=None,
    )  # [12, T_h]
    harm_times = librosa.frames_to_time(np.arange(harm_chroma.shape[1]), sr=sr, hop_length=hop)

    bass_wav, _ = librosa.load(str(bass_path), sr=sr, mono=True)
    # Low-register CQT strictly C1 (32.7 Hz) to B3 (246.9 Hz), 3 octaves x 36 bins
    bass_cqt = np.abs(
        librosa.cqt(
            y=bass_wav,
            sr=sr,
            hop_length=hop,
            fmin=librosa.note_to_hz("C1"),
            n_bins=108,
            bins_per_octave=36,
        )
    )  # [108, T_b]
    # Fold 36-bin/oct low-register CQT into 12 pitch classes with strong fundamental weighting
    # (C1..B2 fundamental octaves strongly outweigh C3..B3 overtones to avoid 5th-harmonic ghost inversions!)
    bass_pc_frames = np.zeros((12, bass_cqt.shape[1]), dtype=np.float32)
    bass_fund_frames = np.zeros((12, bass_cqt.shape[1]), dtype=np.float32)
    octave_weights = (1.30, 1.05, 0.32)
    for oct_idx, w in enumerate(octave_weights):
        for pc in range(12):
            center = oct_idx * 36 + pc * 3
            lo = max(0, center - 1)
            hi = min(108, center + 2)
            # Peak pick across the 3 micro-bins around exact semitone pitch
            band_peak = np.max(bass_cqt[lo:hi], axis=0)
            bass_pc_frames[pc] += w * band_peak
            if oct_idx < 2:
                bass_fund_frames[pc] += w * band_peak

    bass_rms_frames = librosa.feature.rms(y=bass_wav, frame_length=2048, hop_length=hop)[0]
    bass_times = librosa.frames_to_time(np.arange(bass_pc_frames.shape[1]), sr=sr, hop_length=hop)

    beat_harm = np.zeros((n_beats, 12), dtype=np.float32)
    beat_bass_pc = np.zeros((n_beats, 12), dtype=np.float32)
    beat_bass_fund = np.zeros((n_beats, 12), dtype=np.float32)
    beat_bass_rms = np.zeros((n_beats,), dtype=np.float32)

    for idx, seg in enumerate(chords):
        t0, t1 = seg.start_time, seg.end_time
        # Trim attack/release transient margin inside beat when beat is wide enough
        span = max(0.0, t1 - t0)
        pad = min(0.045, span * 0.10)
        a, b = t0 + pad, max(t0 + pad + 0.02, t1 - pad)

        h_i0 = int(np.searchsorted(harm_times, a, side="left"))
        h_i1 = int(np.searchsorted(harm_times, b, side="right"))
        if h_i1 <= h_i0:
            h_i0 = min(h_i0, harm_chroma.shape[1] - 1)
            h_i1 = h_i0 + 1
        vec_h = np.mean(harm_chroma[:, h_i0:h_i1], axis=1)
        h_max = float(np.max(vec_h))
        if h_max > 1e-6:
            beat_harm[idx] = vec_h / h_max

        b_i0 = int(np.searchsorted(bass_times, a, side="left"))
        b_i1 = int(np.searchsorted(bass_times, b, side="right"))
        if b_i1 <= b_i0:
            b_i0 = min(b_i0, bass_pc_frames.shape[1] - 1)
            b_i1 = b_i0 + 1
        beat_bass_pc[idx] = np.mean(bass_pc_frames[:, b_i0:b_i1], axis=1)
        beat_bass_fund[idx] = np.mean(bass_fund_frames[:, b_i0:b_i1], axis=1)
        rms_end = min(b_i1, len(bass_rms_frames))
        rms_start = min(b_i0, max(0, rms_end - 1))
        if rms_end > rms_start:
            beat_bass_rms[idx] = float(np.mean(bass_rms_frames[rms_start:rms_end]))

    return beat_harm, beat_bass_pc, beat_bass_fund, beat_bass_rms


def refine_chords_detailed(
    chords: list[ChordSegmentResponse],
    harmonic_path: Path,
    bass_path: Path,
) -> tuple[list[ChordSegmentResponse], np.ndarray]:
    """
    Refine beat-synced BTC 170-class chords using clean harmonic CQT extended-chord
    scoring + fundamental-weighted bass-stem pitch inversion analysis + beat-level smoothing.
    Returns `(refined_chords, beat_harmonic_chroma)`.
    """
    import numpy as np
    if not chords:
        return chords, np.zeros((0, 12), dtype=np.float32)

    beat_harm, beat_bass_pc, beat_bass_fund, beat_bass_rms = _extract_beat_chroma_and_bass(
        chords,
        harmonic_path,
        bass_path,
    )

    n = len(chords)
    positive_rms = beat_bass_rms[beat_bass_rms > 1e-5]
    bass_rms_thresh = (
        max(0.010, float(np.percentile(positive_rms, 25)) * 0.70)
        if len(positive_rms) > 0
        else 0.016
    )

    # Step A: Group contiguous runs of the same base BTC chord so upper-extension detection
    # averages harmonic evidence across the entire chord sustain (eliminating 1-beat flicker!)
    base_symbols = [c.chord for c in chords]
    ext_symbols = list(base_symbols)

    i = 0
    while i < n:
        j = i + 1
        while j < n and base_symbols[j] == base_symbols[i]:
            j += 1
        root_pc, root_str, qual = _parse_chord_root_qual(base_symbols[i])
        if root_pc is not None and (j - i) >= 1:
            avg_h = np.mean(beat_harm[i:j], axis=0)
            # Rotate so index 0 is chord root
            rel = np.roll(avg_h, -root_pc)
            triad_ref = max(
                1e-4,
                float(np.mean([rel[0], rel[4] if not qual.startswith("m") else rel[3], rel[7]])),
            )
            new_qual = qual

            # Score rich upper harmonic extensions strictly when unambiguous
            if qual == "":
                # Major triad -> check add9 (+2 strong, 7ths quiet)
                if rel[2] >= triad_ref * 0.74 and rel[10] < triad_ref * 0.46 and rel[11] < triad_ref * 0.46:
                    new_qual = "add9"
            elif qual == "maj7":
                if rel[2] >= triad_ref * 0.70 and rel[11] >= triad_ref * 0.45:
                    new_qual = "maj9"
            elif qual == "m7":
                if rel[5] >= triad_ref * 0.75 and rel[2] >= triad_ref * 0.56 and rel[10] >= triad_ref * 0.42:
                    new_qual = "m11"
                elif rel[2] >= triad_ref * 0.72 and rel[10] >= triad_ref * 0.42:
                    new_qual = "m9"
            elif qual == "7":
                if rel[5] >= rel[4] * 1.30 and rel[5] >= triad_ref * 0.70:
                    new_qual = "7sus4"
                elif rel[1] >= triad_ref * 0.72 and rel[1] > rel[2] * 1.25 and rel[10] >= triad_ref * 0.40:
                    new_qual = "7b9"
                elif rel[3] >= triad_ref * 0.72 and rel[4] >= triad_ref * 0.55 and rel[3] > rel[2] * 1.20:
                    new_qual = "7#9"
                elif rel[9] >= triad_ref * 0.74 and rel[2] >= triad_ref * 0.52 and rel[10] >= triad_ref * 0.42:
                    new_qual = "13"
                elif rel[2] >= triad_ref * 0.72 and rel[10] >= triad_ref * 0.42:
                    new_qual = "9"

            if new_qual != qual:
                promoted = f"{root_str}{new_qual}"
                for k in range(i, j):
                    ext_symbols[k] = promoted
        i = j

    # Step B: Dedicated fundamental-weighted bass-stem pitch inversion & pedal-bass detection
    raw_bass_pc: list[Optional[int]] = [None] * n
    for idx in range(n):
        root_pc, _, qual = _parse_chord_root_qual(ext_symbols[idx])
        if root_pc is None or beat_bass_rms[idx] < bass_rms_thresh:
            continue
        b_vec = beat_bass_pc[idx]
        f_vec = beat_bass_fund[idx]
        order = np.argsort(b_vec)[::-1]
        top_pc = int(order[0])
        second_pc = int(order[1])
        top_val = float(b_vec[top_pc])
        second_val = float(b_vec[second_pc]) + 1e-6
        root_val = float(b_vec[root_pc]) + 1e-6

        if top_pc == root_pc:
            continue

        # Ensure bass note is sharply dominant over both root & competing partials
        if top_val < 1e-4 or (top_val / second_val) < 1.38 or (top_val / root_val) < 1.55:
            continue

        interval = (top_pc - root_pc) % 12
        # Fundamental-octave overtone guard: the 5th (interval 7) is the 3rd harmonic of root!
        # Require extra-clear dominance in the lowest fundamental octaves (C1..B2) for /5 inversions
        fund_top = float(f_vec[top_pc])
        fund_root = float(f_vec[root_pc]) + 1e-6
        if interval == 7:
            if (fund_top / fund_root) < 2.10 or (top_val / root_val) < 1.85:
                continue
        else:
            if (fund_top / fund_root) < 1.35:
                continue

        chord_tones = _chord_tone_intervals(qual)
        # Allow clear chord inversions (3rd, 5th, 7th, 9th) or strong pedal bass (e.g. F/G, G/C, D/F#)
        if interval in chord_tones:
            raw_bass_pc[idx] = top_pc
        elif (top_val / root_val) >= 2.05 and (top_val / second_val) >= 1.60 and interval in {2, 5, 7, 9, 10, 11}:
            raw_bass_pc[idx] = top_pc

    # Smooth isolated 1-beat bass spikes unless on a downbeat (beat == 1)
    smooth_bass_pc = list(raw_bass_pc)
    for idx in range(1, n - 1):
        if smooth_bass_pc[idx] != smooth_bass_pc[idx - 1] and smooth_bass_pc[idx - 1] == smooth_bass_pc[idx + 1]:
            if chords[idx].beat != 1:
                smooth_bass_pc[idx] = smooth_bass_pc[idx - 1]

    # Attach slash bass note cleanly (key-consistent enharmonic respelling runs afterward in analysis.py)
    final_chords: list[ChordSegmentResponse] = []
    for idx, seg in enumerate(chords):
        symbol = ext_symbols[idx]
        b_pc = smooth_bass_pc[idx]
        if b_pc is not None and symbol not in ("N", "X", "-"):
            bass_note = NOTE_NAMES_SHARP[b_pc]
            symbol = f"{symbol}/{bass_note}"
        final_chords.append(
            ChordSegmentResponse(
                bar=seg.bar,
                beat=seg.beat,
                start_time=seg.start_time,
                end_time=seg.end_time,
                chord=symbol,
            )
        )

    return final_chords, beat_harm
