"""
StudioFlow Phase 5 — 15-Category Offline AI Auto-Genre & Mood Classification Service.

Architecture:
- Curated 15-category English taxonomy covering musical genres & listening moods.
- Primary audio engine: Lazy-loaded zero-shot CLAP (`laion/clap-htsat-unfused` via
  `transformers`), cached locally inside `/storage/models/clap/` for 100% offline reuse,
  auto-detecting NVIDIA CUDA with safe CPU fallback.
- Resilient offline acoustic fallback: `librosa` spectral/tempo/harmonic profiling +
  embedded ID3/Vorbis tag mapping when CLAP weights cannot be loaded offline.
- Local context boost: Combines audio probabilities with local SQLite metadata
  (`title`, `artist`, `album`, `bpm`, `estimated_key`, saved `plain_lyrics`/`synced_lyrics`,
  and `detected_language`) for accurate `K-Drama OST`, `Worship / Praise`,
  `Soundtrack / Cinematic`, `Heartbreak / Sad`, `Romantic / Chill`, and `R&B / Soul`
  classification with zero external network calls during inference.
- Manual edit guarantee: Never overwrites tracks where `genre_source == 'manual'`
  unless the user explicitly requests `force=True`.
"""

from __future__ import annotations

import logging
from pathlib import Path
import re
import subprocess
import threading
from typing import Any, Optional

from app.config import MODELS_CLAP_DIR, configure_model_cache_env, ensure_storage_dirs, resolve_storage_path
from app.database import db_session
from app.routers.health import find_binary
from app.services.job_queue import update_job

logger = logging.getLogger("studioflow.genre")

CLAP_MODEL_ID = "laion/clap-htsat-unfused"

CURATED_GENRES: tuple[str, ...] = (
    "Pop",
    "Heartbreak / Sad",
    "Romantic / Chill",
    "K-Drama OST",
    "Worship / Praise",
    "Soundtrack / Cinematic",
    "R&B / Soul",
    "Jazz / Neo-Soul",
    "Acoustic / Folk",
    "Indie / Alternative",
    "Rock",
    "Classical / Instrumental",
    "Hip-Hop / Rap",
    "Electronic / Lo-Fi",
    "Upbeat / Energetic",
)

# Descriptive zero-shot prompts per category (2 prompts averaged for stable CLAP scores)
_GENRE_CLAP_PROMPTS: dict[str, tuple[str, str]] = {
    "Pop": (
        "catchy mainstream pop song with polished vocals and modern pop production",
        "contemporary radio pop music with melodic chorus and clean drums",
    ),
    "Heartbreak / Sad": (
        "sad melancholic heartbreak ballad song with emotional slow vocals and sorrowful piano",
        "mournful bittersweet emotional ballad about breakup and longing",
    ),
    "Romantic / Chill": (
        "warm romantic chill love song with gentle tender vocals and relaxed mellow atmosphere",
        "soft intimate romantic slow jam with soothing warm arrangement",
    ),
    "K-Drama OST": (
        "Korean drama television soundtrack ballad with expressive emotional vocals and lush strings",
        "melodic Korean OST piano and strings ballad from a romantic drama",
    ),
    "Worship / Praise": (
        "contemporary Christian worship and praise anthem with uplifting choir reverent vocals and soaring pads",
        "live church gospel worship song with emotional praise chorus and electric guitar swells",
    ),
    "Soundtrack / Cinematic": (
        "epic cinematic film score soundtrack with orchestral strings brass and dramatic swells",
        "movie soundtrack instrumental score with sweeping cinematic orchestration",
    ),
    "R&B / Soul": (
        "smooth R&B and soul song with expressive melismatic vocals electric piano and warm bass groove",
        "contemporary rhythm and blues soul slow jam with lush chords and laid-back beat",
    ),
    "Jazz / Neo-Soul": (
        "jazz and neo-soul music with extended seventh chords Rhodes electric piano saxophone or upright bass",
        "smooth jazz lounge or neo-soul groove with swung drums and rich jazz harmony",
    ),
    "Acoustic / Folk": (
        "acoustic folk singer-songwriter track with strummed acoustic guitar natural organic tone",
        "unplugged acoustic ballad with fingerpicked guitar and intimate vocal",
    ),
    "Indie / Alternative": (
        "indie alternative rock pop song with atmospheric guitars warm bedroom production",
        "dreamy indie alternative track with jangly electric guitar and expressive vocal",
    ),
    "Rock": (
        "rock song with distorted electric guitars driving live drums and energetic rock vocals",
        "classic or modern rock band performance with powerful guitar riffs and strong backbeat",
    ),
    "Classical / Instrumental": (
        "classical orchestral or solo piano instrumental piece without singing vocals",
        "pure instrumental chamber symphony or solo acoustic piano classical composition",
    ),
    "Hip-Hop / Rap": (
        "hip-hop rap song with rhythmic rapping vocals punchy 808 bass and trap or boom-bap beat",
        "modern rap track with spoken rhythmic bars heavy kick and hi-hat groove",
    ),
    "Electronic / Lo-Fi": (
        "electronic synth or lo-fi chillhop beats with warm synthesizers drum machine and dreamy texture",
        "electronic dance house synthwave or relaxing lo-fi instrumental beat",
    ),
    "Upbeat / Energetic": (
        "upbeat energetic happy danceable feel-good song with fast bright driving rhythm",
        "high energy lively party anthem with cheerful tempo and punchy upbeat groove",
    ),
}

