import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Optional

from fastapi import APIRouter

from app.config import BACKEND_DIR, MODELS_BTC_DIR, STORAGE_DIR
from app.schemas import BinaryStatus, HardwareStatus, HealthResponse

router = APIRouter(tags=["Health"])


def find_binary(name: str) -> Optional[str]:
    """Locate a binary inside backend/.venv, on PATH, or in ~/.local/bin."""
    candidate_dirs = [
        Path(sys.executable).parent,
        BACKEND_DIR / ".venv" / "bin",
        BACKEND_DIR / ".venv" / "Scripts",
    ]
    for directory in candidate_dirs:
        for filename in (name, f"{name}.exe"):
            candidate = directory / filename
            if candidate.exists() and os.access(candidate, os.X_OK):
                return str(candidate)

    found = shutil.which(name)
    if found:
        return found

    extra_dirs = [
        Path.home() / ".local" / "bin",
        Path("/usr/local/bin"),
    ]
    for directory in extra_dirs:
        candidate = directory / name
        if candidate.exists() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def _module_origin(module_name: str) -> Optional[str]:
    """Check Python package availability WITHOUT importing heavy ML frameworks at boot."""
    spec = importlib.util.find_spec(module_name)
    if spec is None:
        return None
    if spec.origin:
        return spec.origin
    if spec.submodule_search_locations:
        return str(list(spec.submodule_search_locations)[0])
    return module_name


