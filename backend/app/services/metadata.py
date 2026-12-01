import base64
from dataclasses import dataclass
from io import BytesIO
import logging
from pathlib import Path
from typing import Optional
import wave

from mutagen import File as MutagenFile
from mutagen.flac import FLAC, Picture
from mutagen.mp4 import MP4, MP4Cover

from app.config import COVER_MIME_TO_EXT, COVERS_DIR, STORAGE_DIR

logger = logging.getLogger("studioflow.metadata")

COVER_MAX_DIMENSION = 600
COVER_JPEG_QUALITY = 85


def optimize_cover_bytes(
    raw_bytes: bytes,
    cover_mime: Optional[str] = None,
    max_dimension: int = COVER_MAX_DIMENSION,
    quality: int = COVER_JPEG_QUALITY,
) -> tuple[bytes, str]:
    """
    Resize oversized cover artwork to at most `max_dimension x max_dimension` and
    compress as progressive JPEG (`quality=85`) using Pillow. Falls back cleanly
    to the original payload if Pillow cannot decode the bytes.
    """
    try:
        from PIL import Image, ImageOps

        with Image.open(BytesIO(raw_bytes)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                rgba = img.convert("RGBA")
                background = Image.new("RGB", rgba.size, (18, 18, 18))
                background.paste(rgba, mask=rgba.split()[3])
                rgb = background
            else:
                rgb = img.convert("RGB")

            if rgb.width > max_dimension or rgb.height > max_dimension:
                rgb.thumbnail((max_dimension, max_dimension), Image.Resampling.LANCZOS)

            out = BytesIO()
            rgb.save(out, format="JPEG", quality=quality, optimize=True, progressive=True)
            optimized = out.getvalue()
            if optimized:
                return optimized, ".jpg"
    except Exception as exc:
        logger.debug("Cover optimization fallback (keeping original image): %s", exc)

    ext = COVER_MIME_TO_EXT.get((cover_mime or "").lower(), ".jpg")
    return raw_bytes, ext


def save_optimized_cover(
    raw_bytes: bytes,
    track_id: str,
    cover_mime: Optional[str] = None,
) -> str:
    """Optimize and write cover art for `track_id`, returning its storage-relative path."""
    optimized_bytes, ext = optimize_cover_bytes(raw_bytes, cover_mime)
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    cover_dest = COVERS_DIR / f"{track_id}{ext}"
    cover_dest.write_bytes(optimized_bytes)
    return cover_dest.relative_to(STORAGE_DIR).as_posix()


@dataclass
class ExtractedMetadata:
    title: str
    artist: str
    album: str
    duration_sec: float
    cover_rel_path: Optional[str] = None
    embedded_genre: Optional[str] = None


def _clean_tag_value(value: object) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, (list, tuple)):
        if not value:
            return None
        value = value[0]
    text = str(value).strip()
    return text if text else None


def _extract_tag_text(easy_audio: object, raw_audio: object, easy_key: str, mp4_key: str, id3_key: str) -> Optional[str]:
    # Try easy tags first (works cleanly across ID3, FLAC, Vorbis, MP4)
    if easy_audio is not None and hasattr(easy_audio, "get"):
        val = _clean_tag_value(easy_audio.get(easy_key))
        if val:
            return val
    # Fallback to raw tags
    if raw_audio is not None and hasattr(raw_audio, "tags") and raw_audio.tags is not None:
        tags = raw_audio.tags
        for key in (easy_key, easy_key.upper(), mp4_key, id3_key):
            if key in tags:
                frame = tags[key]
                if hasattr(frame, "text"):
                    val = _clean_tag_value(frame.text)
                else:
                    val = _clean_tag_value(frame)
                if val:
                    return val
    return None