# Mapping embedded ID3/Vorbis genre tags onto our curated 15-category taxonomy
_ID3_TAG_TO_GENRE: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(k-?drama|korean\s*ost)\b", re.I), "K-Drama OST"),
    (re.compile(r"\b(worship|praise|gospel|christian|ccm|rohani)\b", re.I), "Worship / Praise"),
    (re.compile(r"\b(soundtrack|score|cinematic|ost|film|anime)\b", re.I), "Soundtrack / Cinematic"),
    (re.compile(r"\b(r&b|rnb|rhythm\s*&\s*blues|soul|motown|quiet\s*storm)\b", re.I), "R&B / Soul"),
    (re.compile(r"\b(jazz|neo-?soul|bossa|swing|bebop|fusion)\b", re.I), "Jazz / Neo-Soul"),
    (re.compile(r"\b(acoustic|folk|americana|country|singer-?songwriter)\b", re.I), "Acoustic / Folk"),
    (re.compile(r"\b(indie|alternative|shoegaze|dream\s*pop|britpop)\b", re.I), "Indie / Alternative"),
    (re.compile(r"\b(rock|metal|punk|grunge|hard\s*rock|classic\s*rock)\b", re.I), "Rock"),
    (re.compile(r"\b(classical|orchestra|symphony|piano\s*solo|instrumental|baroque)\b", re.I), "Classical / Instrumental"),
    (re.compile(r"\b(hip-?hop|rap|trap|boom\s*bap|drill)\b", re.I), "Hip-Hop / Rap"),
    (re.compile(r"\b(electronic|edm|house|techno|lo-?fi|synth|chillhop|ambient|dubstep)\b", re.I), "Electronic / Lo-Fi"),
    (re.compile(r"\b(dance|disco|funk|upbeat|party|club|ska)\b", re.I), "Upbeat / Energetic"),
    (re.compile(r"\b(sad|heartbreak|melanchol)\b", re.I), "Heartbreak / Sad"),
    (re.compile(r"\b(romantic|chill|ballad|love|easy\s*listening)\b", re.I), "Romantic / Chill"),
    (re.compile(r"\b(pop|k-?pop|j-?pop|indo\s*pop)\b", re.I), "Pop"),
)

_HANGUL_RE = re.compile(r"[\uac00-\ud7a3]")

