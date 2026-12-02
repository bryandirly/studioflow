from datetime import datetime, timezone
import json
import logging
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time
from typing import Any, Optional
import urllib.parse
import urllib.request
import uuid

from mutagen.id3 import APIC, ID3, TALB, TIT2, TPE1, ID3NoHeaderError

from app.config import ALLOWED_AUDIO_EXTENSIONS, AUDIO_DIR, STORAGE_DIR
from app.database import db_session
from app.routers.health import find_binary
from app.services.dedup_service import (
    DuplicateMatch,
    compute_canonical_key,
    compute_file_sha256,
    extract_source_identity,
    find_existing_duplicate,
)
from app.services.job_queue import update_job
from app.services.lyrics import auto_fetch_lyrics_for_track
from app.services.metadata import extract_audio_metadata, save_optimized_cover
from app.services.title_cleaner import clean_track_metadata

logger = logging.getLogger("studioflow.downloader")

MAX_PLAYLIST_ITEMS = 25


def detect_url_source(raw_url: str) -> tuple[str, str]:
    """Classify a URL into (source, kind) or raise ValueError if unsupported."""
    url = raw_url.strip()
    if not url:
        raise ValueError("Please enter a YouTube or Spotify URL.")

    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Please enter a valid http:// or https:// URL.")

    host = parsed.netloc.lower()
    if host.startswith("www."):
        host = host[4:]
    path = parsed.path.lower().rstrip("/")
    query = urllib.parse.parse_qs(parsed.query)

    # YouTube & YouTube Music
    if host in ("youtube.com", "m.youtube.com", "music.youtube.com"):
        if path == "/playlist" and "list" in query:
            return ("youtube", "playlist")
        if path in ("/watch", "/live") or path.startswith("/shorts/") or path.startswith("/embed/"):
            return ("youtube", "video")
        raise ValueError("Unsupported YouTube URL. Please paste a YouTube video or playlist link.")

    if host == "youtu.be":
        if len(path.strip("/")) > 0:
            return ("youtube", "video")
        raise ValueError("Incomplete youtu.be link. Please paste the full video URL.")

    # Spotify (supports optional locale prefix like /intl-id/track/...)
    if host == "open.spotify.com":
        segments = [seg for seg in path.split("/") if seg]
        if segments and segments[0].startswith("intl-"):
            segments = segments[1:]
        if len(segments) >= 2:
            entity = segments[0]
            if entity == "track":
                return ("spotify", "track")
            if entity == "playlist":
                return ("spotify", "playlist")
            if entity == "album":
                return ("spotify", "album")
        raise ValueError(
            "Unsupported Spotify URL. Please paste a Spotify track, album, or playlist link."
        )

    raise ValueError(
        "Unsupported URL source. StudioFlow supports YouTube and Spotify links."
    )


def _require_ffmpeg() -> str:
    ffmpeg_path = find_binary("ffmpeg")
    if not ffmpeg_path:
        raise RuntimeError(
            "FFmpeg is required to convert downloaded audio. Please install FFmpeg and try again."
        )
    return ffmpeg_path


def _normalize_match_text(text: Optional[str]) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()
    return re.sub(r"\s+", " ", cleaned)


def _find_existing_track(
    *,
    source_url: Optional[str] = None,
    title: Optional[str] = None,
    artist: Optional[str] = None,
    duration_sec: Optional[float] = None,
    content_hash: Optional[str] = None,
) -> Optional[DuplicateMatch]:
    """3-layer duplicate check against the SQLite library."""
    with db_session() as conn:
        return find_existing_duplicate(
            conn,
            source_url=source_url,
            title=title,
            artist=artist,
            duration_sec=duration_sec,
            content_hash=content_hash,
        )


def _find_existing_track_id(
    *,
    source_url: Optional[str] = None,
    title: Optional[str] = None,
    artist: Optional[str] = None,
    duration_sec: Optional[float] = None,
) -> Optional[str]:
    match = _find_existing_track(
        source_url=source_url,
        title=title,
        artist=artist,
        duration_sec=duration_sec,
    )
    return match.track_id if match is not None else None


def _schedule_background_genre_classification(track_id: str) -> None:
    """Spawn a lightweight daemon thread to auto-classify track genre without delaying download completion."""
    def _worker() -> None:
        from app.services.genre_service import auto_classify_genre_background

        auto_classify_genre_background(track_id)

    threading.Thread(target=_worker, name=f"genre-{track_id[:8]}", daemon=True).start()


