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
from app.services.job_queue import update_job
from app.services.lyrics import auto_fetch_lyrics_for_track
from app.services.metadata import extract_audio_metadata, save_optimized_cover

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


def _find_existing_track_id(
    *,
    source_url: Optional[str] = None,
    title: Optional[str] = None,
    artist: Optional[str] = None,
) -> Optional[str]:
    """Find an already-imported library track by exact source_url or normalized (title, artist)."""
    clean_url = (source_url or "").strip()
    norm_title = _normalize_match_text(title)
    norm_artist = _normalize_match_text(artist)

    with db_session() as conn:
        if clean_url:
            row = conn.execute(
                "SELECT id FROM tracks WHERE source_url = ? LIMIT 1",
                (clean_url,),
            ).fetchone()
            if row is not None:
                return str(row["id"])

        if norm_title:
            rows = conn.execute("SELECT id, title, artist FROM tracks").fetchall()
            for r in rows:
                r_title = _normalize_match_text(r["title"])
                r_artist = _normalize_match_text(r["artist"])
                if r_title == norm_title and (
                    not norm_artist
                    or norm_artist == "unknown artist"
                    or r_artist == norm_artist
                    or norm_artist in r_artist
                    or r_artist in norm_artist
                ):
                    return str(r["id"])
    return None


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
) -> tuple[str, str, Optional[str]]:
    """Move an audio file into /storage/audio, extract metadata, insert into SQLite, and auto-fetch lyrics/genre."""
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    ext = src_file.suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        ext = ".mp3"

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

    # Download & optimize fallback cover image if no embedded artwork was found
    if not cover_rel_path and fallback_cover_url:
        try:
            req = urllib.request.Request(
                fallback_cover_url,
                headers={"User-Agent": "Mozilla/5.0 StudioFlow/0.5"},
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
                source_type, source_url, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

    return track_id, title, lyrics_status


def _format_import_message(
    source_label: str,
    imported: list[tuple[str, str, Optional[str]]],
    *,
    playlist_name: Optional[str] = None,
    total_playlist_tracks: int = 0,
    is_playlist_label: bool = False,
) -> str:
    if playlist_name:
        count = total_playlist_tracks or len(imported)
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


def _run_youtube_download(job_id: str, url: str, kind: str) -> None:
    ffmpeg_path = _require_ffmpeg()
    tmp_dir = AUDIO_DIR / ".tmp" / job_id
    tmp_dir.mkdir(parents=True, exist_ok=True)

    try:
        update_job(
            job_id,
            status="downloading",
            progress=5,
            message="Fetching YouTube metadata...",
        )
        is_playlist = kind == "playlist"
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

        # Preserve exact playlist entry order from yt-dlp metadata
        ordered_entries: list[dict[str, Any]] = []
        entry_meta: dict[str, dict[str, Any]] = {}
        playlist_title: Optional[str] = None
        playlist_desc: str = ""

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

        imported: list[tuple[str, str, Optional[str]]] = []
        ordered_track_ids: list[str] = []
        processed_stems: set[str] = set()

        # Walk entries in exact source order so playlists preserve exact order & avoid duplicating existing tracks
        for entry in ordered_entries:
            vid = str(entry.get("id") or "")
            entry_title = entry.get("track") or entry.get("title")
            entry_artist = entry.get("artist") or entry.get("creator") or entry.get("uploader")
            entry_album = entry.get("album") or (playlist_title if is_playlist else "YouTube") or "YouTube"
            entry_url = entry.get("webpage_url") or (f"https://www.youtube.com/watch?v={vid}" if vid else url)
            entry_thumb = entry.get("thumbnail")

            mp3_file = mp3_by_id.get(vid)
            existing_id = _find_existing_track_id(
                source_url=entry_url,
                title=entry_title,
                artist=entry_artist,
            )
            if is_playlist and existing_id:
                ordered_track_ids.append(existing_id)
                if mp3_file is not None:
                    processed_stems.add(vid)
                    mp3_file.unlink(missing_ok=True)
                continue

            if mp3_file is None or not mp3_file.exists():
                continue

            processed_stems.add(vid)
            track_id, final_title, lyrics_status = _ingest_audio_file(
                mp3_file,
                source_type="youtube",
                source_url=entry_url,
                fallback_title=entry_title,
                fallback_artist=entry_artist,
                fallback_album=entry_album,
                fallback_cover_url=entry_thumb,
            )
            imported.append((track_id, final_title, lyrics_status))
            ordered_track_ids.append(track_id)

        # Ingest any remaining mp3 files whose stem wasn't in ordered_entries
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

            track_id, final_title, lyrics_status = _ingest_audio_file(
                mp3_file,
                source_type="youtube",
                source_url=entry_url,
                fallback_title=entry_title,
                fallback_artist=entry_artist,
                fallback_album=entry_album,
                fallback_cover_url=entry_thumb,
            )
            imported.append((track_id, final_title, lyrics_status))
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
        done_msg = _format_import_message(
            "YouTube",
            imported,
            playlist_name=created_playlist_name,
            total_playlist_tracks=len(ordered_track_ids),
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
        playlist_title = ""
        playlist_desc = ""
        playlist_stubs: list[dict[str, Optional[str]]] = []

        if is_playlist:
            update_job(
                job_id,
                status="downloading",
                progress=6,
                message="Fetching Spotify playlist details...",
            )
            playlist_title, playlist_desc, playlist_stubs = _fetch_spotify_playlist_metadata(url)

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
            imported: list[tuple[str, str, Optional[str]]] = []
            ingested_meta: list[tuple[str, str, str]] = []  # (track_id, norm_title, norm_artist)

            for mp3_file in mp3_files:
                # Check if an identical track already exists in the library (avoid duplicates on playlist import)
                stem_parts = mp3_file.stem.split(" - ", 1)
                guess_artist = stem_parts[0].strip() if len(stem_parts) == 2 else ""
                guess_title = stem_parts[1].strip() if len(stem_parts) == 2 else mp3_file.stem
                existing_id = (
                    _find_existing_track_id(title=guess_title, artist=guess_artist)
                    if is_playlist
                    else None
                )
                if existing_id:
                    mp3_file.unlink(missing_ok=True)
                    ingested_meta.append(
                        (existing_id, _normalize_match_text(guess_title), _normalize_match_text(guess_artist))
                    )
                    continue

                tid, ttitle, lyrics_status = _ingest_audio_file(
                    mp3_file,
                    source_type="spotify",
                    source_url=url,
                )
                imported.append((tid, ttitle, lyrics_status))
                ingested_meta.append((tid, _normalize_match_text(ttitle), _normalize_match_text(guess_artist)))

            # Reconstruct exact Spotify playlist order when stub order is available
            ordered_track_ids: list[str] = []
            if is_playlist and playlist_stubs:
                used_ids: set[str] = set()
                for stub in playlist_stubs:
                    s_title = _normalize_match_text(stub.get("title"))
                    s_artist = _normalize_match_text(stub.get("artist"))
                    matched_tid: Optional[str] = None
                    for tid, n_title, n_artist in ingested_meta:
                        if tid in used_ids:
                            continue
                        if s_title and (s_title == n_title or s_title in n_title or n_title in s_title):
                            matched_tid = tid
                            break
                    if not matched_tid:
                        matched_tid = _find_existing_track_id(
                            source_url=stub.get("url"),
                            title=stub.get("title"),
                            artist=stub.get("artist"),
                        )
                    if matched_tid and matched_tid not in used_ids:
                        ordered_track_ids.append(matched_tid)
                        used_ids.add(matched_tid)
                for tid, _, _ in ingested_meta:
                    if tid not in used_ids:
                        ordered_track_ids.append(tid)
                        used_ids.add(tid)
            else:
                ordered_track_ids = [tid for tid, _, _ in ingested_meta]

            created_playlist_name: Optional[str] = None
            if is_playlist and ordered_track_ids:
                from app.routers.playlists import find_or_create_playlist_and_link_tracks

                _, created_playlist_name, _ = find_or_create_playlist_and_link_tracks(
                    playlist_title or "Spotify Playlist",
                    playlist_desc,
                    ordered_track_ids,
                )

            first_id = ordered_track_ids[0] if ordered_track_ids else (imported[0][0] if imported else None)
            done_msg = _format_import_message(
                "Spotify",
                imported,
                playlist_name=created_playlist_name,
                total_playlist_tracks=len(ordered_track_ids),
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

        # Resilient fallback for Spotify playlists when embed trackList was resolved
        if is_playlist and playlist_stubs:
            imported = []
            ordered_track_ids = []
            total = len(playlist_stubs)
            for idx, stub in enumerate(playlist_stubs, start=1):
                s_title = str(stub.get("title") or "").strip()
                s_artist = str(stub.get("artist") or "Unknown Artist").strip()
                s_url = stub.get("url") or url
                s_cover = stub.get("cover_url")
                if not s_title:
                    continue

                existing_id = _find_existing_track_id(source_url=s_url, title=s_title, artist=s_artist)
                if existing_id:
                    ordered_track_ids.append(existing_id)
                    continue

                pct = 15 + int((idx - 1) / max(1, total) * 75)
                update_job(
                    job_id,
                    status="downloading",
                    progress=pct,
                    message=f'Matching Spotify playlist ({idx}/{total}): "{s_title}"...',
                )
                sub_dir = tmp_dir / f"item_{idx}"
                sub_dir.mkdir(parents=True, exist_ok=True)
                query = f"ytsearch1:{s_artist} - {s_title} audio" if s_artist != "Unknown Artist" else f"ytsearch1:{s_title} audio"
                try:
                    _download_via_ytdlp(
                        job_id,
                        query,
                        sub_dir,
                        ffmpeg_path=ffmpeg_path,
                        is_playlist=False,
                        stage_label=f'Matching "{s_title}" ({idx}/{total})',
                    )
                    sub_mp3s = sorted(sub_dir.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
                    if not sub_mp3s:
                        continue
                    _write_mp3_tags(
                        sub_mp3s[0],
                        title=s_title,
                        artist=s_artist,
                        album=playlist_title or "Spotify Playlist",
                    )
                    tid, final_title, lyrics_status = _ingest_audio_file(
                        sub_mp3s[0],
                        source_type="spotify",
                        source_url=s_url,
                        fallback_title=s_title,
                        fallback_artist=s_artist,
                        fallback_album=playlist_title or "Spotify Playlist",
                        fallback_cover_url=s_cover,
                    )
                    imported.append((tid, final_title, lyrics_status))
                    ordered_track_ids.append(tid)
                except Exception as exc:
                    logger.warning("Skipping Spotify playlist item '%s': %s", s_title, exc)

            if not ordered_track_ids:
                raise RuntimeError(
                    f"Spotify playlist download failed ({spotdl_error_detail or 'no tracks could be matched'})."
                )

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
                    imported,
                    playlist_name=created_playlist_name,
                    total_playlist_tracks=len(ordered_track_ids),
                    is_playlist_label=True,
                ),
                track_id=ordered_track_ids[0],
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
        title, artist, thumb_url = _fetch_spotify_metadata_fallback(url)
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
                    headers={"User-Agent": "Mozilla/5.0 StudioFlow/0.5"},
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

        track_id, final_title, lyrics_status = _ingest_audio_file(
            mp3_files[0],
            source_type="spotify",
            source_url=url,
            fallback_title=title,
            fallback_artist=artist,
            fallback_album="Spotify Import",
            fallback_cover_url=thumb_url,
        )

        update_job(
            job_id,
            status="completed",
            progress=100,
            message=_format_import_message("Spotify", [(track_id, final_title, lyrics_status)]),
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