_WORSHIP_KEYWORDS = (
    "gms live", "hillsong", "elevation worship", "bethel music", "maverick city",
    "jpcc worship", "symphony worship", "true worshippers", "planetshakers",
    "jesus culture", "passion worship", "worship", "praise", "hallelujah",
    "haleluya", "yesus", "tuhan", "kudus", "anugerah", "kasih-mu", "sembah",
    "roh kudus", "savior", "redeemer", "almighty", "gospel", "amen", "grace of god",
    "holy spirit", "king of kings", "lord i", "grateful lord",
)

_KDRAMA_OST_KEYWORDS = (
    "k-drama", "kdrama", "original television soundtrack", "tv soundtrack",
    "drama ost", "part.1", "part.2", "part.3", "part.4", "part.5", "part.6",
    "part 1", "part 2", "part 3", "part 4", "part 5", "part 6",
    "goblin ost", "crash landing", "descendants of the sun", "itaewon class",
    "hospital playlist", "lovely runner", "queen of tears",
)

_SOUNDTRACK_KEYWORDS = (
    "original motion picture", "motion picture soundtrack", "film score",
    "soundtrack", "score", "main title", "end credits", "theme from",
    "hans zimmer", "john williams", "joe hisaishi", "ennio morricone",
    "ludovico einaudi", "max richter", "cinematic", "orchestra", "ost",
)

_HEARTBREAK_KEYWORDS = (
    "heartbreak", "heartbroken", "broken heart", "goodbye", "tears", "crying",
    "lonely", "miss you", "let you go", "without you", "hurt so bad",
    "never meant to be", "walk away", "fade away", "empty bed", "regret",
    "patah hati", "air mata", "kehilangan", "menangis", "luka", "terluka",
    "sakit hati", "pergi", "bukan untukku", "berpisah", "tinggalkan",
    "6, 8, 12", "6 8 12", "back at one",
)

_ROMANTIC_KEYWORDS = (
    "believe in magic", "only you", "be my only", "fall in love", "in love with you",
    "never felt this way", "forever with you", "hold me close", "my heart",
    "darling", "sweetheart", "romantic", "love you", "kamu yang kutunggu",
    "kutunggu", "cinta", "sayang", "kekasih", "bahagia bersamamu", "selamanya",
)

_RNB_ARTISTS = (
    "brian mcknight", "boyz ii men", "usher", "alicia keys", "frank ocean",
    "sza", "daniel caesar", "john legend", "luther vandross", "stevie wonder",
    "leehi", "lee hi", "glenn fredly", "raisa", "tulus", "afgan", "marcell",
    "yovie widianto", "khalid", "giveon", "bruno major", "h.e.r.", "ne-yo",
    "chris brown", "maria carey", "mariah carey", "whitney houston", "toni braxton",
    "babymetal", "babyface", "kehlani", "summer walker", "bryson tiller",
)

_clap_lock = threading.Lock()
_clap_bundle: Optional[tuple[Any, Any, Any, str]] = None
_clap_unavailable_reason: Optional[str] = None
_last_engine_used: str = "pending"


def get_last_genre_engine() -> str:
    return _last_engine_used


def _extract_middle_clip_pcm(audio_path: Path, sample_rate: int = 48000, clip_sec: float = 32.0) -> Optional[Any]:
    """Decode a centered ~32s mono float32 clip quickly via FFmpeg (librosa fallback)."""
    import numpy as np

    ffmpeg_bin = find_binary("ffmpeg")
    duration_sec = 0.0
    try:
        from mutagen import File as MutagenFile

        mf = MutagenFile(str(audio_path))
        if mf is not None and getattr(mf, "info", None) is not None:
            duration_sec = float(getattr(mf.info, "length", 0.0) or 0.0)
    except Exception:
        duration_sec = 0.0

    start_sec = max(0.0, (duration_sec - clip_sec) * 0.45) if duration_sec > clip_sec + 6.0 else 0.0

    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-nostdin",
            "-v",
            "error",
            "-ss",
            f"{start_sec:.2f}",
            "-i",
            str(audio_path),
            "-t",
            f"{clip_sec:.2f}",
            "-ac",
            "1",
            "-ar",
            str(sample_rate),
            "-f",
            "f32le",
            "-acodec",
            "pcm_f32le",
            "-",
        ]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False, timeout=20)
        if proc.returncode == 0 and proc.stdout:
            arr = np.frombuffer(proc.stdout, dtype=np.float32).copy()
            if arr.size >= sample_rate * 2:
                return arr

    try:
        import librosa

        y, _ = librosa.load(
            str(audio_path),
            sr=sample_rate,
            mono=True,
            offset=start_sec,
            duration=clip_sec,
        )
        if y.size >= sample_rate:
            return np.ascontiguousarray(y, dtype=np.float32)
    except Exception as exc:
        logger.warning("Audio clip decode failed for genre classification (%s): %s", audio_path.name, exc)
    return None