def _ingest_audio_file(
    src_file: Path,
    *,
    source_type: str,
    source_url: str,
    fallback_title: Optional[str] = None,
    fallback_artist: Optional[str] = None,
    fallback_album: Optional[str] = None,
    fallback_cover_url: Optional[str] = None,
) -> tuple[str, str, Optional[str], bool]:
    """
    Move an audio file into /storage/audio, clean metadata, verify against 3-layer
    dedup, insert into SQLite, and auto-fetch lyrics/genre.
    Returns `(track_id, final_title, lyrics_status, was_duplicate)`.
    """
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    ext = src_file.suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        ext = ".mp3"

    content_hash = compute_file_sha256(src_file)
    track_id = str(uuid.uuid4())
    dest_path = AUDIO_DIR / f"{track_id}{ext}"
    shutil.move(str(src_file), str(dest_path))

    meta = extract_audio_metadata(dest_path, fallback_title or src_file.name, track_id)

    title = meta.title
    artist = meta.artist
    album = meta.album
    cover_rel_path = meta.cover_rel_path

    # Apply metadata fallbacks when embedded tags are missing or generic
    if fallback_title and (not title or title == src_file.stem):
        title = fallback_title
    if fallback_artist and artist == "Unknown Artist":
        artist = fallback_artist
    if fallback_album and album == "Unknown Album":
        album = fallback_album

    # Deterministic v1.0.2 title & featured-artist cleaning
    title, artist = clean_track_metadata(title, artist)
    canonical_key = compute_canonical_key(title, artist)

    # Final post-metadata duplicate safety guard before inserting a DB row
    with db_session() as conn:
        dup = find_existing_duplicate(
            conn,
            source_url=source_url,
            title=title,
            artist=artist,
            duration_sec=meta.duration_sec,
            content_hash=content_hash,
        )
        if dup is not None:
            dest_path.unlink(missing_ok=True)
            if cover_rel_path:
                try:
                    (STORAGE_DIR / cover_rel_path).unlink(missing_ok=True)
                except Exception:
                    pass
            return dup.track_id, dup.title, None, True

    # Download & optimize fallback cover image if no embedded artwork was found
    if not cover_rel_path and fallback_cover_url:
        try:
            req = urllib.request.Request(
                fallback_cover_url,
                headers={"User-Agent": "Mozilla/5.0 StudioFlow/1.0"},
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                img_bytes = resp.read()
                ctype = (resp.headers.get("Content-Type") or "image/jpeg").lower()
            if img_bytes:
                cover_rel_path = save_optimized_cover(img_bytes, track_id, ctype)
        except Exception as exc:
            logger.warning("Could not download fallback cover art: %s", exc)

    rel_audio_path = dest_path.relative_to(STORAGE_DIR).as_posix()
    created_at = datetime.now(timezone.utc).isoformat()

    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO tracks (
                id, title, artist, album, duration_sec, file_path, cover_path,
                source_type, source_url, content_hash, canonical_key, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                track_id,
                title,
                artist,
                album,
                meta.duration_sec,
                rel_audio_path,
                cover_rel_path,
                source_type,
                source_url,
                content_hash,
                canonical_key,
                created_at,
            ),
        )

    lyrics_status = auto_fetch_lyrics_for_track(
        track_id=track_id,
        title=title,
        artist=artist,
        album=album,
        duration_sec=meta.duration_sec,
    )
    _schedule_background_genre_classification(track_id)

    return track_id, title, lyrics_status, False


def _format_import_message(
    source_label: str,
    imported: list[tuple[str, str, Optional[str]]],
    *,
    playlist_name: Optional[str] = None,
    total_playlist_tracks: int = 0,
    skipped_duplicates: int = 0,
    is_playlist_label: bool = False,
) -> str:
    if playlist_name:
        new_count = len(imported)
        if new_count == 0 and skipped_duplicates > 0:
            noun = "track" if skipped_duplicates == 1 else "tracks"
            return (
                f"All {skipped_duplicates} {noun} already in your library "
                f"(linked existing tracks to playlist '{playlist_name}')."
            )
        if skipped_duplicates > 0:
            new_noun = "track" if new_count == 1 else "tracks"
            dup_noun = "duplicate" if skipped_duplicates == 1 else "duplicates"
            return (
                f"Imported {new_count} new {new_noun}, skipped {skipped_duplicates} {dup_noun} "
                f"(linked existing tracks to playlist '{playlist_name}')."
            )
        count = total_playlist_tracks or new_count
        noun = "track" if count == 1 else "tracks"
        lyrics_hits = sum(1 for _, _, status in imported if status is not None)
        suffix = f" ({lyrics_hits} with lyrics)" if lyrics_hits > 0 else ""
        return f"Imported {count} {noun} into playlist '{playlist_name}'{suffix}."

    if len(imported) == 1:
        _, title, lyrics_status = imported[0]
        if lyrics_status == "synced":
            return f'Imported "{title}" from {source_label} (lyrics synced).'
        if lyrics_status == "plain":
            return f'Imported "{title}" from {source_label} (lyrics saved).'
        return f'Imported "{title}" from {source_label}.'

    lyrics_hits = sum(1 for _, _, status in imported if status is not None)
    base = (
        f"Imported {len(imported)} tracks from {source_label} playlist"
        if is_playlist_label
        else f"Imported {len(imported)} tracks from {source_label}"
    )
    if skipped_duplicates > 0:
        dup_noun = "duplicate" if skipped_duplicates == 1 else "duplicates"
        base = f"{base} (skipped {skipped_duplicates} {dup_noun})"
    if lyrics_hits > 0:
        return f"{base} ({lyrics_hits} with lyrics)."
    return f"{base}."


def _write_mp3_tags(
    mp3_path: Path,
    *,
    title: str,
    artist: str,
    album: str,
    cover_bytes: Optional[bytes] = None,
    cover_mime: str = "image/jpeg",
) -> None:
    """Write clean ID3 tags (and optional cover art) onto an MP3 file."""
    try:
        try:
            tags = ID3(str(mp3_path))
        except ID3NoHeaderError:
            tags = ID3()
        tags.delall("TIT2")
        tags.delall("TPE1")
        tags.delall("TALB")
        tags.add(TIT2(encoding=3, text=title))
        tags.add(TPE1(encoding=3, text=artist))
        tags.add(TALB(encoding=3, text=album))
        if cover_bytes:
            tags.delall("APIC")
            tags.add(
                APIC(
                    encoding=3,
                    mime=cover_mime,
                    type=3,
                    desc="Cover",
                    data=cover_bytes,
                )
            )
        tags.save(str(mp3_path))
    except Exception as exc:
        logger.warning("Failed to write ID3 tags to %s: %s", mp3_path, exc)


