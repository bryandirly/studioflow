import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

STUDIOFLOW_HOST = os.environ.get("STUDIOFLOW_HOST", "127.0.0.1")
STUDIOFLOW_PORT = int(os.environ.get("STUDIOFLOW_PORT", "8000"))

STORAGE_DIR = PROJECT_ROOT / "storage"
AUDIO_DIR = STORAGE_DIR / "audio"
COVERS_DIR = AUDIO_DIR / "covers"
STEMS_DIR = STORAGE_DIR / "stems"
MIDI_DIR = STORAGE_DIR / "midi"
SHEETS_DIR = STORAGE_DIR / "sheets"
CACHE_DIR = STORAGE_DIR / "cache"
CACHE_TRANSPOSED_DIR = CACHE_DIR / "transposed"
CACHE_STEMS_DIR = CACHE_DIR / "stems"
CACHE_MIXER_STEMS_DIR = CACHE_DIR / "mixer_stems"
CACHE_PEAKS_DIR = CACHE_DIR / "peaks"
MODELS_DIR = STORAGE_DIR / "models"
MODELS_TORCH_DIR = MODELS_DIR / "torch"
MODELS_HF_DIR = MODELS_DIR / "huggingface"
MODELS_BTC_DIR = MODELS_DIR / "btc"
MODELS_WHISPER_DIR = MODELS_DIR / "whisper"
MODELS_BASIC_PITCH_DIR = MODELS_DIR / "basic_pitch"
MODELS_AUDIO_SEPARATOR_DIR = MODELS_DIR / "audio-separator"
MODELS_CLAP_DIR = MODELS_DIR / "clap"
DB_PATH = STORAGE_DIR / "studioflow.db"

ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".flac", ".ogg"}

AUDIO_MIME_TYPES = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
}

COVER_MIME_TO_EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


def ensure_storage_dirs() -> None:
    """Create all local StudioFlow runtime storage directories if missing."""
    for directory in (
        STORAGE_DIR,
        AUDIO_DIR,
        COVERS_DIR,
        STEMS_DIR,
        MIDI_DIR,
        SHEETS_DIR,
        CACHE_DIR,
        CACHE_TRANSPOSED_DIR,
        CACHE_STEMS_DIR,
        CACHE_MIXER_STEMS_DIR,
        CACHE_PEAKS_DIR,
        MODELS_DIR,
        MODELS_TORCH_DIR,
        MODELS_HF_DIR,
        MODELS_BTC_DIR,
        MODELS_WHISPER_DIR,
        MODELS_BASIC_PITCH_DIR,
        MODELS_AUDIO_SEPARATOR_DIR,
        MODELS_CLAP_DIR,
    ):
        directory.mkdir(parents=True, exist_ok=True)


def configure_model_cache_env() -> None:
    """Point PyTorch / HuggingFace / XDG model caches inside /storage/models for 100% offline reuse."""
    ensure_storage_dirs()
    os.environ["TORCH_HOME"] = str(MODELS_TORCH_DIR)
    os.environ["HF_HOME"] = str(MODELS_HF_DIR)
    os.environ["HUGGINGFACE_HUB_CACHE"] = str(MODELS_HF_DIR / "hub")
    os.environ["XDG_CACHE_HOME"] = str(MODELS_DIR)


def resolve_storage_path(relative_path: str) -> Path:
    """Resolve a path stored relative to STORAGE_DIR safely inside STORAGE_DIR."""
    candidate = (STORAGE_DIR / relative_path).resolve()
    storage_root = STORAGE_DIR.resolve()
    if not str(candidate).startswith(str(storage_root)):
        raise ValueError("Invalid storage path outside storage root.")
    return candidate
