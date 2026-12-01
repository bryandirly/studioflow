from datetime import datetime, timezone
import html
import json
import logging
from pathlib import Path
import re
import shutil
import subprocess
import time
from typing import Any, Optional
import urllib.parse
import urllib.request
import uuid

from mutagen.id3 import APIC, ID3, TALB, TIT2, TPE1, ID3NoHeaderError

from app.config import ALLOWED_AUDIO_EXTENSIONS, AUDIO_DIR, COVERS_DIR, STORAGE_DIR
from app.database import db_session
from app.routers.health import find_binary
from app.services.job_queue import update_job
from app.services.lyrics import auto_fetch_lyrics_for_track
from app.services.metadata import extract_audio_metadata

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
    """Move an audio file into /storage/audio, extract metadata, insert into SQLite, and auto-fetch lyrics."""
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

    # Download fallback cover image if no embedded artwork was found
    if not cover_rel_path and fallback_cover_url:
        try:
            req = urllib.request.Request(
                fallback_cover_url,
                headers={"User-Agent": "Mozilla/5.0 StudioFlow/0.2"},
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                img_bytes = resp.read()
                ctype = (resp.headers.get("Content-Type") or "image/jpeg").lower()
            if img_bytes:
                img_ext = ".png" if "png" in ctype else ".webp" if "webp" in ctype else ".jpg"
                COVERS_DIR.mkdir(parents=True, exist_ok=True)
                cover_dest = COVERS_DIR / f"{track_id}{img_ext}"
                cover_dest.write_bytes(img_bytes)
                cover_rel_path = cover_dest.relative_to(STORAGE_DIR).as_posix()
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

    return track_id, title, lyrics_status


def _format_import_message(
    source_label: str,
    imported: list[tuple[str, str, Optional[str]]],
    is_playlist_label: bool = False,
) -> str:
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

    # 1. Try Spotify embed page (__NEXT_DATA__) for exact title, artist(s), and cover art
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

    # 2. Fill missing fields via Spotify oEmbed
    if not title or not thumbnail_url:
        try:
            oembed_url = f"https://open.spotify.com/oembed?url={urllib.parse.quote(url, safe='')}"
            req = urllib.request.Request(
                oembed_url,
                headers={"User-Agent": "Mozilla/5.0 StudioFlow/0.2"},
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

        # Build entry lookup by video ID for reliable fallback metadata
        entry_meta: dict[str, dict[str, Any]] = {}
        if isinstance(info, dict):
            if "entries" in info and info["entries"]:
                for entry in info["entries"]:
                    if isinstance(entry, dict) and entry.get("id"):
                        entry_meta[str(entry["id"])] = entry
            elif info.get("id"):
                entry_meta[str(info["id"])] = info

        mp3_files = sorted(tmp_dir.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
        if not mp3_files:
            raise RuntimeError("No audio file was produced by yt-dlp.")

        imported: list[tuple[str, str, Optional[str]]] = []
        for mp3_file in mp3_files:
            meta = entry_meta.get(mp3_file.stem, {})
            entry_title = meta.get("track") or meta.get("title")
            entry_artist = meta.get("artist") or meta.get("creator") or meta.get("uploader")
            entry_album = meta.get("album") or "YouTube"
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

        first_id = imported[0][0]
        done_msg = _format_import_message("YouTube", imported, is_playlist_label=len(imported) > 1)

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

    try:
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
                    timeout=180,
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
                spotdl_error_detail = "spotdl timed out after 180s"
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
            for mp3_file in mp3_files:
                tid, ttitle, lyrics_status = _ingest_audio_file(
                    mp3_file,
                    source_type="spotify",
                    source_url=url,
                )
                imported.append((tid, ttitle, lyrics_status))

            first_id = imported[0][0]
            done_msg = _format_import_message("Spotify", imported)
            update_job(
                job_id,
                status="completed",
                progress=100,
                message=done_msg,
                track_id=first_id,
            )
            return

        # Resilient Fallback for single Spotify tracks: oEmbed + yt-dlp audio match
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
                    headers={"User-Agent": "Mozilla/5.0 StudioFlow/0.2"},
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
