"""
StudioFlow v1.0.6 — Laptop-to-Phone Zero-Compression Offline Sync Service.

- Persists a 32-byte URL-safe pairing token & paired-device registry in
  `STUDIOFLOW_DATA_DIR/sync_config.json` (never inside Git).
- Builds compact delta manifests (`/api/sync/manifest?since=`) containing track metadata,
  ordered playlists, synced/syllable lyrics + romanization, and chord analyses, while
  STRICTLY excluding AI models, temp caches, waveform peaks, sheets, and 6-stem WAVs.
- Serves original audio byte-for-byte with ZERO compression/transcoding.
- Generates & caches lightweight 320x320 JPEG cover thumbnails (~15–30 KB) for phones.
"""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import hmac
import json
import logging
from pathlib import Path
import secrets
import socket
import threading
from typing import Any, Optional

from app.config import (
    AUDIO_MIME_TYPES,
    CACHE_MOBILE_COVERS_DIR,
    SYNC_CONFIG_PATH,
    resolve_storage_path,
)
from app.database import db_session
from app.services.lyrics import row_to_track_lyrics

logger = logging.getLogger("studioflow.sync")

APP_VERSION = "1.0.10"
MOBILE_COVER_MAX_DIM = 320
MOBILE_COVER_JPEG_QUALITY = 82

_config_lock = threading.Lock()


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso_dt(value: Optional[str]) -> Optional[datetime]:
    if not value or not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    try:
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _default_server_name() -> str:
    try:
        host = (socket.gethostname() or "").strip()
        if host:
            return host
    except Exception:
        pass
    return "StudioFlow Desktop"


def _write_sync_config_locked(cfg: dict[str, Any]) -> None:
    SYNC_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = SYNC_CONFIG_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(SYNC_CONFIG_PATH)


def get_or_create_sync_config() -> dict[str, Any]:
    """Load persistent sync token & paired device config from STUDIOFLOW_DATA_DIR/sync_config.json."""
    with _config_lock:
        if SYNC_CONFIG_PATH.exists():
            try:
                parsed = json.loads(SYNC_CONFIG_PATH.read_text(encoding="utf-8"))
                if (
                    isinstance(parsed, dict)
                    and isinstance(parsed.get("sync_token"), str)
                    and len(parsed["sync_token"]) >= 24
                ):
                    parsed.setdefault("server_name", _default_server_name())
                    parsed.setdefault("paired_devices", [])
                    parsed.setdefault("created_at", _utc_now_iso())
                    return parsed
            except Exception as exc:
                logger.warning("Failed to parse sync_config.json (%s); regenerating cleanly.", exc)

        cfg = {
            "sync_token": secrets.token_urlsafe(32),
            "server_name": _default_server_name(),
            "created_at": _utc_now_iso(),
            "paired_devices": [],
        }
        _write_sync_config_locked(cfg)
        return cfg


def verify_sync_token(candidate: Optional[str]) -> bool:
    if not candidate or not isinstance(candidate, str):
        return False
    cfg = get_or_create_sync_config()
    expected = str(cfg.get("sync_token") or "")
    if not expected:
        return False
    return hmac.compare_digest(candidate.strip(), expected)


def regenerate_sync_token() -> dict[str, Any]:
    """Rotate the 32-byte pairing token immediately, revoking previously paired devices."""
    with _config_lock:
        server_name = _default_server_name()
        if SYNC_CONFIG_PATH.exists():
            try:
                old = json.loads(SYNC_CONFIG_PATH.read_text(encoding="utf-8"))
                if isinstance(old, dict) and old.get("server_name"):
                    server_name = str(old["server_name"])
            except Exception:
                pass
        cfg = {
            "sync_token": secrets.token_urlsafe(32),
            "server_name": server_name,
            "created_at": _utc_now_iso(),
            "paired_devices": [],
        }
        _write_sync_config_locked(cfg)
        return cfg


def record_paired_device(device_name: Optional[str], client_ip: Optional[str]) -> None:
    """Record a recent successful mobile connection for transparency in desktop UI."""
    label = (device_name or "Android Phone").strip()[:64] or "Android Phone"
    ip_str = (client_ip or "").strip()[:64]
    now = _utc_now_iso()
    with _config_lock:
        cfg = None
        if SYNC_CONFIG_PATH.exists():
            try:
                cfg = json.loads(SYNC_CONFIG_PATH.read_text(encoding="utf-8"))
            except Exception:
                cfg = None
        if not isinstance(cfg, dict) or not cfg.get("sync_token"):
            return
        devices = cfg.get("paired_devices")
        if not isinstance(devices, list):
            devices = []
        updated = [
            d for d in devices
            if isinstance(d, dict) and not (d.get("name") == label and d.get("ip") == ip_str)
        ]
        updated.insert(0, {"name": label, "ip": ip_str, "last_seen_at": now})
        cfg["paired_devices"] = updated[:10]
        try:
            _write_sync_config_locked(cfg)
        except Exception:
            pass


