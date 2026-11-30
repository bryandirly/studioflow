import os
from pathlib import Path
import shutil
import subprocess
from typing import Optional

from fastapi import APIRouter

from app.config import STORAGE_DIR
from app.schemas import BinaryStatus, HardwareStatus, HealthResponse

router = APIRouter(tags=["Health"])


def _find_binary(name: str) -> Optional[str]:
    """Locate a binary on PATH or in common user-local directories."""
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


def _detect_hardware() -> HardwareStatus:
    """Lightweight GPU probe via nvidia-smi (PyTorch CUDA auto-detection is added in Phase 3)."""
    nvidia_smi = _find_binary("nvidia-smi")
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
                    note="NVIDIA GPU detected. Ready for CUDA acceleration in later analysis phases.",
                )
        except Exception:
            pass

    return HardwareStatus(
        cuda_available=False,
        device="cpu",
        gpu_name=None,
        note="No NVIDIA GPU detected via nvidia-smi. StudioFlow will run cleanly on CPU.",
    )


@router.get("/health", response_model=HealthResponse)
def get_health() -> HealthResponse:
    storage_ready = STORAGE_DIR.exists() and os.access(STORAGE_DIR, os.W_OK)

    ffmpeg_path = _find_binary("ffmpeg")
    yt_dlp_path = _find_binary("yt-dlp")
    spotdl_path = _find_binary("spotdl")

    binaries = {
        "ffmpeg": BinaryStatus(
            available=ffmpeg_path is not None,
            path=ffmpeg_path,
            required_in_current_phase=True,
            message=(
                "FFmpeg is installed and ready."
                if ffmpeg_path
                else "FFmpeg is missing. Install FFmpeg (e.g. 'sudo apt install ffmpeg' on Linux/WSL or 'winget install Gyan.FFmpeg' on Windows) and ensure it is on your PATH."
            ),
        ),
        "yt_dlp": BinaryStatus(
            available=yt_dlp_path is not None,
            path=yt_dlp_path,
            required_in_current_phase=False,
            message=(
                "yt-dlp is installed."
                if yt_dlp_path
                else "Not installed yet (optional until Phase 2 URL importing)."
            ),
        ),
        "spotdl": BinaryStatus(
            available=spotdl_path is not None,
            path=spotdl_path,
            required_in_current_phase=False,
            message=(
                "spotdl is installed."
                if spotdl_path
                else "Not installed yet (optional until Phase 2 Spotify importing)."
            ),
        ),
    }

    return HealthResponse(
        status="ok" if storage_ready else "degraded",
        phase=1,
        storage_ready=storage_ready,
        storage_path=str(STORAGE_DIR),
        hardware=_detect_hardware(),
        binaries=binaries,
    )