def _download_via_ytdlp(
    job_id: str,
    target: str,
    tmp_dir: Path,
    *,
    ffmpeg_path: str,
    is_playlist: bool = False,
    stage_label: str = "Downloading audio from YouTube...",
) -> Any:
    import yt_dlp

    ffmpeg_dir = str(Path(ffmpeg_path).resolve().parent)
    last_emit = {"time": 0.0, "pct": -1}

    def progress_hook(data: dict[str, Any]) -> None:
        status = data.get("status")
        if status == "downloading":
            total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
            downloaded = data.get("downloaded_bytes") or 0
            raw_pct = int((downloaded / total) * 100) if total > 0 else 0
            mapped = 10 + int(raw_pct * 0.65)  # Map 0..100 -> 10..75
            now = time.monotonic()
            if mapped != last_emit["pct"] and (now - last_emit["time"] >= 0.45 or mapped >= 75):
                last_emit["time"] = now
                last_emit["pct"] = mapped
                update_job(
                    job_id,
                    status="downloading",
                    progress=mapped,
                    message=f"{stage_label} ({raw_pct}%)",
                )
        elif status == "finished":
            update_job(
                job_id,
                status="processing",
                progress=78,
                message="Converting audio with FFmpeg and embedding metadata...",
            )

    def postprocessor_hook(data: dict[str, Any]) -> None:
        if data.get("status") == "started":
            update_job(
                job_id,
                status="processing",
                progress=85,
                message="Finalizing MP3 audio & artwork...",
            )

    ydl_opts: dict[str, Any] = {
        "format": "bestaudio/best",
        "outtmpl": str(tmp_dir / "%(id)s.%(ext)s"),
        "noplaylist": not is_playlist,
        "playlistend": MAX_PLAYLIST_ITEMS,
        "ffmpeg_location": ffmpeg_dir,
        "writethumbnail": True,
        "quiet": True,
        "no_warnings": True,
        "ignoreerrors": is_playlist,
        "progress_hooks": [progress_hook],
        "postprocessor_hooks": [postprocessor_hook],
        "postprocessors": [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "192",
            },
            {
                "key": "FFmpegMetadata",
                "add_metadata": True,
            },
            {
                "key": "EmbedThumbnail",
                "already_have_thumbnail": False,
            },
        ],
    }

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        return ydl.extract_info(target, download=True)


def _fetch_spotify_metadata_fallback(url: str) -> tuple[str, str, Optional[str]]:
    """Fetch Spotify track title, artist, and cover URL without API keys via embed/oEmbed."""
    title = ""
    artist = ""
    thumbnail_url: Optional[str] = None

    parsed = urllib.parse.urlparse(url)
    segments = [seg for seg in parsed.path.split("/") if seg]
    if segments and segments[0].startswith("intl-"):
        segments = segments[1:]
    if len(segments) >= 2 and segments[0] == "track":
        track_spotify_id = segments[1]
        embed_url = f"https://open.spotify.com/embed/track/{track_spotify_id}"
        try:
            embed_req = urllib.request.Request(
                embed_url,
                headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"},
            )
            with urllib.request.urlopen(embed_req, timeout=12) as resp:
                embed_html = resp.read().decode("utf-8", errors="ignore")
            match = re.search(
                r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>',
                embed_html,
                re.DOTALL,
            )
            if match:
                data = json.loads(match.group(1))
                entity = (
                    data.get("props", {})
                    .get("pageProps", {})
                    .get("state", {})
                    .get("data", {})
                    .get("entity", {})
                )
                if isinstance(entity, dict):
                    title = str(entity.get("name") or "").strip()
                    artists = entity.get("artists") or []
                    names = [str(a.get("name")).strip() for a in artists if isinstance(a, dict) and a.get("name")]
                    if names:
                        artist = ", ".join(names)
                    images = (entity.get("visualIdentity") or {}).get("image") or []
                    if images and isinstance(images[0], dict) and images[0].get("url"):
                        thumbnail_url = str(images[0]["url"])
        except Exception as exc:
            logger.warning("Spotify embed metadata lookup fallback: %s", exc)

    if not title or not thumbnail_url:
        try:
            oembed_url = f"https://open.spotify.com/oembed?url={urllib.parse.quote(url, safe='')}"
            req = urllib.request.Request(
                oembed_url,
                headers={"User-Agent": "Mozilla/5.0 StudioFlow/0.5"},
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                oembed = json.loads(resp.read().decode("utf-8"))
            if not title:
                title = str(oembed.get("title") or "").strip()
            if not thumbnail_url:
                thumbnail_url = oembed.get("thumbnail_url")
        except Exception as exc:
            logger.warning("Spotify oEmbed lookup failed: %s", exc)

    if not title:
        raise RuntimeError("Could not resolve Spotify track title from URL.")

    return title, (artist or "Unknown Artist"), thumbnail_url


def _fetch_spotify_playlist_metadata(url: str) -> tuple[str, str, list[dict[str, Optional[str]]]]:
    """
    Extract Spotify playlist title, description, and ordered track stubs from the
    public embed `__NEXT_DATA__` payload (with oEmbed title fallback).
    """
    playlist_title = ""
    playlist_desc = ""
    tracks: list[dict[str, Optional[str]]] = []

    parsed = urllib.parse.urlparse(url)
    segments = [seg for seg in parsed.path.split("/") if seg]
    if segments and segments[0].startswith("intl-"):
        segments = segments[1:]

    if len(segments) >= 2 and segments[0] in ("playlist", "album"):
        entity_type = segments[0]
        entity_id = segments[1]
        embed_url = f"https://open.spotify.com/embed/{entity_type}/{entity_id}"
        try:
            req = urllib.request.Request(
                embed_url,
                headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"},
            )
            with urllib.request.urlopen(req, timeout=14) as resp:
                embed_html = resp.read().decode("utf-8", errors="ignore")
            match = re.search(
                r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>',
                embed_html,
                re.DOTALL,
            )
            if match:
                data = json.loads(match.group(1))
                entity = (
                    data.get("props", {})
                    .get("pageProps", {})
                    .get("state", {})
                    .get("data", {})
                    .get("entity", {})
                )
                if isinstance(entity, dict):
                    playlist_title = str(entity.get("name") or entity.get("title") or "").strip()
                    playlist_desc = str(entity.get("description") or "").strip()
                    cover_images = (entity.get("visualIdentity") or {}).get("image") or []
                    default_cover = (
                        str(cover_images[0]["url"])
                        if cover_images and isinstance(cover_images[0], dict) and cover_images[0].get("url")
                        else None
                    )
                    track_list = entity.get("trackList") or []
                    for item in track_list[:MAX_PLAYLIST_ITEMS]:
                        if not isinstance(item, dict):
                            continue
                        t_title = str(item.get("title") or item.get("name") or "").strip()
                        t_artist = str(item.get("subtitle") or "").strip()
                        t_uri = str(item.get("uri") or "")
                        t_dur_raw = item.get("duration")
                        t_dur_sec: Optional[float] = None
                        try:
                            if t_dur_raw is not None:
                                val = float(t_dur_raw)
                                t_dur_sec = val / 1000.0 if val > 1000.0 else val
                        except (TypeError, ValueError):
                            t_dur_sec = None
                        t_url = None
                        if t_uri.startswith("spotify:track:"):
                            t_url = f"https://open.spotify.com/track/{t_uri.split(':')[-1]}"
                        if t_title:
                            tracks.append(
                                {
                                    "title": t_title,
                                    "artist": t_artist or "Unknown Artist",
                                    "url": t_url,
                                    "cover_url": default_cover,
                                    "duration_sec": str(t_dur_sec) if t_dur_sec is not None else None,
                                }
                            )
        except Exception as exc:
            logger.warning("Spotify playlist embed metadata lookup fallback: %s", exc)

    if not playlist_title:
        try:
            oembed_url = f"https://open.spotify.com/oembed?url={urllib.parse.quote(url, safe='')}"
            req = urllib.request.Request(
                oembed_url,
                headers={"User-Agent": "Mozilla/5.0 StudioFlow/0.5"},
            )
            with urllib.request.urlopen(req, timeout=12) as resp:
                oembed = json.loads(resp.read().decode("utf-8"))
            playlist_title = str(oembed.get("title") or "").strip()
        except Exception as exc:
            logger.warning("Spotify playlist oEmbed lookup failed: %s", exc)

    return playlist_title or "Spotify Playlist", playlist_desc, tracks


def _probe_youtube_metadata(url: str, *, is_playlist: bool) -> Any:
    """Fast metadata-only yt-dlp probe (zero audio download) for pre-download deduplication."""
    import yt_dlp

    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": not is_playlist,
        "playlistend": MAX_PLAYLIST_ITEMS,
        "ignoreerrors": is_playlist,
    }
    if is_playlist:
        opts["extract_flat"] = "in_playlist"
    with yt_dlp.YoutubeDL(opts) as ydl:
        return ydl.extract_info(url, download=False)