def _select_device() -> str:
    import torch

    if torch.cuda.is_available():
        try:
            _ = (torch.zeros(1, device="cuda") + 1).item()
            return "cuda"
        except Exception as exc:
            logger.warning("CLAP CUDA probe failed (%s); falling back to CPU.", exc)
    return "cpu"


def _get_clap_bundle() -> Optional[tuple[Any, Any, Any, str]]:
    """
    Lazy-load `laion/clap-htsat-unfused` cached in `/storage/models/clap/` and
    precompute normalized text embeddings for all 15 categories once per session.
    """
    global _clap_bundle, _clap_unavailable_reason
    if _clap_bundle is not None:
        return _clap_bundle
    if _clap_unavailable_reason is not None:
        return None

    with _clap_lock:
        if _clap_bundle is not None:
            return _clap_bundle
        if _clap_unavailable_reason is not None:
            return None

        try:
            configure_model_cache_env()
            ensure_storage_dirs()
            import torch
            from transformers import ClapModel, ClapProcessor

            device = _select_device()
            cache_dir = str(MODELS_CLAP_DIR)

            # Try strict offline cache first so 100% offline runs make zero network requests
            try:
                processor = ClapProcessor.from_pretrained(
                    CLAP_MODEL_ID,
                    cache_dir=cache_dir,
                    local_files_only=True,
                )
                model = ClapModel.from_pretrained(
                    CLAP_MODEL_ID,
                    cache_dir=cache_dir,
                    local_files_only=True,
                )
                logger.info("Loaded cached CLAP model (%s) offline on %s.", CLAP_MODEL_ID, device)
            except Exception:
                logger.info("Downloading CLAP model (%s) into %s for offline reuse...", CLAP_MODEL_ID, cache_dir)
                processor = ClapProcessor.from_pretrained(
                    CLAP_MODEL_ID,
                    cache_dir=cache_dir,
                )
                model = ClapModel.from_pretrained(
                    CLAP_MODEL_ID,
                    cache_dir=cache_dir,
                )
                logger.info("Cached CLAP model (%s) locally on %s.", CLAP_MODEL_ID, device)

            model.eval()
            model.to(device)

            # Precompute averaged normalized text embeddings [15, D]
            all_prompts: list[str] = []
            for genre in CURATED_GENRES:
                p1, p2 = _GENRE_CLAP_PROMPTS[genre]
                all_prompts.extend([p1, p2])

            with torch.no_grad():
                text_inputs = processor(text=all_prompts, return_tensors="pt", padding=True)
                text_inputs = {k: v.to(device) for k, v in text_inputs.items()}
                text_out = model.get_text_features(**text_inputs)
                text_feats = text_out.pooler_output if hasattr(text_out, "pooler_output") else text_out
                text_feats = text_feats / (text_feats.norm(dim=-1, keepdim=True) + 1e-8)
                # Average pairs of prompts per category -> [15, D]
                text_feats = text_feats.view(len(CURATED_GENRES), 2, -1).mean(dim=1)
                text_feats = text_feats / (text_feats.norm(dim=-1, keepdim=True) + 1e-8)

            _clap_bundle = (model, processor, text_feats, device)
            return _clap_bundle
        except Exception as exc:
            _clap_unavailable_reason = str(exc)
            logger.warning(
                "Zero-shot CLAP unavailable (%s); falling back cleanly to offline librosa acoustic classifier.",
                exc,
            )
            return None


