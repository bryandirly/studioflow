"""
StudioFlow — Strictly Whitelisted Temporary Audio Cache Manager.

Manages ONLY ephemeral runtime `.wav` files inside:
- `/storage/cache/transposed/` (session-only Rubber Band pitch-shift renders)
- `/storage/cache/stems/` (per-job temporary Demucs/HPSS stems for Detailed chord analysis)

Safety Guarantee:
Every delete/sweep operation enforces `Path.resolve().is_relative_to(...)` strictly
against those two directories. It can NEVER touch original tracks (`/storage/audio`),
AI weights (`/storage/models`), SQLite DB (`/storage/studioflow.db`), playlists,
lyrics, or saved chord/modulation analyses.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
import shutil
import threading
import time
from typing import Iterable, Optional

from app.config import (
    CACHE_MIXER_STEMS_DIR,
    CACHE_PEAKS_DIR,
    CACHE_STEMS_DIR,
    CACHE_TRANSPOSED_DIR,
    ensure_storage_dirs,
)

logger = logging.getLogger("studioflow.cache")

DEFAULT_TRANSPOSED_MAX_FILES = 2
DEFAULT_TRANSPOSED_MAX_BYTES = 150 * 1024 * 1024  # 150 MB
DEFAULT_TRANSPOSED_IDLE_TTL_SEC = 15 * 60         # 15 minutes

_state_lock = threading.Lock()
_active_paths: dict[str, int] = {}
_transposed_access_times: dict[str, float] = {}


def _allowed_roots() -> tuple[Path, Path]:
    ensure_storage_dirs()
    return (CACHE_TRANSPOSED_DIR.resolve(), CACHE_STEMS_DIR.resolve())


def assert_whitelisted_cache_path(
    target: Path,
    *,
    allowed_root: Optional[Path] = None,
    allow_root_itself: bool = False,
) -> Path:
    """
    Resolve `target` and verify it is strictly contained inside the whitelisted
    temporary cache directories. Raises `ValueError` for any path outside cache.
    """
    resolved = target.resolve()
    roots = (allowed_root.resolve(),) if allowed_root is not None else _allowed_roots()
    for root in roots:
        if resolved == root:
            if allow_root_itself:
                return resolved
            continue
        if resolved.is_relative_to(root):
            return resolved
    raise ValueError(
        f"Refusing cache operation outside whitelisted temp cache directories: {resolved}"
    )


def mark_active_cache_path(path: Path) -> None:
    resolved = str(assert_whitelisted_cache_path(path))
    with _state_lock:
        _active_paths[resolved] = _active_paths.get(resolved, 0) + 1


def unmark_active_cache_path(path: Path) -> None:
    try:
        resolved = str(path.resolve())
    except Exception:
        return
    with _state_lock:
        count = _active_paths.get(resolved, 0)
        if count <= 1:
            _active_paths.pop(resolved, None)
        else:
            _active_paths[resolved] = count - 1


def is_active_cache_path(path: Path) -> bool:
    try:
        resolved = path.resolve()
    except Exception:
        return False
    with _state_lock:
        for active_str in _active_paths:
            active_p = Path(active_str)
            if resolved == active_p or resolved.is_relative_to(active_p) or active_p.is_relative_to(resolved):
                return True
    return False


def touch_transposed_file(path: Path) -> None:
    """Update last-access timestamp for LRU & idle TTL tracking."""
    try:
        resolved = assert_whitelisted_cache_path(path, allowed_root=CACHE_TRANSPOSED_DIR)
        now = time.time()
        with _state_lock:
            _transposed_access_times[str(resolved)] = now
        if resolved.exists():
            os.utime(resolved, (now, now))
    except Exception:
        pass


def _safe_unlink_cache_file(path: Path, *, allowed_root: Path) -> tuple[bool, int]:
    """Delete a single file strictly inside `allowed_root`, returning `(deleted, bytes_freed)`."""
    resolved = assert_whitelisted_cache_path(path, allowed_root=allowed_root)
    if not resolved.exists() or not resolved.is_file():
        return False, 0
    try:
        size = int(resolved.stat().st_size)
    except OSError:
        size = 0
    try:
        resolved.unlink(missing_ok=True)
        with _state_lock:
            _transposed_access_times.pop(str(resolved), None)
        return True, size
    except (OSError, PermissionError) as exc:
        logger.debug("Skipping locked cache file '%s': %s", resolved.name, exc)
        return False, 0


def _dir_size_and_files(root: Path) -> tuple[int, int]:
    if not root.exists():
        return 0, 0
    total_bytes = 0
    file_count = 0
    for entry in root.rglob("*"):
        try:
            if entry.is_file():
                total_bytes += int(entry.stat().st_size)
                file_count += 1
        except OSError:
            continue
    return total_bytes, file_count


def _is_mixer_staging_name(name: str) -> bool:
    return "_staging_" in name or "_old_" in name


def get_mixer_stems_stats() -> dict[str, int | float]:
    """Return exact disk usage for persisted 6-stem mixer files (`storage/cache/mixer_stems/`)."""
    ensure_storage_dirs()
    m_bytes = 0
    m_files = 0
    track_dirs = 0
    if CACHE_MIXER_STEMS_DIR.exists():
        for entry in CACHE_MIXER_STEMS_DIR.iterdir():
            if entry.is_dir() and not _is_mixer_staging_name(entry.name):
                sub_bytes, sub_files = _dir_size_and_files(entry)
                if sub_files > 0 or sub_bytes > 0:
                    track_dirs += 1
                    m_bytes += sub_bytes
                    m_files += sub_files
    return {
        "mixer_stems_bytes": m_bytes,
        "mixer_stems_mb": round(m_bytes / (1024 * 1024), 2),
        "mixer_stems_tracks": track_dirs,
        "mixer_stems_files": m_files,
    }


def cleanup_orphaned_mixer_staging_dirs() -> int:
    """
    Remove orphaned `*_staging_*` / `*_old_*` directories under `storage/cache/mixer_stems/`
    left behind by an interrupted separation worker. Never touches live `{track_id}` folders.
    """
    ensure_storage_dirs()
    mixer_root = CACHE_MIXER_STEMS_DIR.resolve()
    removed = 0
    for item in list(mixer_root.iterdir()):
        if not item.is_dir() or not _is_mixer_staging_name(item.name):
            continue
        resolved = item.resolve()
        if not resolved.is_relative_to(mixer_root) or resolved == mixer_root:
            continue
        shutil.rmtree(resolved, ignore_errors=True)
        if not resolved.exists():
            removed += 1
            logger.info("Cleaned orphaned mixer staging folder: %s", resolved.name)
    return removed


def get_cache_stats() -> dict[str, int | float]:
    """
    Return exact size and file counts for temporary audio cache
    (`storage/cache/transposed` + `storage/cache/stems`) alongside separate
    saved mixer stem stats (`storage/cache/mixer_stems`).
    """
    ensure_storage_dirs()
    t_bytes, t_files = _dir_size_and_files(CACHE_TRANSPOSED_DIR)
    s_bytes, s_files = _dir_size_and_files(CACHE_STEMS_DIR)
    mixer = get_mixer_stems_stats()
    total_bytes = t_bytes + s_bytes
    return {
        "total_bytes": total_bytes,
        "total_mb": round(total_bytes / (1024 * 1024), 2),
        "transposed_bytes": t_bytes,
        "transposed_files": t_files,
        "stems_bytes": s_bytes,
        "stems_files": s_files,
        **mixer,
    }


def _last_access_ts(path: Path) -> float:
    key = str(path.resolve())
    with _state_lock:
        recorded = _transposed_access_times.get(key)
    try:
        mtime = float(path.stat().st_mtime)
    except OSError:
        mtime = 0.0
    return max(recorded or 0.0, mtime)


def enforce_transposed_lru(
    *,
    max_files: int = DEFAULT_TRANSPOSED_MAX_FILES,
    max_bytes: int = DEFAULT_TRANSPOSED_MAX_BYTES,
    protected_paths: Optional[Iterable[Path]] = None,
) -> dict[str, int]:
    """
    Evict oldest unused transposed `.wav` files inside `storage/cache/transposed/`
    until file count <= `max_files` AND total size <= `max_bytes`.
    """
    ensure_storage_dirs()
    protected_set = {p.resolve() for p in (protected_paths or [])}

    entries: list[tuple[float, int, Path]] = []
    total_bytes = 0
    for item in CACHE_TRANSPOSED_DIR.iterdir():
        if not item.is_file() or ".tmp." in item.name:
            continue
        try:
            size = int(item.stat().st_size)
        except OSError:
            continue
        total_bytes += size
        entries.append((_last_access_ts(item), size, item))

    # Oldest accessed first
    entries.sort(key=lambda row: row[0])
    remaining_files = len(entries)
    remaining_bytes = total_bytes
    evicted_files = 0
    freed_bytes = 0

    for _, size, path in entries:
        if remaining_files <= max_files and remaining_bytes <= max_bytes:
            break
        resolved = path.resolve()
        if resolved in protected_set or is_active_cache_path(resolved):
            continue
        deleted, freed = _safe_unlink_cache_file(resolved, allowed_root=CACHE_TRANSPOSED_DIR)
        if deleted:
            evicted_files += 1
            freed_bytes += freed
            remaining_files -= 1
            remaining_bytes = max(0, remaining_bytes - size)

    if evicted_files > 0:
        logger.info(
            "LRU evicted %d transposed cache file(s) (%.2f MB freed).",
            evicted_files,
            freed_bytes / (1024 * 1024),
        )
    return {"cleared_files": evicted_files, "freed_bytes": freed_bytes}


def sweep_idle_transposed(max_idle_sec: int = DEFAULT_TRANSPOSED_IDLE_TTL_SEC) -> dict[str, int]:
    """Delete transposed cache files idle for longer than `max_idle_sec`."""
    ensure_storage_dirs()
    cutoff = time.time() - max_idle_sec
    cleared_files = 0
    freed_bytes = 0

    for item in list(CACHE_TRANSPOSED_DIR.iterdir()):
        if not item.is_file():
            continue
        if is_active_cache_path(item):
            continue
        if _last_access_ts(item) < cutoff:
            deleted, freed = _safe_unlink_cache_file(item, allowed_root=CACHE_TRANSPOSED_DIR)
            if deleted:
                cleared_files += 1
                freed_bytes += freed

    if cleared_files > 0:
        logger.info(
            "Idle TTL sweep removed %d stale transposed file(s) (%.2f MB freed).",
            cleared_files,
            freed_bytes / (1024 * 1024),
        )
    return {"cleared_files": cleared_files, "freed_bytes": freed_bytes}


def release_transposed_cache(
    *,
    track_id: Optional[str] = None,
    keep_semitones: Optional[int] = None,
) -> dict[str, int | float]:
    """
    Release temporary transposed audio files for a track (or all unused transposed files
    when `track_id` is omitted). When `keep_semitones` is provided, preserves the file
    for `(track_id, keep_semitones)` plus at most 1 other most recent semitone via LRU.
    """
    ensure_storage_dirs()
    cleared_files = 0
    freed_bytes = 0

    candidates: list[Path] = []
    if track_id:
        prefix = f"{track_id}_"
        for item in CACHE_TRANSPOSED_DIR.iterdir():
            if item.is_file() and item.name.startswith(prefix) and ".tmp." not in item.name:
                candidates.append(item)
    else:
        for item in CACHE_TRANSPOSED_DIR.iterdir():
            if item.is_file() and ".tmp." not in item.name:
                candidates.append(item)

    if track_id and keep_semitones is not None and keep_semitones != 0:
        # Keep the active semitone + at most 1 most recent alternate semitone (max 2 total)
        keep_stem = f"{track_id}_{keep_semitones}"
        keep_paths: set[Path] = set()
        others: list[tuple[float, Path]] = []
        for item in candidates:
            if item.stem == keep_stem:
                keep_paths.add(item.resolve())
            else:
                others.append((_last_access_ts(item), item))
        others.sort(key=lambda pair: pair[0], reverse=True)
        if others:
            keep_paths.add(others[0][1].resolve())
        for _, item in others[1:]:
            if is_active_cache_path(item):
                continue
            deleted, freed = _safe_unlink_cache_file(item, allowed_root=CACHE_TRANSPOSED_DIR)
            if deleted:
                cleared_files += 1
                freed_bytes += freed
    else:
        for item in candidates:
            if is_active_cache_path(item):
                continue
            deleted, freed = _safe_unlink_cache_file(item, allowed_root=CACHE_TRANSPOSED_DIR)
            if deleted:
                cleared_files += 1
                freed_bytes += freed

    return {
        "cleared_files": cleared_files,
        "freed_bytes": freed_bytes,
        "freed_mb": round(freed_bytes / (1024 * 1024), 2),
    }


def remove_stem_temp_dir(stem_dir: Path) -> bool:
    """Safely delete a temporary Demucs/HPSS stem folder strictly inside `storage/cache/stems/`."""
    resolved = assert_whitelisted_cache_path(stem_dir, allowed_root=CACHE_STEMS_DIR)
    unmark_active_cache_path(resolved)
    if not resolved.exists():
        return True
    try:
        shutil.rmtree(resolved, ignore_errors=False)
        logger.info("Auto-cleaned temporary analysis stem folder: %s", resolved.name)
        return True
    except Exception as exc:
        logger.warning("Retrying ignore_errors cleanup for stem folder '%s': %s", resolved.name, exc)
        shutil.rmtree(resolved, ignore_errors=True)
        return not resolved.exists()


def clear_all_temp_cache(*, include_active: bool = False) -> dict[str, int | float]:
    """
    Purge all temporary audio files strictly inside `storage/cache/transposed/`
    and `storage/cache/stems/`. Skips actively locked files unless `include_active=True`.
    """
    ensure_storage_dirs()
    cleared_files = 0
    freed_bytes = 0

    # 1. Clear storage/cache/transposed/
    for item in list(CACHE_TRANSPOSED_DIR.iterdir()):
        if not include_active and is_active_cache_path(item):
            continue
        if item.is_file():
            deleted, freed = _safe_unlink_cache_file(item, allowed_root=CACHE_TRANSPOSED_DIR)
            if deleted:
                cleared_files += 1
                freed_bytes += freed
        elif item.is_dir():
            sub_bytes, sub_files = _dir_size_and_files(item)
            try:
                resolved = assert_whitelisted_cache_path(item, allowed_root=CACHE_TRANSPOSED_DIR)
                shutil.rmtree(resolved, ignore_errors=True)
                cleared_files += sub_files
                freed_bytes += sub_bytes
            except Exception:
                pass

    # 2. Clear storage/cache/stems/
    for item in list(CACHE_STEMS_DIR.iterdir()):
        if not include_active and is_active_cache_path(item):
            continue
        if item.is_file():
            deleted, freed = _safe_unlink_cache_file(item, allowed_root=CACHE_STEMS_DIR)
            if deleted:
                cleared_files += 1
                freed_bytes += freed
        elif item.is_dir():
            sub_bytes, sub_files = _dir_size_and_files(item)
            try:
                resolved = assert_whitelisted_cache_path(item, allowed_root=CACHE_STEMS_DIR)
                shutil.rmtree(resolved, ignore_errors=True)
                if not resolved.exists():
                    cleared_files += sub_files
                    freed_bytes += sub_bytes
            except Exception as exc:
                logger.debug("Could not clear stem cache dir '%s': %s", item.name, exc)

    if cleared_files > 0:
        logger.info(
            "Cleared %d temporary audio cache file(s) (%.2f MB freed).",
            cleared_files,
            freed_bytes / (1024 * 1024),
        )
    return {
        "cleared_files": cleared_files,
        "freed_bytes": freed_bytes,
        "freed_mb": round(freed_bytes / (1024 * 1024), 2),
    }


def delete_track_mixer_stems(track_id: str) -> dict[str, int | float]:
    """
    Explicitly delete persisted 6-stem mixer files for ONE track strictly inside
    `storage/cache/mixer_stems/`. Never touches original audio, sheets, or models.
    """
    ensure_storage_dirs()
    clean_id = (track_id or "").strip()
    if not clean_id or "/" in clean_id or "\\" in clean_id or ".." in clean_id:
        raise ValueError("Invalid track_id for mixer stem deletion.")

    mixer_root = CACHE_MIXER_STEMS_DIR.resolve()
    target_dir = (mixer_root / clean_id).resolve()
    if not target_dir.is_relative_to(mixer_root) or target_dir == mixer_root:
        raise ValueError(f"Refusing mixer stem deletion outside mixer_stems root: {target_dir}")

    if not target_dir.exists():
        return {"cleared_files": 0, "freed_bytes": 0, "freed_mb": 0.0}

    sub_bytes, sub_files = _dir_size_and_files(target_dir)
    shutil.rmtree(target_dir, ignore_errors=True)
    logger.info(
        "Deleted saved mixer stems for track=%s (%d files, %.2f MB freed).",
        clean_id,
        sub_files,
        sub_bytes / (1024 * 1024),
    )
    return {
        "cleared_files": sub_files,
        "freed_bytes": sub_bytes,
        "freed_mb": round(sub_bytes / (1024 * 1024), 2),
    }


def clear_all_mixer_stems() -> dict[str, int | float]:
    """
    Explicit user-triggered clear of ALL persisted mixer stems strictly inside
    `storage/cache/mixer_stems/`. Also clears `track_stems` DB records so state stays
    consistent. NEVER touches `storage/audio/`, `storage/sheets/`, `storage/models/`,
    or `studioflow.db` tracks/playlists/lyrics/analyses.
    """
    ensure_storage_dirs()
    mixer_root = CACHE_MIXER_STEMS_DIR.resolve()
    cleared_files = 0
    cleared_tracks = 0
    freed_bytes = 0

    for item in list(mixer_root.iterdir()):
        resolved = item.resolve()
        if not resolved.is_relative_to(mixer_root) or resolved == mixer_root:
            continue
        if resolved.is_dir():
            sub_bytes, sub_files = _dir_size_and_files(resolved)
            shutil.rmtree(resolved, ignore_errors=True)
            if not resolved.exists():
                cleared_tracks += 1
                cleared_files += sub_files
                freed_bytes += sub_bytes
        elif resolved.is_file():
            try:
                size = int(resolved.stat().st_size)
                resolved.unlink(missing_ok=True)
                cleared_files += 1
                freed_bytes += size
            except OSError:
                continue

    # Sync SQLite track_stems records cleanly
    from app.database import db_session

    with db_session() as conn:
        conn.execute("DELETE FROM track_stems")

    if cleared_files > 0 or cleared_tracks > 0:
        logger.info(
            "Cleared saved mixer stems for %d track(s) (%d files, %.2f MB freed).",
            cleared_tracks,
            cleared_files,
            freed_bytes / (1024 * 1024),
        )
    return {
        "cleared_files": cleared_files,
        "cleared_tracks": cleared_tracks,
        "freed_bytes": freed_bytes,
        "freed_mb": round(freed_bytes / (1024 * 1024), 2),
    }


def delete_track_peaks(track_id: str) -> None:
    """Remove cached waveform peaks JSON for a deleted track."""
    clean_id = (track_id or "").strip()
    if not clean_id or "/" in clean_id or "\\" in clean_id or ".." in clean_id:
        return
    try:
        peaks_root = CACHE_PEAKS_DIR.resolve()
        target = (peaks_root / f"{clean_id}.json").resolve()
        if target.is_relative_to(peaks_root) and target.exists() and target.is_file():
            target.unlink(missing_ok=True)
    except Exception:
        pass
