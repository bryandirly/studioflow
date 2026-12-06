import os
from pathlib import Path
import re

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

STUDIOFLOW_HOST = os.environ.get("STUDIOFLOW_HOST", "127.0.0.1")
STUDIOFLOW_PORT = int(os.environ.get("STUDIOFLOW_PORT", "8000"))


def _resolve_initial_storage_dir() -> Path:
    """
    Resolve the persistent user data directory.
    - In Electron desktop mode, `STUDIOFLOW_DATA_DIR` points to `%APPDATA%\\StudioFlow\\storage`
      (or a user-linked folder outside the application installation & dev repo).
    - In standalone dev mode (env unset), falls back to `<repo>/storage`.
    """
    raw = (os.environ.get("STUDIOFLOW_DATA_DIR") or "").strip()
    if raw:
        return Path(raw).expanduser().resolve()
    return (PROJECT_ROOT / "storage").resolve()


STORAGE_DIR = _resolve_initial_storage_dir()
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
CACHE_MOBILE_COVERS_DIR = CACHE_DIR / "mobile_covers"
SYNC_CONFIG_PATH = STORAGE_DIR / "sync_config.json"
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

_STORAGE_SUBDIRS = ("audio/", "sheets/", "stems/", "midi/", "cache/", "models/")
_ABS_STORAGE_MARKER_RE = re.compile(r"(?:^|[\\/])storage[\\/](.+)$", re.IGNORECASE)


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
        CACHE_MOBILE_COVERS_DIR,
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
    """Point PyTorch / HuggingFace / XDG model caches inside STUDIOFLOW_DATA_DIR/models for 100% offline reuse."""
    ensure_storage_dirs()
    os.environ["TORCH_HOME"] = str(MODELS_TORCH_DIR)
    os.environ["HF_HOME"] = str(MODELS_HF_DIR)
    os.environ["HUGGINGFACE_HUB_CACHE"] = str(MODELS_HF_DIR / "hub")
    os.environ["XDG_CACHE_HOME"] = str(MODELS_DIR)


def normalize_portable_storage_path(raw_path: str | None) -> str | None:
    """
    Convert any absolute or Windows-backslash path inside a StudioFlow storage directory
    into a clean POSIX path relative to `STORAGE_DIR` (e.g. `audio/<id>.mp3`).
    Already-relative paths are normalized to forward slashes and returned unchanged.
    """
    if not raw_path:
        return None
    cleaned = raw_path.strip().replace("\\", "/")
    if not cleaned:
        return None

    # Already a clean relative path under known storage roots
    stripped_rel = cleaned.lstrip("./")
    if not cleaned.startswith("/") and not re.match(r"^[A-Za-z]:/", cleaned):
        return stripped_rel

    # Try direct relative_to active STORAGE_DIR first
    try:
        rel = Path(raw_path).resolve().relative_to(STORAGE_DIR.resolve()).as_posix()
        return rel
    except Exception:
        pass

    # Extract relative tail after `/storage/` from legacy moved workspaces (Windows or WSL)
    match = _ABS_STORAGE_MARKER_RE.search(cleaned)
    if match:
        tail = match.group(1).lstrip("/")
        if any(tail.lower().startswith(prefix) for prefix in _STORAGE_SUBDIRS):
            return tail

    return stripped_rel


def resolve_storage_path(relative_path: str) -> Path:
    """Resolve a path stored relative to STORAGE_DIR safely inside STORAGE_DIR."""
    portable = normalize_portable_storage_path(relative_path) or relative_path
    storage_root = STORAGE_DIR.resolve()
    candidate = (storage_root / portable).resolve()
    try:
        candidate.relative_to(storage_root)
    except ValueError as exc:
        raise ValueError("Invalid storage path outside storage root.") from exc
    return candidate