def _classify_audio_clap(audio_path: Path) -> Optional[tuple[dict[str, float], str]]:
    """Run zero-shot CLAP over a centered 32s audio clip and return 15-category probabilities."""
    bundle = _get_clap_bundle()
    if bundle is None:
        return None

    wav = _extract_middle_clip_pcm(audio_path, sample_rate=48000, clip_sec=32.0)
    if wav is None:
        return None

    import torch

    model, processor, text_feats, device = bundle
    with _clap_lock:
        with torch.no_grad():
            try:
                audio_inputs = processor(audio=wav, sampling_rate=48000, return_tensors="pt")
            except TypeError:
                audio_inputs = processor(audios=wav, sampling_rate=48000, return_tensors="pt")
            audio_inputs = {k: v.to(device) for k, v in audio_inputs.items()}
            audio_out = model.get_audio_features(**audio_inputs)
            audio_feats = audio_out.pooler_output if hasattr(audio_out, "pooler_output") else audio_out
            audio_feats = audio_feats / (audio_feats.norm(dim=-1, keepdim=True) + 1e-8)

            # Cosine similarities scaled by CLAP logit temperature (~12.0) for crisp distribution
            sims = (audio_feats @ text_feats.T).squeeze(0) * 12.0
            probs = torch.softmax(sims, dim=-1).detach().cpu().tolist()

    scores = {genre: float(prob) for genre, prob in zip(CURATED_GENRES, probs)}
    return scores, f"CLAP ({CLAP_MODEL_ID}, {device})"


def _classify_audio_librosa_fallback(
    audio_path: Path,
    *,
    bpm_hint: Optional[float] = None,
    estimated_key: Optional[str] = None,
) -> tuple[dict[str, float], str]:
    """Lightweight 100% offline librosa acoustic feature classifier fallback."""
    import librosa
    import numpy as np

    scores = {g: 0.04 for g in CURATED_GENRES}
    wav = _extract_middle_clip_pcm(audio_path, sample_rate=22050, clip_sec=30.0)
    if wav is None or wav.size < 4096:
        scores["Pop"] += 0.20
        total = sum(scores.values())
        return {k: v / total for k, v in scores.items()}, "Offline Heuristic Fallback"

    sr = 22050
    try:
        tempo_val = float(bpm_hint or 0.0)
        if tempo_val <= 0.0:
            est_tempo, _ = librosa.beat.beat_track(y=wav, sr=sr)
            tempo_val = float(np.atleast_1d(est_tempo)[0]) if est_tempo is not None else 100.0
    except Exception:
        tempo_val = float(bpm_hint or 100.0)

    rms = float(np.mean(librosa.feature.rms(y=wav)))
    centroid = float(np.mean(librosa.feature.spectral_centroid(y=wav, sr=sr)))
    zcr = float(np.mean(librosa.feature.zero_crossing_rate(y=wav)))
    y_harm, y_perc = librosa.effects.hpss(wav)
    harm_ratio = float(np.mean(np.abs(y_harm)) / (np.mean(np.abs(y_harm)) + np.mean(np.abs(y_perc)) + 1e-7))
    is_minor = bool(estimated_key and "minor" in estimated_key.lower())

    # Tempo & acoustic mapping
    if tempo_val < 86:
        scores["Heartbreak / Sad"] += 0.24 if is_minor else 0.14
        scores["Romantic / Chill"] += 0.22 if not is_minor else 0.12
        scores["R&B / Soul"] += 0.16
        scores["Acoustic / Folk"] += 0.12 if harm_ratio > 0.65 else 0.04
    elif tempo_val < 112:
        scores["R&B / Soul"] += 0.18
        scores["Pop"] += 0.18
        scores["Romantic / Chill"] += 0.14
        scores["Jazz / Neo-Soul"] += 0.12 if harm_ratio > 0.58 else 0.05
        scores["Indie / Alternative"] += 0.11
    elif tempo_val < 132:
        scores["Pop"] += 0.22
        scores["Upbeat / Energetic"] += 0.18
        scores["Rock"] += 0.16 if centroid > 2400 and rms > 0.12 else 0.07
        scores["Electronic / Lo-Fi"] += 0.12 if harm_ratio < 0.56 else 0.05
    else:
        scores["Upbeat / Energetic"] += 0.26
        scores["Rock"] += 0.20 if centroid > 2300 else 0.08
        scores["Electronic / Lo-Fi"] += 0.16
        scores["Hip-Hop / Rap"] += 0.14 if harm_ratio < 0.50 else 0.04

    if harm_ratio > 0.78 and centroid < 1850:
        scores["Classical / Instrumental"] += 0.20
        scores["Acoustic / Folk"] += 0.14
    if zcr > 0.11 and rms > 0.14:
        scores["Rock"] += 0.14

    total = sum(scores.values()) or 1.0
    return {k: v / total for k, v in scores.items()}, "librosa Offline Acoustic Classifier"