def get_sync_library_summary() -> dict[str, Any]:
    """Compute library stats (track count, playlist count, exact total original audio bytes)."""
    cfg = get_or_create_sync_config()
    total_audio_bytes = 0
    track_count = 0
    playlist_count = 0

    with db_session() as conn:
        track_rows = conn.execute("SELECT id, file_path FROM tracks").fetchall()
        pl_row = conn.execute("SELECT COUNT(*) AS cnt FROM playlists").fetchone()
        playlist_count = int(pl_row["cnt"]) if pl_row is not None else 0

    for row in track_rows:
        track_count += 1
        try:
            p = resolve_storage_path(str(row["file_path"]))
            if p.exists() and p.is_file():
                total_audio_bytes += p.stat().st_size
        except Exception:
            pass

    return {
        "app": "StudioFlow",
        "version": APP_VERSION,
        "server_name": str(cfg.get("server_name") or _default_server_name()),
        "track_count": track_count,
        "playlist_count": playlist_count,
        "total_audio_bytes": total_audio_bytes,
    }


def _safe_json_loads(raw: Optional[str], default: Any) -> Any:
    if not raw:
        return default
    try:
        parsed = json.loads(raw)
        return parsed if parsed is not None else default
    except Exception:
        return default


def _short_hash(payload: Any) -> str:
    """Deterministic 12-hex SHA-1 fingerprint for granular client-side sync diffing."""
    canonical = json.dumps(
        payload,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha1(canonical.encode("utf-8")).hexdigest()[:12]


def build_sync_manifest(since: Optional[str] = None) -> dict[str, Any]:
    """
    Build the lightweight hash-annotated sync manifest for StudioFlow Mobile.
    Includes complete read-only chord analyses (beats, downbeats, chords, keys, normal+detailed),
    synced/syllable lyrics + romanization, and deterministic per-track revision hashes while
    STRICTLY excluding AI models, temp caches, waveform peaks, sheets, and 6-stem WAVs.
    """
    cfg = get_or_create_sync_config()
    server_time = _utc_now_iso()
    since_dt = _parse_iso_dt(since)

    with db_session() as conn:
        track_rows = conn.execute(
            """
            SELECT
                id, title, artist, album, duration_sec, file_path, cover_path,
                source_type, bpm, time_signature, detected_language,
                is_liked, liked_at, genre, active_chord_mode, created_at
            FROM tracks
            ORDER BY created_at DESC
            """
        ).fetchall()

        lyrics_rows = conn.execute("SELECT * FROM track_lyrics").fetchall()
        analyses_rows = conn.execute(
            """
            SELECT
                track_id, mode, bpm, time_signature, estimated_key,
                key_segments_json, beats_json, downbeats_json, chords_json,
                chord_engine, analysis_status, analyzed_at
            FROM track_chord_analyses
            WHERE analysis_status = 'completed'
            """
        ).fetchall()

        playlist_rows = conn.execute(
            """
            SELECT id, name, COALESCE(description, '') AS description, created_at,
                   COALESCE(updated_at, created_at) AS updated_at
            FROM playlists
            ORDER BY created_at ASC
            """
        ).fetchall()

        pt_rows = conn.execute(
            """
            SELECT playlist_id, track_id, position
            FROM playlist_tracks
            ORDER BY playlist_id ASC, position ASC
            """
        ).fetchall()

        tombstone_rows = conn.execute(
            "SELECT entity_type, entity_id, deleted_at FROM sync_tombstones"
        ).fetchall()

    # Index lyrics by track_id
    lyrics_by_track: dict[str, dict[str, Any]] = {}
    lyrics_updated_by_track: dict[str, Optional[str]] = {}
    lyrics_hash_by_track: dict[str, Optional[str]] = {}
    for lrow in lyrics_rows:
        tid = str(lrow["track_id"])
        try:
            parsed_lyrics = row_to_track_lyrics(lrow)
            dumped = parsed_lyrics.model_dump()
            lyrics_by_track[tid] = dumped
            lyrics_updated_by_track[tid] = str(lrow["updated_at"] or "")
            has_content = bool(
                (dumped.get("lines") and len(dumped["lines"]) > 0)
                or (dumped.get("synced_lyrics") or "").strip()
                or (dumped.get("plain_lyrics") or "").strip()
            )
            lyrics_hash_by_track[tid] = (
                _short_hash(
                    {
                        "synced_lyrics": dumped.get("synced_lyrics"),
                        "plain_lyrics": dumped.get("plain_lyrics"),
                        "lines": dumped.get("lines"),
                        "lyrics_offset_ms": dumped.get("lyrics_offset_ms"),
                        "detected_language": dumped.get("detected_language"),
                    }
                )
                if has_content
                else None
            )
        except Exception as exc:
            logger.debug("Skipping malformed lyrics row for %s: %s", tid, exc)

    # Index completed chord analyses by track_id -> { normal, detailed } (including full beats & downbeats)
    analyses_by_track: dict[str, dict[str, Any]] = {}
    analysis_updated_by_track: dict[str, Optional[str]] = {}
    for arow in analyses_rows:
        tid = str(arow["track_id"])
        mode = "detailed" if str(arow["mode"]) == "detailed" else "normal"
        chords = _safe_json_loads(arow["chords_json"], [])
        if not isinstance(chords, list) or len(chords) == 0:
            continue
        key_segs = _safe_json_loads(arow["key_segments_json"], [])
        beats = _safe_json_loads(arow["beats_json"], [])
        downbeats = _safe_json_loads(arow["downbeats_json"], [])
        analyses_by_track.setdefault(tid, {})[mode] = {
            "mode": mode,
            "bpm": arow["bpm"],
            "time_signature": arow["time_signature"],
            "estimated_key": arow["estimated_key"],
            "key_segments": key_segs if isinstance(key_segs, list) else [],
            "beats": beats if isinstance(beats, list) else [],
            "downbeats": downbeats if isinstance(downbeats, list) else [],
            "chords": chords,
            "chord_engine": arow["chord_engine"],
            "analyzed_at": arow["analyzed_at"],
        }
        cur_ts = str(arow["analyzed_at"] or "")
        prev_ts = analysis_updated_by_track.get(tid) or ""
        if cur_ts > prev_ts:
            analysis_updated_by_track[tid] = cur_ts

    # Index playlist track orders
    playlist_track_ids: dict[str, list[str]] = {}
    for pt in pt_rows:
        playlist_track_ids.setdefault(str(pt["playlist_id"]), []).append(str(pt["track_id"]))

    all_track_ids: list[str] = []
    tracks_payload: list[dict[str, Any]] = []
    total_audio_bytes = 0

    for trow in track_rows:
        tid = str(trow["id"])
        try:
            audio_path = resolve_storage_path(str(trow["file_path"]))
            if not audio_path.exists() or not audio_path.is_file():
                continue
            stat = audio_path.stat()
            audio_size = int(stat.st_size)
            audio_mtime_iso = datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat()
        except Exception:
            continue

        all_track_ids.append(tid)
        total_audio_bytes += audio_size

        has_cover = False
        cover_mtime_ns = 0
        if trow["cover_path"]:
            try:
                cp = resolve_storage_path(str(trow["cover_path"]))
                if cp.exists() and cp.is_file():
                    has_cover = True
                    cover_mtime_ns = int(cp.stat().st_mtime_ns)
            except Exception:
                has_cover = False
                cover_mtime_ns = 0

        # Compute effective `updated_at` across track, likes, lyrics, and chord analyses
        candidates = [
            _parse_iso_dt(trow["created_at"]),
            _parse_iso_dt(trow["liked_at"]),
            _parse_iso_dt(lyrics_updated_by_track.get(tid)),
            _parse_iso_dt(analysis_updated_by_track.get(tid)),
            _parse_iso_dt(audio_mtime_iso),
        ]
        valid_dts = [d for d in candidates if d is not None]
        effective_dt = max(valid_dts) if valid_dts else datetime.now(timezone.utc)
        effective_iso = effective_dt.isoformat()

        if since_dt is not None and effective_dt <= since_dt:
            continue

        ext = audio_path.suffix.lower() or ".mp3"
        mime = AUDIO_MIME_TYPES.get(ext, "application/octet-stream")
        active_chord_mode = str(trow["active_chord_mode"] or "normal")
        track_analyses = analyses_by_track.get(tid, {})

        chords_hash = (
            _short_hash(
                {
                    "active_chord_mode": active_chord_mode,
                    "analyses": {
                        m: {
                            "bpm": a.get("bpm"),
                            "time_signature": a.get("time_signature"),
                            "estimated_key": a.get("estimated_key"),
                            "key_segments": a.get("key_segments"),
                            "chords": a.get("chords"),
                            "chord_engine": a.get("chord_engine"),
                        }
                        for m, a in sorted(track_analyses.items())
                    },
                }
            )
            if track_analyses
            else None
        )
        metadata_hash = _short_hash(
            {
                "title": str(trow["title"]),
                "artist": str(trow["artist"] or "Unknown Artist"),
                "album": str(trow["album"] or "Unknown Album"),
                "genre": trow["genre"],
                "has_cover": has_cover,
                "cover_mtime_ns": cover_mtime_ns,
            }
        )

        tracks_payload.append(
            {
                "id": tid,
                "title": str(trow["title"]),
                "artist": str(trow["artist"] or "Unknown Artist"),
                "album": str(trow["album"] or "Unknown Album"),
                "duration_sec": round(float(trow["duration_sec"] or 0.0), 3),
                "source_type": str(trow["source_type"] or "upload"),
                "bpm": trow["bpm"],
                "time_signature": trow["time_signature"],
                "detected_language": trow["detected_language"],
                "is_liked": bool(trow["is_liked"]),
                "genre": trow["genre"],
                "active_chord_mode": active_chord_mode,
                "created_at": str(trow["created_at"]),
                "updated_at": effective_iso,
                "audio_ext": ext,
                "audio_mime": mime,
                "audio_size_bytes": audio_size,
                "audio_size": audio_size,
                "has_cover": has_cover,
                "lyrics_hash": lyrics_hash_by_track.get(tid),
                "chords_hash": chords_hash,
                "metadata_hash": metadata_hash,
                "lyrics": lyrics_by_track.get(tid),
                "analyses": track_analyses,
            }
        )

    playlists_payload: list[dict[str, Any]] = []
    for prow in playlist_rows:
        pid = str(prow["id"])
        ordered_ids = playlist_track_ids.get(pid, [])
        pl_name = str(prow["name"])
        pl_desc = str(prow["description"] or "")
        playlists_payload.append(
            {
                "id": pid,
                "name": pl_name,
                "description": pl_desc,
                "track_ids": ordered_ids,
                "playlist_hash": _short_hash(
                    {"name": pl_name, "description": pl_desc, "track_ids": ordered_ids}
                ),
                "created_at": str(prow["created_at"]),
                "updated_at": str(prow["updated_at"] or prow["created_at"]),
            }
        )

    deleted_track_ids: list[str] = []
    deleted_playlist_ids: list[str] = []
    live_track_set = set(all_track_ids)
    live_pl_set = {p["id"] for p in playlists_payload}

    for ts_row in tombstone_rows:
        etype = str(ts_row["entity_type"])
        eid = str(ts_row["entity_id"])
        del_dt = _parse_iso_dt(ts_row["deleted_at"])
        if since_dt is not None and del_dt is not None and del_dt <= since_dt:
            continue
        if etype == "track" and eid not in live_track_set:
            deleted_track_ids.append(eid)
        elif etype == "playlist" and eid not in live_pl_set:
            deleted_playlist_ids.append(eid)

    return {
        "app": "StudioFlow",
        "version": APP_VERSION,
        "server_name": str(cfg.get("server_name") or _default_server_name()),
        "server_time": server_time,
        "full_sync": since_dt is None,
        "total_track_count": len(all_track_ids),
        "total_audio_bytes": total_audio_bytes,
        "all_track_ids": all_track_ids,
        "tracks": tracks_payload,
        "playlists": playlists_payload,
        "deleted_track_ids": deleted_track_ids,
        "deleted_playlist_ids": deleted_playlist_ids,
    }


def get_or_create_mobile_cover(track_id: str) -> Optional[Path]:
    """
    Generate and cache a lightweight 320x320 JPEG thumbnail (~15–30 KB) for mobile transfer.
    Returns None if the track has no cover art.
    """
    with db_session() as conn:
        row = conn.execute(
            "SELECT cover_path FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()
    if row is None or not row["cover_path"]:
        return None

    source_path = resolve_storage_path(str(row["cover_path"]))
    if not source_path.exists() or not source_path.is_file():
        return None

    CACHE_MOBILE_COVERS_DIR.mkdir(parents=True, exist_ok=True)
    cached_path = CACHE_MOBILE_COVERS_DIR / f"{track_id}.jpg"
    src_mtime = source_path.stat().st_mtime

    if cached_path.exists() and cached_path.stat().st_mtime >= src_mtime and cached_path.stat().st_size > 0:
        return cached_path

    try:
        from PIL import Image

        with Image.open(source_path) as img:
            if img.mode not in ("RGB",):
                img = img.convert("RGB")
            img.thumbnail((MOBILE_COVER_MAX_DIM, MOBILE_COVER_MAX_DIM), Image.Resampling.LANCZOS)
            tmp_out = cached_path.with_suffix(".tmp.jpg")
            img.save(tmp_out, format="JPEG", quality=MOBILE_COVER_JPEG_QUALITY, optimize=True)
            tmp_out.replace(cached_path)
        return cached_path
    except Exception as exc:
        logger.warning("Failed to resize mobile cover for %s (%s); falling back to original.", track_id, exc)
        return source_path