def _extract_cover_bytes(raw_audio: object) -> tuple[Optional[bytes], Optional[str]]:
    if raw_audio is None:
        return None, None

    # 1. FLAC native pictures
    if isinstance(raw_audio, FLAC) and raw_audio.pictures:
        pic = raw_audio.pictures[0]
        return bytes(pic.data), (pic.mime or "image/jpeg").lower()

    # 2. MP4 / M4A cover atoms
    if isinstance(raw_audio, MP4) and raw_audio.tags and "covr" in raw_audio.tags:
        covers = raw_audio.tags["covr"]
        if covers:
            cover = covers[0]
            mime = "image/png" if getattr(cover, "imageformat", None) == MP4Cover.FORMAT_PNG else "image/jpeg"
            return bytes(cover), mime

    tags = getattr(raw_audio, "tags", None)
    if tags is None:
        return None, None

    # 3. ID3 APIC frames (MP3, WAV with ID3)
    if hasattr(tags, "values"):
        for frame in tags.values():
            frame_id = getattr(frame, "FrameID", "")
            if frame_id == "APIC" and hasattr(frame, "data"):
                mime = (getattr(frame, "mime", None) or "image/jpeg").lower()
                return bytes(frame.data), mime

    # 4. Vorbis / OGG metadata_block_picture
    if "metadata_block_picture" in tags:
        entries = tags["metadata_block_picture"]
        if entries:
            try:
                raw_data = base64.b64decode(entries[0])
                pic = Picture(raw_data)
                return bytes(pic.data), (pic.mime or "image/jpeg").lower()
            except Exception as exc:
                logger.warning("Failed to decode Vorbis cover art: %s", exc)

    return None, None


def _fallback_wav_duration(file_path: Path) -> float:
    try:
        with wave.open(str(file_path), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            if rate > 0:
                return round(frames / float(rate), 3)
    except Exception:
        pass
    return 0.0


def extract_audio_metadata(file_path: Path, original_filename: str, track_id: str) -> ExtractedMetadata:
    """Read title, artist, album, duration, and embedded cover art via mutagen."""
    fallback_title = Path(original_filename).stem.strip() or "Untitled Track"
    title = fallback_title
    artist = "Unknown Artist"
    album = "Unknown Album"
    duration_sec = 0.0
    cover_rel_path: Optional[str] = None
    embedded_genre: Optional[str] = None

    try:
        raw_audio = MutagenFile(str(file_path))
        easy_audio = MutagenFile(str(file_path), easy=True)

        extracted_title = _extract_tag_text(easy_audio, raw_audio, "title", "\xa9nam", "TIT2")
        extracted_artist = _extract_tag_text(easy_audio, raw_audio, "artist", "\xa9ART", "TPE1")
        extracted_album = _extract_tag_text(easy_audio, raw_audio, "album", "\xa9alb", "TALB")
        extracted_genre = _extract_tag_text(easy_audio, raw_audio, "genre", "\xa9gen", "TCON")

        if extracted_title:
            title = extracted_title
        if extracted_artist:
            artist = extracted_artist
        if extracted_album:
            album = extracted_album
        if extracted_genre:
            embedded_genre = extracted_genre

        if raw_audio is not None and getattr(raw_audio, "info", None) is not None:
            length = getattr(raw_audio.info, "length", None)
            if isinstance(length, (int, float)) and length > 0:
                duration_sec = round(float(length), 3)

        cover_bytes, cover_mime = _extract_cover_bytes(raw_audio)
        if cover_bytes:
            cover_rel_path = save_optimized_cover(cover_bytes, track_id, cover_mime)
    except Exception as exc:
        logger.warning("Metadata extraction fallback triggered for %s: %s", original_filename, exc)

    if duration_sec <= 0.0 and file_path.suffix.lower() == ".wav":
        duration_sec = _fallback_wav_duration(file_path)

    return ExtractedMetadata(
        title=title,
        artist=artist,
        album=album,
        duration_sec=duration_sec,
        cover_rel_path=cover_rel_path,
        embedded_genre=embedded_genre,
    )