def _run_youtube_download(job_id: str, url: str, kind: str) -> None:
    ffmpeg_path = _require_ffmpeg()
    tmp_dir = AUDIO_DIR / ".tmp" / job_id
    tmp_dir.mkdir(parents=True, exist_ok=True)
    is_playlist = kind == "playlist"

    try:
        # Layer 1 instant check for single YouTube videos before invoking yt-dlp at all
        if not is_playlist:
            quick_dup = _find_existing_track(source_url=url)
            if quick_dup is not None:
                update_job(
                    job_id,
                    status="completed",
                    progress=100,
                    message=f"Already in your library: {quick_dup.title}",
                    track_id=quick_dup.track_id,
                )
                return

        update_job(
            job_id,
            status="downloading",
            progress=5,
            message="Checking YouTube metadata and duplicates...",
        )

        # Fast metadata-only probe BEFORE downloading any audio
        probed: Any = None
        try:
            probed = _probe_youtube_metadata(url, is_playlist=is_playlist)
        except Exception as exc:
            logger.warning("YouTube metadata probe fallback for %s: %s", url, exc)

        if not is_playlist and isinstance(probed, dict):
            vid = str(probed.get("id") or "")
            p_title = probed.get("track") or probed.get("title")
            p_artist = probed.get("artist") or probed.get("creator") or probed.get("uploader")
            if p_title:
                update_job(job_id, target_title=str(p_title).strip())
            p_url = probed.get("webpage_url") or (f"https://www.youtube.com/watch?v={vid}" if vid else url)
            p_dur = float(probed["duration"]) if probed.get("duration") else None
            dup = _find_existing_track(
                source_url=p_url,
                title=p_title,
                artist=p_artist,
                duration_sec=p_dur,
            )
            if dup is not None:
                update_job(
                    job_id,
                    status="completed",
                    progress=100,
                    message=f"Already in your library: {dup.title}",
                    target_title=dup.title,
                    track_id=dup.track_id,
                )
                return

        if is_playlist and isinstance(probed, dict) and probed.get("entries"):
            playlist_title = str(probed.get("title") or "").strip() or "YouTube Playlist"
            update_job(job_id, target_title=playlist_title)
            playlist_desc = str(probed.get("description") or "").strip()[:500]
            raw_entries = [e for e in (probed.get("entries") or []) if isinstance(e, dict)]

            # Plan playlist in exact source order: deduplicate against library AND within the incoming batch
            plan: list[dict[str, Any]] = []
            seen_batch_source_ids: dict[str, int] = {}
            seen_batch_keys: dict[str, int] = {}

            for entry in raw_entries[:MAX_PLAYLIST_ITEMS]:
                vid = str(entry.get("id") or "").strip()
                e_url = entry.get("webpage_url") or entry.get("url") or (
                    f"https://www.youtube.com/watch?v={vid}" if vid else ""
                )
                if e_url and not e_url.startswith("http") and vid:
                    e_url = f"https://www.youtube.com/watch?v={vid}"
                e_title = entry.get("track") or entry.get("title") or ""
                e_artist = entry.get("artist") or entry.get("creator") or entry.get("uploader") or entry.get("channel") or ""
                e_dur = float(entry["duration"]) if entry.get("duration") else None

                src_id = extract_source_identity(e_url) or (f"youtube:{vid}" if vid else None)
                ckey = compute_canonical_key(e_title, e_artist) if e_title else ""

                # In-batch dedup (skip duplicate rows within the same source playlist)
                if src_id and src_id in seen_batch_source_ids:
                    plan.append({"kind": "batch_dup", "ref_idx": seen_batch_source_ids[src_id]})
                    continue
                if ckey and ckey in seen_batch_keys:
                    plan.append({"kind": "batch_dup", "ref_idx": seen_batch_keys[ckey]})
                    continue

                dup = _find_existing_track(
                    source_url=e_url,
                    title=e_title,
                    artist=e_artist,
                    duration_sec=e_dur,
                )
                slot_idx = len(plan)
                if src_id:
                    seen_batch_source_ids[src_id] = slot_idx
                if ckey:
                    seen_batch_keys[ckey] = slot_idx

                if dup is not None:
                    plan.append({"kind": "existing", "track_id": dup.track_id, "title": dup.title})
                elif e_url:
                    plan.append(
                        {
                            "kind": "download",
                            "vid": vid,
                            "url": e_url,
                            "title": e_title,
                            "artist": e_artist,
                            "album": playlist_title,
                            "thumbnail": entry.get("thumbnail"),
                        }
                    )

            to_download = [item for item in plan if item["kind"] == "download"]
            imported: list[tuple[str, str, Optional[str]]] = []
            resolved_ids_by_slot: dict[int, str] = {}
            skipped_duplicates = 0

            for slot_idx, item in enumerate(plan):
                if item["kind"] == "existing":
                    resolved_ids_by_slot[slot_idx] = str(item["track_id"])
                    skipped_duplicates += 1
                elif item["kind"] == "batch_dup":
                    skipped_duplicates += 1

            total_dl = len(to_download)
            dl_counter = 0
            for slot_idx, item in enumerate(plan):
                if item["kind"] != "download":
                    continue
                dl_counter += 1
                pct = 10 + int((dl_counter - 1) / max(1, total_dl) * 80)
                label_title = item.get("title") or item.get("vid") or f"Track {dl_counter}"
                update_job(
                    job_id,
                    status="downloading",
                    progress=pct,
                    message=f'Downloading YouTube playlist ({dl_counter}/{total_dl}): "{label_title}"...',
                )
                sub_dir = tmp_dir / f"yt_{dl_counter}"
                sub_dir.mkdir(parents=True, exist_ok=True)
                try:
                    item_info = _download_via_ytdlp(
                        job_id,
                        str(item["url"]),
                        sub_dir,
                        ffmpeg_path=ffmpeg_path,
                        is_playlist=False,
                        stage_label=f'Downloading "{label_title}" ({dl_counter}/{total_dl})',
                    )
                    sub_mp3s = sorted(sub_dir.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
                    if not sub_mp3s:
                        continue
                    meta_obj = item_info if isinstance(item_info, dict) else {}
                    f_title = meta_obj.get("track") or meta_obj.get("title") or item.get("title")
                    f_artist = meta_obj.get("artist") or meta_obj.get("creator") or meta_obj.get("uploader") or item.get("artist")
                    f_album = meta_obj.get("album") or playlist_title
                    f_url = meta_obj.get("webpage_url") or str(item["url"])
                    f_thumb = meta_obj.get("thumbnail") or item.get("thumbnail")

                    tid, final_title, lyrics_status, was_dup = _ingest_audio_file(
                        sub_mp3s[0],
                        source_type="youtube",
                        source_url=f_url,
                        fallback_title=f_title,
                        fallback_artist=f_artist,
                        fallback_album=f_album,
                        fallback_cover_url=f_thumb,
                    )
                    resolved_ids_by_slot[slot_idx] = tid
                    if was_dup:
                        skipped_duplicates += 1
                    else:
                        imported.append((tid, final_title, lyrics_status))
                except Exception as exc:
                    logger.warning("Skipping YouTube playlist item '%s': %s", label_title, exc)

            # Build deduplicated ordered_track_ids in exact playlist order
            ordered_track_ids: list[str] = []
            seen_ordered: set[str] = set()
            for slot_idx in range(len(plan)):
                tid = resolved_ids_by_slot.get(slot_idx)
                if tid and tid not in seen_ordered:
                    seen_ordered.add(tid)
                    ordered_track_ids.append(tid)

            if not ordered_track_ids:
                raise RuntimeError("No audio tracks were imported from this YouTube playlist.")

            from app.routers.playlists import find_or_create_playlist_and_link_tracks

            _, created_playlist_name, _ = find_or_create_playlist_and_link_tracks(
                playlist_title,
                playlist_desc,
                ordered_track_ids,
            )

            done_msg = _format_import_message(
                "YouTube",
                imported,
                playlist_name=created_playlist_name,
                total_playlist_tracks=len(ordered_track_ids),
                skipped_duplicates=skipped_duplicates,
                is_playlist_label=True,
            )
            update_job(
                job_id,
                status="completed",
                progress=100,
                message=done_msg,
                track_id=ordered_track_ids[0],
            )
            return

        # Single YouTube video (or fallback if flat playlist probe failed)
        info = _download_via_ytdlp(
            job_id,
            url,
            tmp_dir,
            ffmpeg_path=ffmpeg_path,
            is_playlist=is_playlist,
            stage_label="Downloading YouTube audio",
        )

        update_job(
            job_id,
            status="processing",
            progress=90,
            message="Saving track(s) to local library...",
        )

        ordered_entries: list[dict[str, Any]] = []
        entry_meta: dict[str, dict[str, Any]] = {}
        playlist_title = None
        playlist_desc = ""

        if isinstance(info, dict):
            if is_playlist:
                playlist_title = str(info.get("title") or "").strip() or "YouTube Playlist"
                playlist_desc = str(info.get("description") or "").strip()[:500]
            if "entries" in info and info["entries"]:
                for entry in info["entries"]:
                    if isinstance(entry, dict) and entry.get("id"):
                        ordered_entries.append(entry)
                        entry_meta[str(entry["id"])] = entry
            elif info.get("id"):
                ordered_entries.append(info)
                entry_meta[str(info["id"])] = info

        mp3_by_id = {p.stem: p for p in tmp_dir.glob("*.mp3")}
        if not mp3_by_id and not ordered_entries:
            raise RuntimeError("No audio file was produced by yt-dlp.")

        imported = []
        ordered_track_ids = []
        seen_ordered = set()
        processed_stems: set[str] = set()
        skipped_duplicates = 0
        single_dup_title: Optional[str] = None

        for entry in ordered_entries:
            vid = str(entry.get("id") or "")
            entry_title = entry.get("track") or entry.get("title")
            entry_artist = entry.get("artist") or entry.get("creator") or entry.get("uploader")
            entry_album = entry.get("album") or (playlist_title if is_playlist else "YouTube") or "YouTube"
            entry_url = entry.get("webpage_url") or (f"https://www.youtube.com/watch?v={vid}" if vid else url)
            entry_thumb = entry.get("thumbnail")
            entry_dur = float(entry["duration"]) if entry.get("duration") else None

            mp3_file = mp3_by_id.get(vid)
            dup = _find_existing_track(
                source_url=entry_url,
                title=entry_title,
                artist=entry_artist,
                duration_sec=entry_dur,
            )
            if dup is not None:
                skipped_duplicates += 1
                single_dup_title = dup.title
                if dup.track_id not in seen_ordered:
                    seen_ordered.add(dup.track_id)
                    ordered_track_ids.append(dup.track_id)
                if mp3_file is not None:
                    processed_stems.add(vid)
                    mp3_file.unlink(missing_ok=True)
                continue

            if mp3_file is None or not mp3_file.exists():
                continue

            processed_stems.add(vid)
            track_id, final_title, lyrics_status, was_dup = _ingest_audio_file(
                mp3_file,
                source_type="youtube",
                source_url=entry_url,
                fallback_title=entry_title,
                fallback_artist=entry_artist,
                fallback_album=entry_album,
                fallback_cover_url=entry_thumb,
            )
            if was_dup:
                skipped_duplicates += 1
                single_dup_title = final_title
            else:
                imported.append((track_id, final_title, lyrics_status))
            if track_id not in seen_ordered:
                seen_ordered.add(track_id)
                ordered_track_ids.append(track_id)

        remaining_files = sorted(
            [p for stem, p in mp3_by_id.items() if stem not in processed_stems and p.exists()],
            key=lambda p: p.stat().st_mtime,
        )
        for mp3_file in remaining_files:
            meta = entry_meta.get(mp3_file.stem, {})
            entry_title = meta.get("track") or meta.get("title")
            entry_artist = meta.get("artist") or meta.get("creator") or meta.get("uploader")
            entry_album = meta.get("album") or (playlist_title if is_playlist else "YouTube") or "YouTube"
            entry_url = meta.get("webpage_url") or url
            entry_thumb = meta.get("thumbnail")

            track_id, final_title, lyrics_status, was_dup = _ingest_audio_file(
                mp3_file,
                source_type="youtube",
                source_url=entry_url,
                fallback_title=entry_title,
                fallback_artist=entry_artist,
                fallback_album=entry_album,
                fallback_cover_url=entry_thumb,
            )
            if was_dup:
                skipped_duplicates += 1
                single_dup_title = final_title
            else:
                imported.append((track_id, final_title, lyrics_status))
            if track_id not in seen_ordered:
                seen_ordered.add(track_id)
                ordered_track_ids.append(track_id)

        if not ordered_track_ids:
            raise RuntimeError("No audio tracks were imported from this YouTube URL.")

        created_playlist_name: Optional[str] = None
        if is_playlist and ordered_track_ids:
            from app.routers.playlists import find_or_create_playlist_and_link_tracks

            _, created_playlist_name, _ = find_or_create_playlist_and_link_tracks(
                playlist_title or "YouTube Playlist",
                playlist_desc,
                ordered_track_ids,
            )

        first_id = ordered_track_ids[0]
        if not is_playlist and not imported and single_dup_title:
            done_msg = f"Already in your library: {single_dup_title}"
        else:
            done_msg = _format_import_message(
                "YouTube",
                imported,
                playlist_name=created_playlist_name,
                total_playlist_tracks=len(ordered_track_ids),
                skipped_duplicates=skipped_duplicates,
                is_playlist_label=is_playlist or len(imported) > 1,
            )

        update_job(
            job_id,
            status="completed",
            progress=100,
            message=done_msg,
            track_id=first_id,
        )
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _run_spotify_download(job_id: str, url: str, kind: str) -> None:
    ffmpeg_path = _require_ffmpeg()
    spotdl_path = find_binary("spotdl")
    tmp_dir = AUDIO_DIR / ".tmp" / job_id
    tmp_dir.mkdir(parents=True, exist_ok=True)
    is_playlist = kind == "playlist"

    try:
        # Layer 1 instant check for single Spotify tracks BEFORE running spotdl or yt-dlp
        if kind == "track":
            quick_dup = _find_existing_track(source_url=url)
            if quick_dup is not None:
                update_job(
                    job_id,
                    status="completed",
                    progress=100,
                    message=f"Already in your library: {quick_dup.title}",
                    track_id=quick_dup.track_id,
                )
                return

        playlist_title = ""
        playlist_desc = ""
        playlist_stubs: list[dict[str, Optional[str]]] = []

        if is_playlist:
            update_job(
                job_id,
                status="downloading",
                progress=6,
                message="Fetching Spotify playlist details and checking duplicates...",
            )
            playlist_title, playlist_desc, playlist_stubs = _fetch_spotify_playlist_metadata(url)

            # Pre-download & in-batch deduplication for Spotify playlists!
            if playlist_stubs:
                plan: list[dict[str, Any]] = []
                seen_batch_ids: set[str] = set()
                seen_batch_keys: set[str] = set()
                skipped_duplicates = 0

                for stub in playlist_stubs:
                    s_title = str(stub.get("title") or "").strip()
                    s_artist = str(stub.get("artist") or "Unknown Artist").strip()
                    s_url = stub.get("url") or url
                    s_cover = stub.get("cover_url")
                    s_dur = float(stub["duration_sec"]) if stub.get("duration_sec") else None
                    if not s_title:
                        continue

                    src_id = extract_source_identity(s_url)
                    ckey = compute_canonical_key(s_title, s_artist)
                    if (src_id and src_id in seen_batch_ids) or (ckey and ckey in seen_batch_keys):
                        skipped_duplicates += 1
                        continue
                    if src_id:
                        seen_batch_ids.add(src_id)
                    if ckey:
                        seen_batch_keys.add(ckey)

                    dup = _find_existing_track(
                        source_url=s_url,
                        title=s_title,
                        artist=s_artist,
                        duration_sec=s_dur,
                    )
                    if dup is not None:
                        skipped_duplicates += 1
                        plan.append({"kind": "existing", "track_id": dup.track_id})
                    else:
                        plan.append(
                            {
                                "kind": "download",
                                "title": s_title,
                                "artist": s_artist,
                                "url": s_url,
                                "cover_url": s_cover,
                            }
                        )

                missing_items = [p for p in plan if p["kind"] == "download"]

                # Fast path: 100% of tracks already exist -> zero audio downloads!
                if plan and not missing_items:
                    ordered_track_ids: list[str] = []
                    seen_ids: set[str] = set()
                    for p in plan:
                        tid = str(p["track_id"])
                        if tid not in seen_ids:
                            seen_ids.add(tid)
                            ordered_track_ids.append(tid)

                    from app.routers.playlists import find_or_create_playlist_and_link_tracks

                    _, created_playlist_name, _ = find_or_create_playlist_and_link_tracks(
                        playlist_title or "Spotify Playlist",
                        playlist_desc,
                        ordered_track_ids,
                    )
                    update_job(
                        job_id,
                        status="completed",
                        progress=100,
                        message=_format_import_message(
                            "Spotify",
                            [],
                            playlist_name=created_playlist_name,
                            total_playlist_tracks=len(ordered_track_ids),
                            skipped_duplicates=skipped_duplicates,
                            is_playlist_label=True,
                        ),
                        track_id=ordered_track_ids[0],
                    )
                    return

                # Selective download: download ONLY missing tracks instead of re-downloading the full playlist
                if plan and missing_items:
                    imported_sel: list[tuple[str, str, Optional[str]]] = []
                    ordered_track_ids = []
                    seen_ids = set()
                    total_missing = len(missing_items)
                    dl_idx = 0

                    for item in plan:
                        if item["kind"] == "existing":
                            tid = str(item["track_id"])
                            if tid not in seen_ids:
                                seen_ids.add(tid)
                                ordered_track_ids.append(tid)
                            continue

                        dl_idx += 1
                        s_title = str(item["title"])
                        s_artist = str(item["artist"])
                        s_url = str(item["url"])
                        s_cover = item.get("cover_url")
                        pct = 12 + int((dl_idx - 1) / max(1, total_missing) * 80)
                        update_job(
                            job_id,
                            status="downloading",
                            progress=pct,
                            message=f'Downloading Spotify playlist ({dl_idx}/{total_missing}): "{s_title}"...',
                        )
                        sub_dir = tmp_dir / f"sp_{dl_idx}"
                        sub_dir.mkdir(parents=True, exist_ok=True)
                        downloaded_mp3: Optional[Path] = None

                        if spotdl_path and s_url.startswith("https://open.spotify.com/track/"):
                            try:
                                proc = subprocess.run(
                                    [
                                        spotdl_path,
                                        "download",
                                        s_url,
                                        "--output",
                                        str(sub_dir / "{artists} - {title}.{output-ext}"),
                                        "--format",
                                        "mp3",
                                        "--ffmpeg",
                                        ffmpeg_path,
                                    ],
                                    capture_output=True,
                                    text=True,
                                    timeout=90,
                                    check=False,
                                )
                                found = sorted(sub_dir.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
                                if proc.returncode == 0 and found:
                                    downloaded_mp3 = found[0]
                            except Exception as exc:
                                logger.debug("spotdl per-track fallback for '%s': %s", s_title, exc)

                        if downloaded_mp3 is None:
                            query = (
                                f"ytsearch1:{s_artist} - {s_title} audio"
                                if s_artist != "Unknown Artist"
                                else f"ytsearch1:{s_title} audio"
                            )
                            try:
                                _download_via_ytdlp(
                                    job_id,
                                    query,
                                    sub_dir,
                                    ffmpeg_path=ffmpeg_path,
                                    is_playlist=False,
                                    stage_label=f'Matching "{s_title}" ({dl_idx}/{total_missing})',
                                )
                                found = sorted(sub_dir.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
                                if found:
                                    downloaded_mp3 = found[0]
                                    _write_mp3_tags(
                                        downloaded_mp3,
                                        title=s_title,
                                        artist=s_artist,
                                        album=playlist_title or "Spotify Playlist",
                                    )
                            except Exception as exc:
                                logger.warning("Skipping Spotify playlist item '%s': %s", s_title, exc)

                        if downloaded_mp3 is None:
                            continue

                        tid, final_title, lyrics_status, was_dup = _ingest_audio_file(
                            downloaded_mp3,
                            source_type="spotify",
                            source_url=s_url,
                            fallback_title=s_title,
                            fallback_artist=s_artist,
                            fallback_album=playlist_title or "Spotify Playlist",
                            fallback_cover_url=s_cover,
                        )
                        if was_dup:
                            skipped_duplicates += 1
                        else:
                            imported_sel.append((tid, final_title, lyrics_status))
                        if tid not in seen_ids:
                            seen_ids.add(tid)
                            ordered_track_ids.append(tid)

                    if not ordered_track_ids:
                        raise RuntimeError("Spotify playlist download failed: no tracks could be matched.")

                    from app.routers.playlists import find_or_create_playlist_and_link_tracks

                    _, created_playlist_name, _ = find_or_create_playlist_and_link_tracks(
                        playlist_title or "Spotify Playlist",
                        playlist_desc,
                        ordered_track_ids,
                    )
                    update_job(
                        job_id,
                        status="completed",
                        progress=100,
                        message=_format_import_message(
                            "Spotify",
                            imported_sel,
                            playlist_name=created_playlist_name,
                            total_playlist_tracks=len(ordered_track_ids),
                            skipped_duplicates=skipped_duplicates,
                            is_playlist_label=True,
                        ),
                        track_id=ordered_track_ids[0],
                    )
                    return

        # Pre-download metadata dedup check for single Spotify tracks
        pre_title: Optional[str] = None
        pre_artist: Optional[str] = None
        pre_thumb: Optional[str] = None
        if kind == "track":
            try:
                pre_title, pre_artist, pre_thumb = _fetch_spotify_metadata_fallback(url)
                dup = _find_existing_track(
                    source_url=url,
                    title=pre_title,
                    artist=pre_artist,
                )
                if dup is not None:
                    update_job(
                        job_id,
                        status="completed",
                        progress=100,
                        message=f"Already in your library: {dup.title}",
                        track_id=dup.track_id,
                    )
                    return
            except Exception as exc:
                logger.debug("Pre-download Spotify metadata probe skipped: %s", exc)

        spotdl_succeeded = False
        spotdl_error_detail = ""

        if spotdl_path:
            update_job(
                job_id,
                status="downloading",
                progress=12,
                message="Resolving Spotify metadata via spotdl...",
            )
            cmd = [
                spotdl_path,
                "download",
                url,
                "--output",
                str(tmp_dir / "{artists} - {title}.{output-ext}"),
                "--format",
                "mp3",
                "--ffmpeg",
                ffmpeg_path,
            ]
            try:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    timeout=240 if is_playlist else 180,
                    check=False,
                )
                mp3_files = sorted(tmp_dir.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
                if proc.returncode == 0 and mp3_files:
                    spotdl_succeeded = True
                else:
                    combined = (proc.stderr or proc.stdout or "").strip()
                    spotdl_error_detail = combined[-300:] if combined else f"exit code {proc.returncode}"
                    logger.warning("spotdl failed for %s: %s", url, spotdl_error_detail)
            except subprocess.TimeoutExpired:
                spotdl_error_detail = "spotdl timed out"
                logger.warning("spotdl timed out for %s", url)
            except Exception as exc:
                spotdl_error_detail = str(exc)
                logger.warning("spotdl execution error for %s: %s", url, exc)

        if spotdl_succeeded:
            update_job(
                job_id,
                status="processing",
                progress=88,
                message="Extracting Spotify tags and saving to library...",
            )
            mp3_files = sorted(tmp_dir.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
            imported = []
            ordered_track_ids = []
            seen_ids = set()
            skipped_duplicates = 0
            single_dup_title = None

            for mp3_file in mp3_files:
                tid, ttitle, lyrics_status, was_dup = _ingest_audio_file(
                    mp3_file,
                    source_type="spotify",
                    source_url=url,
                    fallback_title=pre_title,
                    fallback_artist=pre_artist,
                    fallback_cover_url=pre_thumb,
                )
                if was_dup:
                    skipped_duplicates += 1
                    single_dup_title = ttitle
                else:
                    imported.append((tid, ttitle, lyrics_status))
                if tid not in seen_ids:
                    seen_ids.add(tid)
                    ordered_track_ids.append(tid)

            created_playlist_name = None
            if is_playlist and ordered_track_ids:
                from app.routers.playlists import find_or_create_playlist_and_link_tracks

                _, created_playlist_name, _ = find_or_create_playlist_and_link_tracks(
                    playlist_title or "Spotify Playlist",
                    playlist_desc,
                    ordered_track_ids,
                )

            first_id = ordered_track_ids[0] if ordered_track_ids else (imported[0][0] if imported else None)
            if not is_playlist and not imported and single_dup_title:
                done_msg = f"Already in your library: {single_dup_title}"
            else:
                done_msg = _format_import_message(
                    "Spotify",
                    imported,
                    playlist_name=created_playlist_name,
                    total_playlist_tracks=len(ordered_track_ids),
                    skipped_duplicates=skipped_duplicates,
                    is_playlist_label=is_playlist,
                )
            update_job(
                job_id,
                status="completed",
                progress=100,
                message=done_msg,
                track_id=first_id,
            )
            return

        # Resilient Fallback for single Spotify tracks: embed/oEmbed + yt-dlp audio match
        if kind != "track":
            raise RuntimeError(
                f"Spotify {kind} download via spotdl failed ({spotdl_error_detail or 'Spotify API unavailable'}). "
                "Try importing individual Spotify track URLs or a YouTube playlist URL."
            )

        update_job(
            job_id,
            status="downloading",
            progress=20,
            message="Resolving Spotify track metadata via fallback search...",
        )
        title = pre_title
        artist = pre_artist
        thumb_url = pre_thumb
        if not title:
            title, artist, thumb_url = _fetch_spotify_metadata_fallback(url)
        if title:
            update_job(job_id, target_title=str(title).strip())
        artist = artist or "Unknown Artist"

        search_query = f"ytsearch1:{artist} - {title} audio" if artist != "Unknown Artist" else f"ytsearch1:{title} audio"

        _download_via_ytdlp(
            job_id,
            search_query,
            tmp_dir,
            ffmpeg_path=ffmpeg_path,
            is_playlist=False,
            stage_label=f'Matching "{title}"',
        )

        mp3_files = sorted(tmp_dir.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
        if not mp3_files:
            raise RuntimeError(f'Could not find a matching audio stream for "{title}".')

        update_job(
            job_id,
            status="processing",
            progress=90,
            message="Tagging Spotify metadata and saving to library...",
        )

        cover_bytes: Optional[bytes] = None
        cover_mime = "image/jpeg"
        if thumb_url:
            try:
                req = urllib.request.Request(
                    thumb_url,
                    headers={"User-Agent": "Mozilla/5.0 StudioFlow/1.0"},
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    cover_bytes = resp.read()
                    ctype = (resp.headers.get("Content-Type") or "image/jpeg").lower()
                    if "png" in ctype:
                        cover_mime = "image/png"
            except Exception as exc:
                logger.warning("Could not fetch Spotify cover art: %s", exc)

        _write_mp3_tags(
            mp3_files[0],
            title=title,
            artist=artist,
            album="Spotify Import",
            cover_bytes=cover_bytes,
            cover_mime=cover_mime,
        )

        track_id, final_title, lyrics_status, was_dup = _ingest_audio_file(
            mp3_files[0],
            source_type="spotify",
            source_url=url,
            fallback_title=title,
            fallback_artist=artist,
            fallback_album="Spotify Import",
            fallback_cover_url=thumb_url,
        )

        done_msg = (
            f"Already in your library: {final_title}"
            if was_dup
            else _format_import_message("Spotify", [(track_id, final_title, lyrics_status)])
        )
        update_job(
            job_id,
            status="completed",
            progress=100,
            message=done_msg,
            track_id=track_id,
        )
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def run_download_job(job_id: str, url: str, source: str, kind: str) -> None:
    """Entry point executed inside the background job thread pool."""
    if source == "youtube":
        _run_youtube_download(job_id, url, kind)
    elif source == "spotify":
        _run_spotify_download(job_id, url, kind)
    else:
        raise ValueError(f"Unsupported download source: {source}")
