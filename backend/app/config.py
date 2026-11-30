from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

STORAGE_DIR = PROJECT_ROOT / "storage"
AUDIO_DIR = STORAGE_DIR / "audio"
COVERS_DIR = AUDIO_DIR / "covers"
STEMS_DIR = STORAGE_DIR / "stems"
MIDI_DIR = STORAGE_DIR / "midi"
MODELS_DIR = STORAGE_DIR / "models"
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
    for directory in (STORAGE_DIR, AUDIO_DIR, COVERS_DIR, STEMS_DIR, MIDI_DIR, MODELS_DIR):
        directory.mkdir(parents=True, exist_ok=True)


def resolve_storage_path(relative_path: str) -> Path:
    """Resolve a path stored relative to STORAGE_DIR safely inside STORAGE_DIR."""
    candidate = (STORAGE_DIR / relative_path).resolve()
    storage_root = STORAGE_DIR.resolve()
    if not str(candidate).startswith(str(storage_root)):
        raise ValueError("Invalid storage path outside storage root.")
    return candidate