def _read_embedded_genre_tag(audio_path: Path) -> Optional[str]:
    try:
        from mutagen import File as MutagenFile

        easy = MutagenFile(str(audio_path), easy=True)
        if easy is not None and hasattr(easy, "get"):
            raw = easy.get("genre")
            if raw:
                val = raw[0] if isinstance(raw, list) else str(raw)
                val = str(val).strip()
                if val:
                    return val
    except Exception:
        pass
    return None


def _compute_context_boosts(
    *,
    title: str,
    artist: str,
    album: str,
    bpm: Optional[float],
    estimated_key: Optional[str],
    lyrics_text: str,
    detected_language: Optional[str],
    embedded_genre: Optional[str],
) -> dict[str, float]:
    """
    100% offline local context boost using track metadata, saved lyrics, language,
    embedded ID3 tags, and harmonic/tempo analysis.
    """
    boosts = {g: 0.0 for g in CURATED_GENRES}

    meta_blob = f"{title} {artist} {album}".lower()
    full_blob = f"{meta_blob} {lyrics_text[:2500]}".lower()
    artist_low = artist.lower()
    has_hangul = bool(_HANGUL_RE.search(f"{title} {artist} {album} {lyrics_text[:500]}"))
    is_korean = (detected_language or "").lower() in ("ko", "kor", "korean") or has_hangul
    is_minor = bool(estimated_key and "minor" in estimated_key.lower())

    # 1. Embedded ID3/Vorbis tag hint
    if embedded_genre:
        for pat, mapped in _ID3_TAG_TO_GENRE:
            if pat.search(embedded_genre):
                boosts[mapped] += 0.18
                break

    # 2. Worship / Praise cues
    worship_hits = sum(1 for kw in _WORSHIP_KEYWORDS if kw in full_blob)
    if any(kw in meta_blob for kw in ("gms live", "hillsong", "elevation worship", "bethel music", "jpcc", "maverick city", "symphony worship", "true worshippers", "worship", "praise", "gospel")):
        boosts["Worship / Praise"] += 0.42
    elif worship_hits >= 2:
        boosts["Worship / Praise"] += 0.34
    elif worship_hits == 1:
        boosts["Worship / Praise"] += 0.14

    # 3. K-Drama OST vs Soundtrack / Cinematic cues
    kdrama_hits = sum(1 for kw in _KDRAMA_OST_KEYWORDS if kw in meta_blob)
    if kdrama_hits > 0 or (is_korean and ("ost" in meta_blob or "soundtrack" in meta_blob)):
        boosts["K-Drama OST"] += 0.44
    elif any(kw in meta_blob for kw in _SOUNDTRACK_KEYWORDS):
        boosts["Soundtrack / Cinematic"] += 0.36

    # 4. R&B / Soul artist cues
    if any(rnb_art in artist_low for rnb_art in _RNB_ARTISTS):
        boosts["R&B / Soul"] += 0.24

    # 5. Heartbreak / Sad vs Romantic / Chill cues
    hb_hits = sum(1 for kw in _HEARTBREAK_KEYWORDS if kw in full_blob)
    rom_hits = sum(1 for kw in _ROMANTIC_KEYWORDS if kw in full_blob)

    if hb_hits >= 2:
        boosts["Heartbreak / Sad"] += 0.28 + (0.06 if is_minor else 0.0)
    elif hb_hits == 1:
        boosts["Heartbreak / Sad"] += 0.14 + (0.05 if is_minor else 0.0)

    if rom_hits >= 2:
        boosts["Romantic / Chill"] += 0.24
    elif rom_hits == 1:
        boosts["Romantic / Chill"] += 0.13

    if bpm is not None and bpm > 0:
        if bpm < 84 and is_minor:
            boosts["Heartbreak / Sad"] += 0.08
        elif bpm >= 122:
            boosts["Upbeat / Energetic"] += 0.08

    # Instrumental cue when title/album explicitly specifies instrumental
    if any(w in meta_blob for w in ("instrumental", "piano version", "nocturne", "sonata", "concerto", "symphony")):
        boosts["Classical / Instrumental"] += 0.30

    return boosts


