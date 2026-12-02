"""
StudioFlow Phase 4 — Strict On-Demand Instrument Sheet Music Transcription & Engraving.

Pipeline:
1. Triggered strictly on demand when the user chooses a target instrument
   (`piano`, `vocals`, `guitar`, `bass`, `other`, `full_mix`).
2. Reuses persisted 6-stem mixer files (`storage/cache/mixer_stems/{track_id}/`) if present;
   otherwise runs Demucs `htdemucs_6s` in a temporary folder under `storage/cache/stems/`
   and unconditionally deletes the temporary stem files in `finally:`.
3. Transcribes audio to musical note events using Spotify's `basic-pitch` ICASSP-2022 ONNX
   model via `onnxruntime` (cached under `/storage/models/basic_pitch/` for 100% offline use),
   falling back gracefully to a built-in `librosa` (`pyin` / CQT) extractor if unavailable.
4. Injects the track's analyzed BPM, time signature, and opening key signature (or estimates
   cleanly if unanalyzed), quantizes to a readable 16th-note grid filtering out `< 60ms`
   glitches, and engraves instrument-appropriate clefs/staves via `music21` (Grand Staff for
   Piano, Bass Clef for Bass, monophonic Treble for Vocals, Treble for Guitar/Other/Full Mix).
5. Permanently stores `.musicxml` and `.mid` under `/storage/sheets/{track_id}/` (protected
   from all temporary cache sweeps) and persists metadata in SQLite `track_sheets`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
import math
import os
from pathlib import Path
import shutil
import threading
from typing import TYPE_CHECKING, Optional
import uuid

if TYPE_CHECKING:
    import numpy as np

from app.config import (
    MODELS_BASIC_PITCH_DIR,
    SHEETS_DIR,
    STORAGE_DIR,
    configure_model_cache_env,
    ensure_storage_dirs,
    resolve_storage_path,
)
from app.database import db_session
from app.schemas import TrackSheetItemResponse, TrackSheetsListResponse
from app.services.cache_manager import remove_stem_temp_dir
from app.services.job_queue import update_job
from app.services.stems import (
    _select_torch_device,
    get_saved_stem_path,
    isolate_single_stem_temp,
)

logger = logging.getLogger("studioflow.sheets")

_onnx_lock = threading.Lock()
_onnx_session = None


@dataclass(frozen=True)
class InstrumentSpec:
    id: str
    label: str
    clef_layout: str
    min_midi: int
    max_midi: int
    monophonic: bool
    max_polyphony: int
    onset_thresh: float
    frame_thresh: float
    min_note_sec: float


INSTRUMENT_SPECS: dict[str, InstrumentSpec] = {
    "piano": InstrumentSpec(
        id="piano",
        label="Piano",
        clef_layout="grand_staff",
        min_midi=28,
        max_midi=103,
        monophonic=False,
        max_polyphony=6,
        onset_thresh=0.50,
        frame_thresh=0.32,
        min_note_sec=0.075,
    ),
    "vocals": InstrumentSpec(
        id="vocals",
        label="Vocals",
        clef_layout="treble",
        min_midi=48,
        max_midi=84,
        monophonic=True,
        max_polyphony=1,
        onset_thresh=0.46,
        frame_thresh=0.30,
        min_note_sec=0.085,
    ),
    "guitar": InstrumentSpec(
        id="guitar",
        label="Guitar",
        clef_layout="treble",
        min_midi=40,
        max_midi=86,
        monophonic=False,
        max_polyphony=4,
        onset_thresh=0.50,
        frame_thresh=0.32,
        min_note_sec=0.070,
    ),
    "bass": InstrumentSpec(
        id="bass",
        label="Bass",
        clef_layout="bass",
        min_midi=28,
        max_midi=67,
        monophonic=True,
        max_polyphony=1,
        onset_thresh=0.46,
        frame_thresh=0.30,
        min_note_sec=0.080,
    ),
    "other": InstrumentSpec(
        id="other",
        label="Other",
        clef_layout="treble",
        min_midi=36,
        max_midi=96,
        monophonic=False,
        max_polyphony=4,
        onset_thresh=0.50,
        frame_thresh=0.32,
        min_note_sec=0.075,
    ),
    "full_mix": InstrumentSpec(
        id="full_mix",
        label="Full Mix",
        clef_layout="treble",
        min_midi=36,
        max_midi=96,
        monophonic=False,
        max_polyphony=5,
        onset_thresh=0.55,
        frame_thresh=0.36,
        min_note_sec=0.080,
    ),
}

INSTRUMENT_ORDER: tuple[str, ...] = ("piano", "vocals", "guitar", "bass", "other", "full_mix")

# Spotify basic-pitch ICASSP-2022 constants
BP_SAMPLE_RATE = 22050
BP_FFT_HOP = 256
BP_N_SAMPLES = 43844
BP_OVERLAP_FRAMES = 30
BP_OVERLAP_LEN = BP_OVERLAP_FRAMES * BP_FFT_HOP  # 7680
BP_HOP_SIZE = BP_N_SAMPLES - BP_OVERLAP_LEN      # 36164
BP_FPS = BP_SAMPLE_RATE / BP_FFT_HOP             # 86.1328125 Hz
BP_MIDI_OFFSET = 21                              # A0 (88 piano keys: 21..108)


@dataclass
class NoteEvent:
    start_sec: float
    end_sec: float
    midi: int
    velocity: int  # 1..127
    confidence: float


def _ensure_basic_pitch_onnx_path() -> Optional[Path]:
    """Locate Spotify basic-pitch ONNX model and cache a local copy in /storage/models/basic_pitch."""
    ensure_storage_dirs()
    cached = MODELS_BASIC_PITCH_DIR / "nmp.onnx"
    if cached.exists() and cached.stat().st_size > 100_000:
        return cached

    try:
        import basic_pitch

        pkg_onnx = Path(basic_pitch.__file__).parent / "saved_models" / "icassp_2022" / "nmp.onnx"
        if pkg_onnx.exists() and pkg_onnx.stat().st_size > 100_000:
            tmp = cached.with_suffix(".tmp.onnx")
            shutil.copy2(pkg_onnx, tmp)
            os.replace(tmp, cached)
            logger.info("Cached Spotify basic-pitch ONNX model under %s", cached)
            return cached
    except Exception as exc:
        logger.debug("basic_pitch package ONNX probe failed: %s", exc)

    return None


def _get_basic_pitch_onnx_session():
    global _onnx_session
    if _onnx_session is not None:
        return _onnx_session
    with _onnx_lock:
        if _onnx_session is not None:
            return _onnx_session
        model_path = _ensure_basic_pitch_onnx_path()
        if model_path is None:
            return None
        import onnxruntime as ort

        _onnx_session = ort.InferenceSession(
            str(model_path),
            providers=["CPUExecutionProvider"],
        )
        return _onnx_session


def _load_mono_22k(audio_path: Path) -> np.ndarray:
    """Decode audio reliably to mono 22050 Hz float32."""
    import numpy as np
    from app.routers.health import find_binary
    import subprocess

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
            "1",
            "-ar",
            str(BP_SAMPLE_RATE),
            "-",
        ]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        if proc.returncode == 0 and proc.stdout:
            arr = np.frombuffer(proc.stdout, dtype=np.float32).copy()
            if arr.size > 0:
                return arr

    import librosa

    wav, _ = librosa.load(str(audio_path), sr=BP_SAMPLE_RATE, mono=True)
    return np.ascontiguousarray(wav, dtype=np.float32)


def _decode_basic_pitch_matrices(
    onset_probs: np.ndarray,
    note_probs: np.ndarray,
    spec: InstrumentSpec,
) -> list[NoteEvent]:
    """
    Decode basic-pitch `[T, 88]` onset & frame probabilities into musical NoteEvent objects
    filtered to the target instrument's pitch range, minimum duration, and voice count.
    """
    import numpy as np
    n_frames, n_bins = note_probs.shape
    if n_frames == 0:
        return []

    min_bin = max(0, spec.min_midi - BP_MIDI_OFFSET)
    max_bin = min(n_bins - 1, spec.max_midi - BP_MIDI_OFFSET)
    min_frames = max(3, int(round(spec.min_note_sec * BP_FPS)))
    energy_tol_frames = 4  # ~46ms brief dip tolerance while sustaining a note

    raw_events: list[NoteEvent] = []

    for b in range(min_bin, max_bin + 1):
        midi_pitch = BP_MIDI_OFFSET + b
        o_col = onset_probs[:, b]
        n_col = note_probs[:, b]

        # 1. Detect local onset peaks above threshold
        onset_peaks: list[int] = []
        for t in range(1, n_frames - 1):
            val = float(o_col[t])
            if val >= spec.onset_thresh and val >= o_col[t - 1] and val >= o_col[t + 1]:
                if not onset_peaks or (t - onset_peaks[-1]) >= 3:
                    onset_peaks.append(t)

        occupied = np.zeros(n_frames, dtype=bool)

        for start_t in onset_peaks:
            # Verify note energy supports the onset
            peak_note = float(np.max(n_col[start_t : min(n_frames, start_t + 4)]))
            if peak_note < spec.frame_thresh:
                continue

            end_t = start_t + 1
            dip_count = 0
            while end_t < n_frames:
                # Stop before a clear re-articulation on the same pitch
                if (
                    end_t > start_t + min_frames
                    and float(o_col[end_t]) >= spec.onset_thresh
                    and o_col[end_t] >= o_col[end_t - 1]
                ):
                    break
                if float(n_col[end_t]) >= spec.frame_thresh:
                    dip_count = 0
                else:
                    dip_count += 1
                    if dip_count > energy_tol_frames:
                        end_t -= dip_count - 1
                        break
                end_t += 1

            end_t = min(n_frames, max(start_t + 1, end_t))
            if (end_t - start_t) < min_frames:
                continue

            occupied[start_t:end_t] = True
            conf = float(np.mean(n_col[start_t:end_t]))
            vel = int(np.clip(round(50 + 72 * max(conf, float(o_col[start_t]))), 38, 120))
            raw_events.append(
                NoteEvent(
                    start_sec=start_t / BP_FPS,
                    end_sec=end_t / BP_FPS,
                    midi=midi_pitch,
                    velocity=vel,
                    confidence=conf,
                )
            )

        # 2. Secondary legato pass (for smooth sung vocals / sustained pads with gentle attacks)
        legato_thresh = min(0.85, spec.frame_thresh + 0.18)
        t = 0
        while t < n_frames:
            if occupied[t] or float(n_col[t]) < legato_thresh:
                t += 1
                continue
            start_t = t
            dip = 0
            while t < n_frames and not occupied[t]:
                if float(n_col[t]) >= spec.frame_thresh:
                    dip = 0
                else:
                    dip += 1
                    if dip > energy_tol_frames:
                        t -= dip - 1
                        break
                t += 1
            end_t = max(start_t + 1, t)
            if (end_t - start_t) >= max(min_frames, 5):
                conf = float(np.mean(n_col[start_t:end_t]))
                vel = int(np.clip(round(48 + 68 * conf), 38, 115))
                raw_events.append(
                    NoteEvent(
                        start_sec=start_t / BP_FPS,
                        end_sec=end_t / BP_FPS,
                        midi=midi_pitch,
                        velocity=vel,
                        confidence=conf,
                    )
                )

    return _postprocess_notes(raw_events, spec)


def _postprocess_notes(events: list[NoteEvent], spec: InstrumentSpec) -> list[NoteEvent]:
    """Filter glitches, merge tiny same-pitch gaps, enforce monophony / polyphony caps."""
    if not events:
        return []

    # Filter strict pitch range & minimum 60ms duration
    min_dur = max(0.06, spec.min_note_sec)
    cleaned = [
        ev
        for ev in events
        if spec.min_midi <= ev.midi <= spec.max_midi and (ev.end_sec - ev.start_sec) >= min_dur
    ]
    if not cleaned:
        return []

    cleaned.sort(key=lambda e: (e.start_sec, -e.confidence, -e.midi))

    # Merge tiny micro-gaps (< 40ms) on identical pitch
    by_pitch: dict[int, list[NoteEvent]] = {}
    for ev in cleaned:
        bucket = by_pitch.setdefault(ev.midi, [])
        if bucket and (ev.start_sec - bucket[-1].end_sec) < 0.04:
            prev = bucket[-1]
            prev.end_sec = max(prev.end_sec, ev.end_sec)
            prev.confidence = max(prev.confidence, ev.confidence)
            prev.velocity = max(prev.velocity, ev.velocity)
        else:
            bucket.append(ev)

    merged = [ev for bucket in by_pitch.values() for ev in bucket]
    merged.sort(key=lambda e: (e.start_sec, -e.confidence, -e.midi))

    if spec.monophonic:
        # Retain strongest melodic line cleanly; trim earlier note at next note's onset
        mono: list[NoteEvent] = []
        for ev in merged:
            if not mono:
                mono.append(ev)
                continue
            prev = mono[-1]
            # Nearly simultaneous attack -> keep higher-confidence melodic note (prefer higher pitch for vocals, lower for bass)
            if abs(ev.start_sec - prev.start_sec) < 0.065:
                prefer_new = (
                    (ev.confidence > prev.confidence + 0.05)
                    or (
                        abs(ev.confidence - prev.confidence) <= 0.05
                        and (ev.midi < prev.midi if spec.id == "bass" else ev.midi > prev.midi)
                    )
                )
                if prefer_new:
                    mono[-1] = ev
                continue
            if prev.end_sec > ev.start_sec:
                # If new note is much weaker & fully nested inside a strong held note, drop ghost harmonic
                if ev.end_sec <= prev.end_sec and ev.confidence < prev.confidence * 0.85:
                    continue
                prev.end_sec = ev.start_sec
                if (prev.end_sec - prev.start_sec) < min_dur:
                    mono.pop()
            mono.append(ev)
        return mono

    # Polyphonic: cap simultaneous active notes per onset window to `max_polyphony`
    capped: list[NoteEvent] = []
    for ev in merged:
        active_now = [a for a in capped if a.start_sec <= ev.start_sec < a.end_sec - 0.03]
        if len(active_now) >= spec.max_polyphony:
            weakest = min(active_now, key=lambda a: a.confidence)
            if ev.confidence <= weakest.confidence:
                continue
        capped.append(ev)
    return capped


def _extract_notes_basic_pitch_onnx(
    audio_path: Path,
    spec: InstrumentSpec,
) -> Optional[list[NoteEvent]]:
    import numpy as np

    sess = _get_basic_pitch_onnx_session()
    if sess is None:
        return None

    wav = _load_mono_22k(audio_path)
    if wav.size < 2048:
        return []

    original_length = wav.shape[0]
    padded = np.concatenate([np.zeros((BP_OVERLAP_LEN // 2,), dtype=np.float32), wav])

    windows: list[np.ndarray] = []
    for i in range(0, padded.shape[0], BP_HOP_SIZE):
        chunk = padded[i : i + BP_N_SAMPLES]
        if chunk.shape[0] < BP_N_SAMPLES:
            chunk = np.pad(chunk, (0, BP_N_SAMPLES - chunk.shape[0]))
        windows.append(chunk[:, None].astype(np.float32))

    if not windows:
        return []

    note_batches: list[np.ndarray] = []
    onset_batches: list[np.ndarray] = []

    batch_size = 8
    for start in range(0, len(windows), batch_size):
        batch = np.stack(windows[start : start + batch_size], axis=0)  # [B, 43844, 1]
        note_out, onset_out = sess.run(
            ["StatefulPartitionedCall:1", "StatefulPartitionedCall:2"],
            {"serving_default_input_2:0": batch},
        )
        note_batches.append(note_out)
        onset_batches.append(onset_out)

    note_all = np.concatenate(note_batches, axis=0)   # [N_win, 172, 88]
    onset_all = np.concatenate(onset_batches, axis=0) # [N_win, 172, 88]

    half_ov = BP_OVERLAP_FRAMES // 2  # 15 frames trimmed from each edge
    n_expected_frames = int(math.ceil(original_length / BP_FFT_HOP))

    note_unwrapped = note_all[:, half_ov : -half_ov, :].reshape(-1, 88)[:n_expected_frames]
    onset_unwrapped = onset_all[:, half_ov : -half_ov, :].reshape(-1, 88)[:n_expected_frames]

    return _decode_basic_pitch_matrices(onset_unwrapped, note_unwrapped, spec)


def _extract_notes_librosa_fallback(
    audio_path: Path,
    spec: InstrumentSpec,
) -> list[NoteEvent]:
    """Offline librosa DSP fallback (`pyin` for monophonic vocals/bass, CQT peaks for polyphonic)."""
    import librosa
    import numpy as np

    wav = _load_mono_22k(audio_path)
    if wav.size < 2048:
        return []
    sr = BP_SAMPLE_RATE
    hop = 512
    frame_dur = hop / sr

    if spec.monophonic:
        fmin = float(librosa.midi_to_hz(spec.min_midi))
        fmax = float(librosa.midi_to_hz(spec.max_midi))
        f0, voiced_flag, voiced_probs = librosa.pyin(
            wav,
            fmin=fmin,
            fmax=fmax,
            sr=sr,
            hop_length=hop,
        )
        events: list[NoteEvent] = []
        cur_midi: Optional[int] = None
        cur_start = 0
        cur_probs: list[float] = []

        for idx, (freq, voiced, prob) in enumerate(zip(f0, voiced_flag, voiced_probs)):
            valid = bool(voiced) and freq is not None and np.isfinite(freq) and float(prob) >= 0.25
            midi_val = int(round(float(librosa.hz_to_midi(freq)))) if valid else None
            if midi_val is not None and not (spec.min_midi <= midi_val <= spec.max_midi):
                midi_val = None

            if midi_val != cur_midi:
                if cur_midi is not None:
                    start_s = cur_start * frame_dur
                    end_s = idx * frame_dur
                    if end_s - start_s >= spec.min_note_sec:
                        conf = float(np.mean(cur_probs)) if cur_probs else 0.6
                        events.append(
                            NoteEvent(
                                start_sec=start_s,
                                end_sec=end_s,
                                midi=cur_midi,
                                velocity=int(np.clip(round(55 + 60 * conf), 42, 115)),
                                confidence=conf,
                            )
                        )
                cur_midi = midi_val
                cur_start = idx
                cur_probs = [float(prob)] if midi_val is not None else []
            elif midi_val is not None:
                cur_probs.append(float(prob))

        if cur_midi is not None:
            start_s = cur_start * frame_dur
            end_s = len(f0) * frame_dur
            if end_s - start_s >= spec.min_note_sec:
                conf = float(np.mean(cur_probs)) if cur_probs else 0.6
                events.append(
                    NoteEvent(
                        start_sec=start_s,
                        end_sec=end_s,
                        midi=cur_midi,
                        velocity=int(np.clip(round(55 + 60 * conf), 42, 115)),
                        confidence=conf,
                    )
                )
        return _postprocess_notes(events, spec)

    # Polyphonic CQT onset-slice peak picking
    fmin = float(librosa.midi_to_hz(spec.min_midi))
    n_bins = max(12, min(84, spec.max_midi - spec.min_midi + 1))
    cqt = np.abs(librosa.cqt(wav, sr=sr, hop_length=hop, fmin=fmin, n_bins=n_bins, bins_per_octave=12))
    cqt_db = librosa.amplitude_to_db(cqt, ref=np.max)
    onsets = librosa.onset.onset_detect(y=wav, sr=sr, hop_length=hop, backtrack=True)
    if onsets.size == 0:
        return []

    events = []
    n_frames = cqt.shape[1]
    boundaries = list(onsets) + [n_frames]
    for i in range(len(onsets)):
        f0_idx = int(boundaries[i])
        f1_idx = int(min(n_frames, boundaries[i + 1]))
        if f1_idx <= f0_idx:
            continue
        start_s = f0_idx * frame_dur
        end_s = min(f1_idx * frame_dur, start_s + 2.5)
        if end_s - start_s < spec.min_note_sec:
            continue

        slice_db = np.mean(cqt_db[:, f0_idx : min(f1_idx, f0_idx + 8)], axis=1)
        peak_db = float(np.max(slice_db))
        if peak_db < -28.0:
            continue

        picked = 0
        for bin_idx in np.argsort(slice_db)[::-1]:
            val = float(slice_db[bin_idx])
            if val < max(-26.0, peak_db - 10.0):
                break
            # Local spectral peak check
            if bin_idx > 0 and slice_db[bin_idx - 1] > val:
                continue
            if bin_idx + 1 < n_bins and slice_db[bin_idx + 1] > val:
                continue
            midi_pitch = spec.min_midi + int(bin_idx)
            conf = float(np.clip((val + 35.0) / 35.0, 0.35, 0.95))
            events.append(
                NoteEvent(
                    start_sec=start_s,
                    end_sec=end_s,
                    midi=midi_pitch,
                    velocity=int(np.clip(round(55 + 58 * conf), 45, 112)),
                    confidence=conf,
                )
            )
            picked += 1
            if picked >= spec.max_polyphony:
                break

    return _postprocess_notes(events, spec)


def _get_musical_context(track_id: str, audio_path: Path) -> tuple[float, str, str]:
    """
    Read persisted BPM, time signature, and opening key signature from `track_analysis`.
    If not yet analyzed, estimate cleanly offline via lightweight `librosa`.
    """
    import numpy as np

    bpm: Optional[float] = None
    time_sig: Optional[str] = None
    key_str: Optional[str] = None

    with db_session() as conn:
        row = conn.execute(
            """
            SELECT bpm, time_signature, estimated_key, key_segments_json
            FROM track_chord_analyses
            WHERE track_id = ? AND analysis_status = 'completed'
            ORDER BY CASE WHEN mode = 'detailed' THEN 0 ELSE 1 END
            LIMIT 1
            """,
            (track_id,),
        ).fetchone()
        if row is None:
            row = conn.execute(
                """
                SELECT bpm, time_signature, estimated_key, key_segments_json
                FROM track_analysis
                WHERE track_id = ? AND analysis_status = 'completed'
                """,
                (track_id,),
            ).fetchone()
        if row is not None:
            if row["bpm"] and float(row["bpm"]) > 20:
                bpm = float(row["bpm"])
            if row["time_signature"]:
                time_sig = str(row["time_signature"])
            if row["key_segments_json"]:
                try:
                    segs = json.loads(row["key_segments_json"])
                    if isinstance(segs, list) and segs and segs[0].get("key"):
                        key_str = str(segs[0]["key"])
                except Exception:
                    pass
            if not key_str and row["estimated_key"]:
                key_str = str(row["estimated_key"])

    if bpm is None or not key_str:
        try:
            import librosa

            y = _load_mono_22k(audio_path)
            if bpm is None and y.size > BP_SAMPLE_RATE * 2:
                tempo_est, _ = librosa.beat.beat_track(y=y, sr=BP_SAMPLE_RATE)
                if isinstance(tempo_est, np.ndarray):
                    tempo_est = float(tempo_est[0]) if tempo_est.size else 100.0
                bpm = float(tempo_est) if 40.0 <= float(tempo_est) <= 220.0 else 100.0

            if not key_str and y.size > BP_SAMPLE_RATE * 2:
                chroma = librosa.feature.chroma_cqt(y=y, sr=BP_SAMPLE_RATE)
                chroma_mean = np.mean(chroma, axis=1)
                names = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
                maj_prof = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
                min_prof = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
                best_score = -1e9
                best_key = "C Major"
                for k in range(12):
                    sc_maj = float(np.corrcoef(chroma_mean, np.roll(maj_prof, k))[0, 1])
                    sc_min = float(np.corrcoef(chroma_mean, np.roll(min_prof, k))[0, 1])
                    if sc_maj > best_score:
                        best_score = sc_maj
                        best_key = f"{names[k]} Major"
                    if sc_min > best_score:
                        best_score = sc_min
                        best_key = f"{names[k]} Minor"
                key_str = best_key
        except Exception as exc:
            logger.debug("Fallback musical context estimation failed: %s", exc)

    safe_bpm = round(float(bpm or 100.0), 1)
    safe_ts = time_sig if time_sig in ("2/4", "3/4", "4/4", "5/4", "6/8", "9/8", "12/8") else "4/4"
    safe_key = key_str or "C Major"
    return safe_bpm, safe_ts, safe_key


def _parse_music21_key(key_str: str):
    from music21 import key as m21_key

    parts = (key_str or "C Major").strip().split()
    tonic = parts[0] if parts else "C"
    mode = parts[1].lower() if len(parts) > 1 else "major"
    if mode not in ("major", "minor"):
        mode = "major"
    # music21 uses '-' for flat (e.g. 'B-' instead of 'Bb')
    if len(tonic) == 2 and tonic[1] == "b":
        tonic = f"{tonic[0]}-"
    try:
        return m21_key.Key(tonic, mode)
    except Exception:
        return m21_key.Key("C", "major")


_STANDARD_QL_DURATIONS = (0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 4.0)


def _snap_duration_ql(raw_ql: float, max_ql: float) -> float:
    capped = max(0.25, min(raw_ql, max_ql, 4.0))
    # Snap strictly onto 16th-note increments
    grid = max(0.25, round(capped * 4.0) / 4.0)
    # Prefer clean engraving values (16th, 8th, dotted-8th, quarter, dotted-quarter, half, dotted-half, whole)
    best = min(_STANDARD_QL_DURATIONS, key=lambda d: abs(d - grid))
    if best <= max_ql + 1e-6 and abs(best - grid) <= 0.25:
        return best
    # Fallback to clean quarter/eighth split guaranteed <= max_ql
    return max(0.25, math.floor(min(grid, max_ql) * 4.0) / 4.0)


def _populate_single_staff(
    events: list[NoteEvent],
    *,
    part_id: str,
    part_name: str,
    clef_obj,
    bpm: float,
    time_sig: str,
    key_obj,
    bar_ql: float,
    total_ql: float,
    instrument_obj,
):
    """
    Build a cleanly quantized, rhythmically valid music21 Part with zero overlapping
    voice collisions so OpenSheetMusicDisplay and MuseScore render crisp notation.
    """
    import numpy as np
    from music21 import chord as m21_chord
    from music21 import meter, note as m21_note, stream, tempo

    part = stream.Part(id=part_id)
    part.partName = part_name
    part.insert(0.0, instrument_obj)
    part.insert(0.0, clef_obj)
    part.insert(0.0, key_obj)
    part.insert(0.0, meter.TimeSignature(time_sig))
    part.insert(0.0, tempo.MetronomeMark(number=round(bpm)))

    sec_to_ql = bpm / 60.0

    # Group events by quantized 16th-note onset slot
    slots: dict[float, list[tuple[int, float, int]]] = {}
    for ev in events:
        start_ql = round(max(0.0, ev.start_sec * sec_to_ql) * 4.0) / 4.0
        raw_dur_ql = max(0.25, (ev.end_sec - ev.start_sec) * sec_to_ql)
        bucket = slots.setdefault(start_ql, [])
        # Deduplicate identical MIDI pitch in same slot
        existing_idx = next((i for i, item in enumerate(bucket) if item[0] == ev.midi), None)
        if existing_idx is not None:
            m, d, v = bucket[existing_idx]
            bucket[existing_idx] = (m, max(d, raw_dur_ql), max(v, ev.velocity))
        else:
            bucket.append((ev.midi, raw_dur_ql, ev.velocity))

    if not slots:
        # Insert clean whole-bar rest(s) so score is valid even for silent stems
        rest_bars = max(1, min(4, int(math.ceil(max(bar_ql, total_ql) / bar_ql))))
        for b in range(rest_bars):
            r = m21_note.Rest(quarterLength=bar_ql)
            part.insert(b * bar_ql, r)
        part.makeMeasures(inPlace=True)
        return part

    sorted_onsets = sorted(slots.keys())
    for idx, onset_ql in enumerate(sorted_onsets):
        items = slots[onset_ql]
        next_onset = sorted_onsets[idx + 1] if idx + 1 < len(sorted_onsets) else onset_ql + 4.0
        gap_to_next = max(0.25, next_onset - onset_ql)

        # Keep notes cleanly within their measure or clean next-attack boundary for crisp sight-reading
        pos_in_bar = onset_ql % bar_ql
        rem_in_bar = max(0.25, bar_ql - pos_in_bar)
        max_slot_ql = min(gap_to_next, max(rem_in_bar, 0.25) if gap_to_next >= rem_in_bar else gap_to_next)

        median_raw = float(np.median([d for _, d, _ in items]))
        dur_ql = _snap_duration_ql(median_raw, max_slot_ql)
        avg_vel = int(np.clip(round(float(np.mean([v for _, _, v in items]))), 40, 118))
        pitches = sorted({m for m, _, _ in items})

        if len(pitches) == 1:
            elem = m21_note.Note(pitches[0], quarterLength=dur_ql)
            elem.volume.velocity = avg_vel
        else:
            elem = m21_chord.Chord(pitches, quarterLength=dur_ql)
            elem.volume.velocity = avg_vel

        part.insert(onset_ql, elem)

    part.makeRests(fillGaps=True, inPlace=True)
    part.makeMeasures(inPlace=True)
    part.makeTies(inPlace=True)
    return part


def _engrave_to_musicxml_and_midi(
    events: list[NoteEvent],
    *,
    spec: InstrumentSpec,
    track_title: str,
    track_artist: str,
    bpm: float,
    time_sig: str,
    key_str: str,
    duration_sec: float,
    musicxml_path: Path,
    midi_path: Path,
) -> None:
    """Engrave quantized NoteEvents into permanent `.musicxml` and `.mid` files via `music21`."""
    from music21 import clef, instrument as m21_inst, layout, metadata, meter, stream

    score = stream.Score()
    md = metadata.Metadata()
    md.title = track_title
    md.composer = track_artist
    md.movementName = f"{spec.label} Sheet Music"
    score.metadata = md

    ts_obj = meter.TimeSignature(time_sig)
    bar_ql = float(ts_obj.barDuration.quarterLength)
    total_ql = max(bar_ql, duration_sec * (bpm / 60.0))

    inst_map = {
        "piano": m21_inst.Piano,
        "vocals": m21_inst.Vocalist,
        "guitar": m21_inst.AcousticGuitar,
        "bass": m21_inst.ElectricBass,
        "other": m21_inst.Piano,
        "full_mix": m21_inst.Piano,
    }
    inst_cls = inst_map.get(spec.id, m21_inst.Piano)

    if spec.clef_layout == "grand_staff":
        rh_events = [e for e in events if e.midi >= 60]
        lh_events = [e for e in events if e.midi < 60]

        rh_part = _populate_single_staff(
            rh_events,
            part_id="P1",
            part_name="Piano (RH)",
            clef_obj=clef.TrebleClef(),
            bpm=bpm,
            time_sig=time_sig,
            key_obj=_parse_music21_key(key_str),
            bar_ql=bar_ql,
            total_ql=total_ql,
            instrument_obj=inst_cls(),
        )
        lh_part = _populate_single_staff(
            lh_events,
            part_id="P2",
            part_name="Piano (LH)",
            clef_obj=clef.BassClef(),
            bpm=bpm,
            time_sig=time_sig,
            key_obj=_parse_music21_key(key_str),
            bar_ql=bar_ql,
            total_ql=total_ql,
            instrument_obj=inst_cls(),
        )

        # Pad shorter hand with measure rests so Grand Staff bars match identically
        rh_bars = len(rh_part.getElementsByClass("Measure"))
        lh_bars = len(lh_part.getElementsByClass("Measure"))
        if rh_bars != lh_bars:
            from music21 import note as m21_note

            target_bars = max(rh_bars, lh_bars)
            shorter = rh_part if rh_bars < target_bars else lh_part
            existing_bars = len(shorter.getElementsByClass("Measure"))
            for m_num in range(existing_bars + 1, target_bars + 1):
                m = stream.Measure(number=m_num)
                m.append(m21_note.Rest(quarterLength=bar_ql))
                shorter.append(m)

        score.insert(0.0, rh_part)
        score.insert(0.0, lh_part)
        staff_group = layout.StaffGroup(
            [rh_part, lh_part],
            name="Piano",
            abbreviation="Pno.",
            symbol="brace",
            barTogether=True,
        )
        score.insert(0.0, staff_group)
    else:
        clef_obj = clef.BassClef() if spec.clef_layout == "bass" else clef.TrebleClef()
        part = _populate_single_staff(
            events,
            part_id="P1",
            part_name=spec.label,
            clef_obj=clef_obj,
            bpm=bpm,
            time_sig=time_sig,
            key_obj=_parse_music21_key(key_str),
            bar_ql=bar_ql,
            total_ql=total_ql,
            instrument_obj=inst_cls(),
        )
        score.insert(0.0, part)

    musicxml_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_xml = musicxml_path.with_suffix(f".{os.getpid()}.tmp.musicxml")
    tmp_mid = midi_path.with_suffix(f".{os.getpid()}.tmp.mid")
    try:
        score.write("musicxml", fp=str(tmp_xml))
        score.write("midi", fp=str(tmp_mid))
        os.replace(tmp_xml, musicxml_path)
        os.replace(tmp_mid, midi_path)
    except Exception:
        tmp_xml.unlink(missing_ok=True)
        tmp_mid.unlink(missing_ok=True)
        raise


def list_track_sheets_db(track_id: str) -> TrackSheetsListResponse:
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM track_sheets WHERE track_id = ? ORDER BY created_at DESC",
            (track_id,),
        ).fetchall()

    by_inst: dict[str, TrackSheetItemResponse] = {}
    for row in rows:
        inst = str(row["instrument"])
        spec = INSTRUMENT_SPECS.get(inst)
        if spec is None:
            continue
        try:
            xml_abs = resolve_storage_path(str(row["musicxml_path"]))
            mid_abs = resolve_storage_path(str(row["midi_path"]))
        except ValueError:
            continue
        if not xml_abs.exists():
            continue
        xml_bytes = int(xml_abs.stat().st_size) if xml_abs.exists() else 0
        mid_bytes = int(mid_abs.stat().st_size) if mid_abs.exists() else 0
        by_inst[inst] = TrackSheetItemResponse(
            id=str(row["id"]),
            track_id=track_id,
            instrument=inst,
            instrument_label=spec.label,
            engine=str(row["engine"]),
            clef_layout=str(row["clef_layout"]),
            musicxml_url=f"/api/tracks/{track_id}/sheets/{inst}/musicxml",
            midi_url=f"/api/tracks/{track_id}/sheets/{inst}/midi",
            musicxml_bytes=xml_bytes,
            midi_bytes=mid_bytes,
            created_at=str(row["created_at"]),
        )

    ordered = [by_inst[k] for k in INSTRUMENT_ORDER if k in by_inst]
    return TrackSheetsListResponse(track_id=track_id, sheets=ordered)


def get_track_sheet_files(track_id: str, instrument: str) -> Optional[tuple[Path, Path]]:
    clean = instrument.strip().lower()
    if clean not in INSTRUMENT_SPECS:
        return None
    with db_session() as conn:
        row = conn.execute(
            "SELECT musicxml_path, midi_path FROM track_sheets WHERE track_id = ? AND instrument = ?",
            (track_id, clean),
        ).fetchone()
    if row is None:
        return None
    try:
        xml_p = resolve_storage_path(str(row["musicxml_path"]))
        mid_p = resolve_storage_path(str(row["midi_path"]))
    except ValueError:
        return None
    return xml_p, mid_p


def delete_track_sheet(track_id: str, instrument: str) -> bool:
    clean = instrument.strip().lower()
    if clean not in INSTRUMENT_SPECS:
        return False
    files = get_track_sheet_files(track_id, clean)
    sheets_root = SHEETS_DIR.resolve()
    if files is not None:
        for fp in files:
            try:
                resolved = fp.resolve()
                if resolved.is_relative_to(sheets_root):
                    resolved.unlink(missing_ok=True)
            except Exception:
                pass
    with db_session() as conn:
        cur = conn.execute(
            "DELETE FROM track_sheets WHERE track_id = ? AND instrument = ?",
            (track_id, clean),
        )
        return cur.rowcount > 0


def run_sheet_generation_job(job_id: str, track_id: str, instrument: str) -> None:
    """
    Background worker for strict on-demand instrument sheet music generation.
    Generates permanent `.musicxml` and `.mid` files under `/storage/sheets/{track_id}/`.
    """
    configure_model_cache_env()
    ensure_storage_dirs()

    clean_inst = instrument.strip().lower()
    spec = INSTRUMENT_SPECS.get(clean_inst)
    if spec is None:
        raise ValueError(f"Unsupported sheet instrument '{instrument}'.")

    temp_stem_dir: Optional[Path] = None
    try:
        with db_session() as conn:
            track_row = conn.execute(
                "SELECT id, title, artist, file_path, duration_sec FROM tracks WHERE id = ?",
                (track_id,),
            ).fetchone()
        if track_row is None:
            raise RuntimeError("Track not found in database.")

        title = str(track_row["title"])
        artist = str(track_row["artist"] or "Unknown Artist")
        orig_audio = resolve_storage_path(str(track_row["file_path"]))
        duration_sec = float(track_row["duration_sec"] or 0.0)
        if not orig_audio.exists():
            raise RuntimeError("Local audio file is missing on disk.")

        # Step 1: Select or isolate instrument source audio
        source_audio: Path = orig_audio
        if clean_inst != "full_mix":
            saved_stem = get_saved_stem_path(track_id, clean_inst)
            if saved_stem is not None:
                source_audio = saved_stem
                update_job(
                    job_id,
                    status="running",
                    progress=25,
                    message=f'Using saved {spec.label} stem for "{title}"...',
                    track_id=track_id,
                )
            else:
                device_str = _select_torch_device()
                update_job(
                    job_id,
                    status="running",
                    progress=12,
                    message=f'Isolating {spec.label} stem via Demucs (htdemucs_6s on {device_str.upper()}) for "{title}"...',
                    track_id=track_id,
                )
                source_audio, temp_stem_dir = isolate_single_stem_temp(
                    track_id=track_id,
                    audio_path=orig_audio,
                    instrument=clean_inst,
                    device_str=device_str,
                    job_id=job_id,
                )

        # Step 2: Musical context (BPM, Time Signature, Opening Key)
        from app.services.job_queue import check_job_canceled

        check_job_canceled(job_id)
        update_job(
            job_id,
            status="running",
            progress=48,
            message=f'Preparing tempo, time signature & key context for {spec.label}...',
            track_id=track_id,
        )
        bpm, time_sig, key_str = _get_musical_context(track_id, orig_audio)

        # Step 3: Audio-to-Notes Transcription (Spotify basic-pitch ONNX -> librosa fallback)
        check_job_canceled(job_id)
        update_job(
            job_id,
            status="running",
            progress=58,
            message=f'Transcribing {spec.label} notes (Spotify basic-pitch ONNX)...',
            track_id=track_id,
        )
        engine_used = "basic_pitch_onnx"
        notes: Optional[list[NoteEvent]] = None
        try:
            notes = _extract_notes_basic_pitch_onnx(source_audio, spec)
        except Exception as exc:
            logger.warning("basic-pitch ONNX failed (%s); falling back to librosa DSP extractor.", exc)
            notes = None

        if notes is None:
            check_job_canceled(job_id)
            engine_used = "librosa_cqt_pyin"
            update_job(
                job_id,
                status="running",
                progress=65,
                message=f'Transcribing {spec.label} notes (librosa DSP engine)...',
                track_id=track_id,
            )
            notes = _extract_notes_librosa_fallback(source_audio, spec)

        # Step 4: Quantize & engrave clean MusicXML + MIDI via music21
        check_job_canceled(job_id)
        update_job(
            job_id,
            status="running",
            progress=82,
            message=f'Engraving {spec.label} MusicXML & MIDI ({len(notes)} notes, {bpm:.0f} BPM, {time_sig}, {key_str})...',
            track_id=track_id,
        )
        out_dir = SHEETS_DIR / track_id
        out_dir.mkdir(parents=True, exist_ok=True)
        musicxml_path = out_dir / f"{clean_inst}.musicxml"
        midi_path = out_dir / f"{clean_inst}.mid"

        _engrave_to_musicxml_and_midi(
            notes,
            spec=spec,
            track_title=title,
            track_artist=artist,
            bpm=bpm,
            time_sig=time_sig,
            key_str=key_str,
            duration_sec=duration_sec,
            musicxml_path=musicxml_path,
            midi_path=midi_path,
        )

        # Step 5: Persist in SQLite `track_sheets`
        rel_xml = musicxml_path.relative_to(STORAGE_DIR).as_posix()
        rel_mid = midi_path.relative_to(STORAGE_DIR).as_posix()
        now = datetime.now(timezone.utc).isoformat()
        sheet_id = str(uuid.uuid4())

        with db_session() as conn:
            conn.execute(
                """
                INSERT INTO track_sheets (
                    id, track_id, instrument, musicxml_path, midi_path, engine, clef_layout, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(track_id, instrument) DO UPDATE SET
                    musicxml_path = excluded.musicxml_path,
                    midi_path = excluded.midi_path,
                    engine = excluded.engine,
                    clef_layout = excluded.clef_layout,
                    created_at = excluded.created_at
                """,
                (
                    sheet_id,
                    track_id,
                    clean_inst,
                    rel_xml,
                    rel_mid,
                    engine_used,
                    spec.clef_layout,
                    now,
                ),
            )

        engine_label = "basic-pitch ONNX" if engine_used == "basic_pitch_onnx" else "librosa DSP"
        update_job(
            job_id,
            status="completed",
            progress=100,
            message=f'Generated {spec.label} sheet music for "{title}" ({len(notes)} notes • {engine_label}).',
            track_id=track_id,
        )
    except Exception as exc:
        logger.exception("Sheet generation failed for track=%s instrument=%s", track_id, clean_inst)
        raise
    finally:
        # Unconditionally delete temporary on-demand stem files if we ran Demucs solely for sheet transcription
        if temp_stem_dir is not None:
            try:
                remove_stem_temp_dir(temp_stem_dir)
            except Exception as cleanup_exc:
                logger.warning("Temp sheet stem cleanup failed for %s: %s", temp_stem_dir, cleanup_exc)