def _detect_hardware() -> HardwareStatus:
    """Fast GPU probe via nvidia-smi (PyTorch CUDA loads lazily inside Phase 3 workers)."""
    nvidia_smi = find_binary("nvidia-smi")
    torch_installed = _module_origin("torch") is not None
    if nvidia_smi:
        try:
            proc = subprocess.run(
                [nvidia_smi, "--query-gpu=name", "--format=csv,noheader"],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            gpu_name = proc.stdout.strip().splitlines()[0].strip() if proc.stdout.strip() else None
            if proc.returncode == 0 and gpu_name:
                return HardwareStatus(
                    cuda_available=True,
                    device="cuda",
                    gpu_name=gpu_name,
                    note=(
                        "GPU acceleration ready for local audio processing."
                        if torch_installed
                        else "NVIDIA GPU detected. Install PyTorch to enable GPU acceleration."
                    ),
                )
        except Exception:
            pass

    return HardwareStatus(
        cuda_available=False,
        device="cpu",
        gpu_name=None,
        note="Running local audio processing on CPU.",
    )


@router.get("/health", response_model=HealthResponse)
def get_health() -> HealthResponse:
    storage_ready = STORAGE_DIR.exists() and os.access(STORAGE_DIR, os.W_OK)

    ffmpeg_path = find_binary("ffmpeg")
    yt_dlp_path = find_binary("yt-dlp")
    spotdl_path = find_binary("spotdl")

    torch_origin = _module_origin("torch")
    beat_this_origin = _module_origin("beat_this")
    whisper_origin = _module_origin("faster_whisper")
    librosa_origin = _module_origin("librosa")
    demucs_origin = _module_origin("demucs")
    audio_sep_origin = _module_origin("audio_separator")
    music21_origin = _module_origin("music21")
    basic_pitch_origin = _module_origin("basic_pitch")
    onnxruntime_origin = _module_origin("onnxruntime")
    btc_weights = MODELS_BTC_DIR / "btc_model_large_voca.pt"

    from app.services.transpose import ffmpeg_has_rubberband

    has_rubberband = ffmpeg_has_rubberband(ffmpeg_path) if ffmpeg_path else False
    rb_cli = find_binary("rubberband") or find_binary("rubberband-r3")

    binaries = {
        "ffmpeg": BinaryStatus(
            available=ffmpeg_path is not None,
            path=ffmpeg_path,
            required_in_current_phase=True,
            message=(
                "FFmpeg is installed and ready."
                if ffmpeg_path
                else "FFmpeg is missing. Install FFmpeg and ensure it is on your PATH."
            ),
        ),
        "yt_dlp": BinaryStatus(
            available=yt_dlp_path is not None,
            path=yt_dlp_path,
            required_in_current_phase=True,
            message=(
                "yt-dlp is installed and ready for YouTube audio imports."
                if yt_dlp_path
                else "yt-dlp is missing from backend/.venv."
            ),
        ),
        "spotdl": BinaryStatus(
            available=spotdl_path is not None,
            path=spotdl_path,
            required_in_current_phase=True,
            message=(
                "spotdl is installed and ready for Spotify audio imports."
                if spotdl_path
                else "spotdl is missing from backend/.venv."
            ),
        ),
        "pytorch": BinaryStatus(
            available=torch_origin is not None,
            path=torch_origin,
            required_in_current_phase=True,
            message=(
                "PyTorch is installed (lazy-loaded inside analysis workers)."
                if torch_origin
                else "PyTorch is missing from backend/.venv."
            ),
        ),
        "beat_this": BinaryStatus(
            available=beat_this_origin is not None,
            path=beat_this_origin,
            required_in_current_phase=True,
            message=(
                "beat_this neural beat & downbeat tracker is ready (librosa fallback enabled)."
                if beat_this_origin
                else "beat_this is not installed; librosa fallback beat tracking will be used."
            ),
        ),
        "btc_large_voca": BinaryStatus(
            available=torch_origin is not None and librosa_origin is not None,
            path=str(btc_weights) if btc_weights.exists() else "Auto-downloads to /storage/models/btc on first run",
            required_in_current_phase=True,
            message=(
                "BTC 170-class chord recognition weights cached locally for 100% offline use."
                if btc_weights.exists()
                else "BTC 170-class model ready; weights cache locally on first chord analysis."
            ),
        ),
        "faster_whisper": BinaryStatus(
            available=whisper_origin is not None,
            path=whisper_origin,
            required_in_current_phase=True,
            message=(
                "faster-whisper multilingual AI lyrics engine is installed (models cache under /storage/models/whisper)."
                if whisper_origin
                else "faster-whisper is missing from backend/.venv."
            ),
        ),
        "rubberband": BinaryStatus(
            available=has_rubberband or rb_cli is not None,
            path=f"{ffmpeg_path} (librubberband)" if has_rubberband else rb_cli,
            required_in_current_phase=True,
            message=(
                "FFmpeg librubberband formant-preserved pitch shifting is ready."
                if has_rubberband
                else (
                    "rubberband-cli is installed for pitch shifting."
                    if rb_cli
                    else "Rubber Band filter not detected in FFmpeg; fallback pitch shifting will be used."
                )
            ),
        ),
        "demucs": BinaryStatus(
            available=demucs_origin is not None,
            path=demucs_origin,
            required_in_current_phase=True,
            message=(
                "Demucs (htdemucs_6s / htdemucs_ft) is installed and ready (lazy-loaded)."
                if demucs_origin
                else "Demucs is not installed in backend/.venv."
            ),
        ),
        "audio_separator": BinaryStatus(
            available=audio_sep_origin is not None,
            path=audio_sep_origin,
            required_in_current_phase=True,
            message=(
                "audio-separator (BS-RoFormer / MDX-Net) is ready for 3-Stage Clean stems."
                if audio_sep_origin
                else "audio-separator is not installed; Stage 1 will fall back to Demucs htdemucs_ft."
            ),
        ),
        "music21": BinaryStatus(
            available=music21_origin is not None,
            path=music21_origin,
            required_in_current_phase=True,
            message=(
                "music21 engraving engine is ready for offline MusicXML & MIDI sheet generation."
                if music21_origin
                else "music21 is not installed in backend/.venv."
            ),
        ),
        "sheet_transcription": BinaryStatus(
            available=librosa_origin is not None,
            path=(
                basic_pitch_origin
                if (basic_pitch_origin and onnxruntime_origin)
                else librosa_origin
            ),
            required_in_current_phase=True,
            message=(
                "Spotify basic-pitch (ONNX Runtime) + librosa hybrid fallback are ready for on-demand sheet transcription."
                if (basic_pitch_origin and onnxruntime_origin)
                else "Offline librosa CQT/pYIN polyphonic & melodic transcription engine is ready for on-demand sheet generation."
            ),
        ),
    }

    all_required_ok = (
        storage_ready
        and ffmpeg_path is not None
        and yt_dlp_path is not None
        and torch_origin is not None
    )

    return HealthResponse(
        status="ok" if all_required_ok else "degraded",
        phase=4,
        storage_ready=storage_ready,
        storage_path=str(STORAGE_DIR),
        hardware=_detect_hardware(),
        binaries=binaries,
    )