def classify_track_genre(track_id: str, *, force: bool = False) -> dict[str, Any]:
    """
    Classify a single track into StudioFlow's curated 15-category taxonomy and persist
    `genre`, `genre_confidence`, and `genre_source` in SQLite.
    Respects `genre_source == 'manual'` unless `force=True`.
    """
    global _last_engine_used

    with db_session() as conn:
        row = conn.execute(
            """
            SELECT id, title, artist, album, file_path, bpm, detected_language,
                   genre, genre_confidence, genre_source
            FROM tracks
            WHERE id = ?
            """,
            (track_id,),
        ).fetchone()
        if row is None:
            raise ValueError(f"Track '{track_id}' not found.")

        if row["genre_source"] == "manual" and row["genre"] and not force:
            return {
                "track_id": track_id,
                "genre": row["genre"],
                "confidence": float(row["genre_confidence"] or 1.0),
                "source": "manual",
                "engine": "manual (preserved)",
            }

        lyrics_row = conn.execute(
            "SELECT plain_lyrics, synced_lyrics, detected_language FROM track_lyrics WHERE track_id = ?",
            (track_id,),
        ).fetchone()
        analysis_row = conn.execute(
            """
            SELECT bpm, estimated_key
            FROM track_chord_analyses
            WHERE track_id = ? AND analysis_status = 'completed'
            ORDER BY CASE WHEN mode = 'detailed' THEN 0 ELSE 1 END
            LIMIT 1
            """,
            (track_id,),
        ).fetchone()
        if analysis_row is None:
            analysis_row = conn.execute(
                "SELECT bpm, estimated_key FROM track_analysis WHERE track_id = ? AND analysis_status = 'completed'",
                (track_id,),
            ).fetchone()

    audio_path = resolve_storage_path(row["file_path"])
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file missing on disk for track '{track_id}'.")

    bpm = (analysis_row["bpm"] if analysis_row and analysis_row["bpm"] else row["bpm"])
    estimated_key = analysis_row["estimated_key"] if analysis_row else None
    lyrics_text = ""
    detected_lang = row["detected_language"]
    if lyrics_row is not None:
        lyrics_text = (lyrics_row["plain_lyrics"] or lyrics_row["synced_lyrics"] or "").strip()
        if not detected_lang and lyrics_row["detected_language"]:
            detected_lang = lyrics_row["detected_language"]

    embedded_genre = _read_embedded_genre_tag(audio_path)

    # 1. Audio classification (CLAP primary -> librosa offline fallback)
    clap_result = _classify_audio_clap(audio_path)
    if clap_result is not None:
        audio_scores, engine_label = clap_result
        audio_weight = 0.72
    else:
        audio_scores, engine_label = _classify_audio_librosa_fallback(
            audio_path,
            bpm_hint=bpm,
            estimated_key=estimated_key,
        )
        audio_weight = 0.55

    _last_engine_used = engine_label

    # 2. Local context boosts
    context_boosts = _compute_context_boosts(
        title=row["title"] or "",
        artist=row["artist"] or "",
        album=row["album"] or "",
        bpm=bpm,
        estimated_key=estimated_key,
        lyrics_text=lyrics_text,
        detected_language=detected_lang,
        embedded_genre=embedded_genre,
    )

    combined: dict[str, float] = {}
    for g in CURATED_GENRES:
        combined[g] = audio_scores.get(g, 0.0) * audio_weight + context_boosts.get(g, 0.0)

    total = sum(combined.values()) or 1.0
    normalized = {g: val / total for g, val in combined.items()}
    best_genre, best_prob = max(normalized.items(), key=lambda kv: kv[1])
    confidence = round(min(0.99, max(0.15, float(best_prob))), 3)

    with db_session() as conn:
        # Double-check manual guard right before write to prevent races
        cur = conn.execute("SELECT genre_source, genre FROM tracks WHERE id = ?", (track_id,)).fetchone()
        if cur is not None and cur["genre_source"] == "manual" and cur["genre"] and not force:
            return {
                "track_id": track_id,
                "genre": cur["genre"],
                "confidence": 1.0,
                "source": "manual",
                "engine": "manual (preserved)",
            }
        conn.execute(
            """
            UPDATE tracks
            SET genre = ?, genre_confidence = ?, genre_source = 'ai'
            WHERE id = ?
            """,
            (best_genre, confidence, track_id),
        )

    logger.info(
        "Classified track '%s' -> '%s' (conf=%.2f, engine=%s)",
        row["title"],
        best_genre,
        confidence,
        engine_label,
    )
    return {
        "track_id": track_id,
        "genre": best_genre,
        "confidence": confidence,
        "source": "ai",
        "engine": engine_label,
    }


def auto_classify_genre_background(track_id: str) -> None:
    """Best-effort non-blocking genre classification invoked after upload or URL import."""
    try:
        classify_track_genre(track_id, force=False)
    except Exception as exc:
        logger.warning("Background auto-genre classification skipped for track=%s: %s", track_id, exc)


def run_library_genre_classification_job(job_id: str, *, force: bool = False) -> None:
    """
    Background worker job classifying unclassified tracks across the library
    (skipping tracks where `genre_source == 'manual'` unless `force=True`).
    """
    try:
        with db_session() as conn:
            if force:
                rows = conn.execute("SELECT id, title FROM tracks ORDER BY created_at DESC").fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT id, title FROM tracks
                    WHERE (genre IS NULL OR TRIM(genre) = '')
                      AND COALESCE(genre_source, '') != 'manual'
                    ORDER BY created_at DESC
                    """
                ).fetchall()

        total = len(rows)
        if total == 0:
            update_job(
                job_id,
                status="completed",
                progress=100,
                message="All tracks already have genres assigned.",
            )
            return

        update_job(
            job_id,
            status="processing",
            progress=5,
            message=f"Loading offline AI genre classifier for {total} track(s)...",
        )

        classified_count = 0
        failed_count = 0
        for idx, row in enumerate(rows, start=1):
            pct = 5 + int((idx - 1) / max(1, total) * 90)
            update_job(
                job_id,
                status="processing",
                progress=pct,
                message=f"Classifying {idx}/{total}: {row['title']}...",
                track_id=row["id"],
            )
            try:
                classify_track_genre(row["id"], force=force)
                classified_count += 1
            except Exception as exc:
                failed_count += 1
                logger.warning("Genre classification failed for track=%s: %s", row["id"], exc)

        summary = f"Classified {classified_count} track(s) ({get_last_genre_engine()})."
        if failed_count > 0:
            summary += f" {failed_count} skipped."
        update_job(
            job_id,
            status="completed",
            progress=100,
            message=summary,
        )
    except Exception as exc:
        logger.exception("Library genre classification job failed: %s", exc)
        update_job(
            job_id,
            status="failed",
            message=f"Auto-genre classification failed: {exc}",
        )
