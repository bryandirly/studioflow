"""
StudioFlow Phase 5+ — Adaptive Offline AI Auto-Genre & Mood Classification Service.

Architecture:
- Curated 15-category English taxonomy covering musical genres & listening moods,
  plus dynamic support for any custom genre manually entered by the user.
- Primary audio engine: Lazy-loaded zero-shot CLAP (`laion/clap-htsat-unfused` via
  `transformers`), cached locally inside `/storage/models/clap/` for 100% offline reuse,
  auto-detecting NVIDIA CUDA with safe CPU fallback.
- Compact Embedding Cache: Stores L2-normalized float16 audio vectors (~1 KB/track) in
  `tracks.audio_embedding` (`embedding_model`), enabling <5ms similarity lookups and
  instant re-classification without re-decoding audio.
- Adaptive Personalization (100% Offline):
  1. Few-Shot Audio Embedding Memory: blends Centroid + Top-3 Nearest Neighbor cosine
     similarity across `genre_source == 'manual'` examples, scaled smoothly by count
     (`alpha = min(0.55, 0.22 + 0.08 * (count - 1))`).
  2. Individual Artist Affinity Prior: parses collaborators via `split_artists()` and
     applies a calibrated, bounded boost (capped at +0.18) from the user's manual
     genre history per individual artist.
- Resilient offline acoustic fallback: `librosa` spectral/tempo/harmonic profiling +
  16-D normalized fallback feature vector (`embedding_model = "librosa_fallback"`)
  with the exact same Few-Shot Memory + Artist Affinity scoring when CLAP is unavailable.
- Manual lock guarantee: Batch classification (`force=False` and `force=True` AI
  re-classification) strictly NEVER overwrites tracks where `genre_source == 'manual'`.
"""

from __future__ import annotations

from datetime import datetime, timezone
import logging
from pathlib import Path
import re
import sqlite3
import subprocess
import threading
from typing import Any, Optional
import uuid

from app.config import MODELS_CLAP_DIR, configure_model_cache_env, ensure_storage_dirs, resolve_storage_path
from app.database import db_session
from app.routers.health import find_binary
from app.services.artist_parser import normalize_artist_key, split_artists
from app.services.job_queue import update_job

logger = logging.getLogger("studioflow.genre")

CLAP_MODEL_ID = "laion/clap-htsat-unfused"
LIBROSA_EMBEDDING_MODEL = "librosa_fallback"
MAX_ARTIST_AFFINITY_BOOST = 0.18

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

_CURATED_GENRE_LOOKUP: dict[str, str] = {g.lower(): g for g in CURATED_GENRES}

# Descriptive zero-shot prompts per category (2 prompts averaged for stable CLAP scores)
_GENRE_CLAP_PROMPTS: dict[str, tuple[str, str]] = {
    "Pop": (
        "catchy mainstream pop song with polished vocals and modern pop production",
        "contemporary radio pop music with melodic chorus and clean drums",
    ),
    "Heartbreak / Sad": (
        "sad melancholic heartbreak pop ballad with emotional solo singing voice sorrowful piano and longing melody",
        "emotional breakup ballad song with slow heartfelt vocals gentle piano strings and bittersweet mood",
    ),
    "Romantic / Chill": (
        "warm romantic pop love song ballad with tender intimate solo vocals soft piano or acoustic guitar",
        "gentle soothing romantic love ballad with relaxed mellow tempo and sweet heartfelt vocal delivery",
    ),
    "K-Drama OST": (
        "Korean drama television soundtrack ballad with expressive emotional vocals and lush strings",
        "melodic Korean OST piano and strings ballad from a romantic drama",
    ),
    "Worship / Praise": (
        "church congregational gospel choir singing Christian hallelujah praise hymn with pipe organ and tambourine",
        "live Sunday church worship congregation singing praise anthem with gospel choir harmonies and church band",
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
        "intimate acoustic cover or folk singer-songwriter track with acoustic guitar or solo piano and raw live vocal",
        "unplugged live open-mic acoustic ballad with fingerpicked guitar soft piano and expressive natural voice",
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
    "terlalu cinta", "long distance", "ldr", "6, 8, 12", "6 8 12", "back at one",
)

_ROMANTIC_KEYWORDS = (
    "believe in magic", "only you", "be my only", "fall in love", "in love with you",
    "never felt this way", "forever with you", "hold me close", "my heart",
    "darling", "sweetheart", "romantic", "love you", "kamu yang kutunggu",
    "kutunggu", "cinta", "sayang", "kekasih", "bahagia bersamamu", "selamanya",
    "change my love for you", "좋아해", "고백",
)

_RNB_ARTISTS = (
    "brian mcknight", "boyz ii men", "usher", "alicia keys", "frank ocean",
    "sza", "daniel caesar", "john legend", "luther vandross", "stevie wonder",
    "leehi", "lee hi", "glenn fredly", "raisa", "tulus", "afgan", "marcell",
    "yovie widianto", "khalid", "giveon", "bruno major", "h.e.r.", "ne-yo",
    "chris brown", "maria carey", "mariah carey", "whitney houston", "toni braxton",
    "babyface", "kehlani", "summer walker", "bryson tiller", "rossa",
)

_clap_lock = threading.Lock()
_clap_bundle: Optional[tuple[Any, Any, Any, str]] = None
_clap_custom_text_cache: dict[str, Any] = {}
_clap_unavailable_reason: Optional[str] = None
_last_engine_used: str = "pending"


def get_last_genre_engine() -> str:
    return _last_engine_used


def canonicalize_genre_name(raw_genre: Optional[str]) -> Optional[str]:
    """Normalize a genre string, aligning curated preset casing while preserving custom names."""
    cleaned = (raw_genre or "").strip()
    if not cleaned:
        return None
    return _CURATED_GENRE_LOOKUP.get(cleaned.lower(), cleaned)


def get_active_user_genres(conn: Optional[sqlite3.Connection] = None) -> list[str]:
    """
    Return the user's active customizable genre taxonomy from SQLite (`user_genres`),
    ordered by `sort_order ASC, LOWER(name) ASC`. Falls back to `CURATED_GENRES` only
    if the table has zero rows.
    """
    def _query(c: sqlite3.Connection) -> list[str]:
        rows = c.execute(
            """
            SELECT name
            FROM user_genres
            WHERE name IS NOT NULL AND TRIM(name) != ''
            ORDER BY sort_order ASC, LOWER(name) ASC
            """
        ).fetchall()
        names = [str(r["name"]).strip() for r in rows if str(r["name"] or "").strip()]
        return names if names else list(CURATED_GENRES)

    if conn is not None:
        return _query(conn)
    with db_session() as session_conn:
        return _query(session_conn)


def ensure_user_genre_exists(conn: sqlite3.Connection, raw_genre: str) -> Optional[str]:
    """
    Ensure `raw_genre` exists in `user_genres` (case-insensitive) and return its
    canonical stored name. Used when users manually type or move a track to a custom genre.
    """
    cleaned = (raw_genre or "").strip()
    if not cleaned:
        return None
    existing = conn.execute(
        "SELECT name FROM user_genres WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1",
        (cleaned,),
    ).fetchone()
    if existing is not None:
        return str(existing["name"]).strip()

    canonical = canonicalize_genre_name(cleaned) or cleaned
    max_order_row = conn.execute(
        "SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM user_genres"
    ).fetchone()
    next_order = int(max_order_row["max_order"] if max_order_row is not None else -1) + 1
    is_curated = 1 if canonical.lower() in _CURATED_GENRE_LOOKUP else 0
    now_iso = datetime.now(timezone.utc).isoformat()
    conn.execute(
        """
        INSERT OR IGNORE INTO user_genres (id, name, is_curated, sort_order, created_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (str(uuid.uuid4()), canonical, is_curated, next_order, now_iso),
    )
    stored = conn.execute(
        "SELECT name FROM user_genres WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1",
        (canonical,),
    ).fetchone()
    return str(stored["name"]).strip() if stored is not None else canonical


def encode_embedding(vec: Any) -> bytes:
    """L2-normalize a 1-D vector in float32 and serialize compactly as float16 bytes (~1 KB for CLAP)."""
    import numpy as np

    arr = np.asarray(vec, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        raise ValueError("Cannot encode an empty embedding vector.")
    arr = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0)
    norm = float(np.linalg.norm(arr))
    if norm < 1e-8:
        raise ValueError("Cannot encode a zero-norm embedding vector.")
    arr = arr / norm
    return arr.astype(np.float16).tobytes()


def decode_embedding(blob: bytes | bytearray | memoryview | None) -> Optional[Any]:
    """Deserialize float16 embedding bytes back into a unit-normalized 1-D float32 numpy vector."""
    if not blob:
        return None
    raw = bytes(blob)
    if len(raw) < 4 or (len(raw) % 2) != 0:
        return None
    import numpy as np

    try:
        arr = np.frombuffer(raw, dtype=np.float16).astype(np.float32)
        if arr.size == 0 or not np.all(np.isfinite(arr)):
            return None
        norm = float(np.linalg.norm(arr))
        if norm < 1e-8:
            return None
        return arr / norm
    except Exception:
        return None


def _save_track_embedding(track_id: str, embedding: Any, model_name: str) -> None:
    """Persist a compact normalized audio embedding into SQLite without touching genre labels."""
    blob = encode_embedding(embedding)
    with db_session() as conn:
        conn.execute(
            """
            UPDATE tracks
            SET audio_embedding = ?, embedding_model = ?
            WHERE id = ?
            """,
            (sqlite3.Binary(blob), model_name, track_id),
        )


def compute_few_shot_memory_scores(
    target_embedding: Any,
    manual_embeddings_by_genre: dict[str, list[Any]],
) -> dict[str, tuple[float, float]]:
    """
    Compute per-genre Few-Shot Audio Embedding Memory weights and similarity scores.

    For each genre with `count >= 1` manual embeddings matching `target_embedding`'s dimension:
    - `centroid_sim`: cosine similarity to the unit-normalized mean vector of that genre.
    - `topk_sim`: mean cosine similarity to the top-k (k = min(3, count)) closest manual examples.
    - `raw_sim = 0.5 * centroid_sim + 0.5 * topk_sim`
    - `sim_strength = clip((raw_sim - 0.20) / 0.80, 0.0, 1.0)` so unrelated audio receives 0 pull.
    - `alpha = min(0.55, 0.22 + 0.08 * (count - 1))`
    Returns `{genre: (alpha, sim_strength)}`.
    """
    if target_embedding is None or not manual_embeddings_by_genre:
        return {}

    import numpy as np

    target = np.asarray(target_embedding, dtype=np.float32).reshape(-1)
    target_norm = float(np.linalg.norm(target))
    if target.size == 0 or target_norm < 1e-8:
        return {}
    target = target / target_norm

    results: dict[str, tuple[float, float]] = {}
    for genre, vectors in manual_embeddings_by_genre.items():
        valid: list[np.ndarray] = []
        for vec in vectors:
            arr = np.asarray(vec, dtype=np.float32).reshape(-1)
            if arr.shape != target.shape:
                continue
            nrm = float(np.linalg.norm(arr))
            if nrm < 1e-8:
                continue
            valid.append(arr / nrm)

        count = len(valid)
        if count == 0:
            continue

        mat = np.stack(valid, axis=0)  # [N, D]
        sims = mat @ target  # [N]

        centroid = mat.mean(axis=0)
        c_norm = float(np.linalg.norm(centroid))
        centroid_sim = float(np.dot(target, centroid / c_norm)) if c_norm >= 1e-8 else float(np.mean(sims))

        k = min(3, count)
        if k == count:
            topk_sim = float(np.mean(sims))
        else:
            topk_sim = float(np.mean(np.sort(sims)[-k:]))

        raw_sim = 0.5 * centroid_sim + 0.5 * topk_sim
        sim_strength = float(max(0.0, min(1.0, (raw_sim - 0.20) / 0.80)))
        alpha = min(0.60, 0.28 + 0.09 * (count - 1))
        results[genre] = (alpha, sim_strength)

    return results


def compute_artist_affinity_boosts(
    target_artist_raw: str,
    manual_artist_rows: list[tuple[str, str]],
) -> dict[str, float]:
    """
    Compute bounded Individual Artist Affinity boosts using `split_artists()`.

    Aggregates manual genre history per individual contributing artist across all
    `genre_source == 'manual'` tracks (excluding the target track and 'Unknown Artist')
    and caps total boost per genre at `MAX_ARTIST_AFFINITY_BOOST` (+0.18).
    """
    if not manual_artist_rows:
        return {}

    target_keys: list[str] = []
    seen_target: set[str] = set()
    for part in split_artists(target_artist_raw):
        key = normalize_artist_key(part)
        if not key or key == "unknown artist" or key in seen_target:
            continue
        seen_target.add(key)
        target_keys.append(key)

    if not target_keys:
        return {}

    artist_genre_counts: dict[str, dict[str, int]] = {}
    for raw_artist, canonical_genre in manual_artist_rows:
        if not canonical_genre:
            continue
        for part in split_artists(raw_artist):
            key = normalize_artist_key(part)
            if not key or key == "unknown artist":
                continue
            counts = artist_genre_counts.setdefault(key, {})
            counts[canonical_genre] = counts.get(canonical_genre, 0) + 1

    matched_artist_boosts: list[dict[str, float]] = []
    for key in target_keys:
        counts = artist_genre_counts.get(key)
        if not counts:
            continue
        total_for_artist = sum(counts.values())
        if total_for_artist <= 0:
            continue
        per_artist: dict[str, float] = {}
        for genre, cnt in counts.items():
            share = cnt / total_for_artist
            count_scale = min(1.0, 0.55 + 0.15 * (cnt - 1))
            per_artist[genre] = 0.16 * share * count_scale
        matched_artist_boosts.append(per_artist)

    if not matched_artist_boosts:
        return {}

    genre_sums: dict[str, float] = {}
    genre_agree: dict[str, int] = {}
    for per_artist in matched_artist_boosts:
        for genre, val in per_artist.items():
            genre_sums[genre] = genre_sums.get(genre, 0.0) + val
            genre_agree[genre] = genre_agree.get(genre, 0) + 1

    num_matched = len(matched_artist_boosts)
    boosts: dict[str, float] = {}
    for genre, total_val in genre_sums.items():
        avg_val = total_val / num_matched
        corroboration = 0.02 if genre_agree.get(genre, 0) >= 2 else 0.0
        boosts[genre] = round(min(MAX_ARTIST_AFFINITY_BOOST, avg_val + corroboration), 6)
    return boosts


def blend_adaptive_genre_scores(
    *,
    candidate_genres: list[str],
    audio_scores: dict[str, float],
    audio_weight: float,
    context_boosts: dict[str, float],
    target_embedding: Optional[Any] = None,
    manual_embeddings_by_genre: Optional[dict[str, list[Any]]] = None,
    artist_boosts: Optional[dict[str, float]] = None,
    strict_candidates: bool = True,
) -> tuple[str, float, dict[str, float]]:
    """
    Combine base Zero-Shot CLAP/fallback + metadata context scores with Few-Shot
    Audio Embedding Memory and Individual Artist Affinity into final genre scores.

    When `strict_candidates=True` (default), predictions are strictly restricted to
    `candidate_genres` (the user's active `user_genres` taxonomy) so deleted genres
    can never be predicted again while all active custom genres participate fully.
    """
    ordered_genres: list[str] = []
    active_lookup: dict[str, str] = {}

    raw_source_list = (
        list(candidate_genres)
        if (strict_candidates and candidate_genres)
        else (
            list(candidate_genres)
            + list((manual_embeddings_by_genre or {}).keys())
            + list((artist_boosts or {}).keys())
        )
    )
    for g in raw_source_list:
        cleaned = (g or "").strip()
        if not cleaned:
            continue
        low = cleaned.lower()
        if low not in active_lookup:
            active_lookup[low] = cleaned
            ordered_genres.append(cleaned)

    if not ordered_genres:
        ordered_genres = list(CURATED_GENRES)
        active_lookup = {g.lower(): g for g in ordered_genres}

    # Normalize incoming dicts onto active_lookup keys (dropping inactive/deleted genres)
    filtered_audio: dict[str, float] = {}
    for g, val in (audio_scores or {}).items():
        mapped = active_lookup.get((g or "").strip().lower())
        if mapped:
            filtered_audio[mapped] = float(val)

    filtered_context: dict[str, float] = {}
    for g, val in (context_boosts or {}).items():
        mapped = active_lookup.get((g or "").strip().lower())
        if mapped:
            filtered_context[mapped] = filtered_context.get(mapped, 0.0) + float(val)

    filtered_memory_vecs: dict[str, list[Any]] = {}
    for g, vecs in (manual_embeddings_by_genre or {}).items():
        mapped = active_lookup.get((g or "").strip().lower())
        if mapped:
            filtered_memory_vecs.setdefault(mapped, []).extend(vecs)

    filtered_artist: dict[str, float] = {}
    for g, boost in (artist_boosts or {}).items():
        mapped = active_lookup.get((g or "").strip().lower())
        if mapped:
            filtered_artist[mapped] = max(filtered_artist.get(mapped, 0.0), float(boost))

    # 2. Few-Shot Audio Embedding Memory blend (Centroid + Top-3 NN)
    memory_scores = compute_few_shot_memory_scores(
        target_embedding,
        filtered_memory_vecs,
    )

    # Calibrated Worship / Praise guardrail:
    # Prevent zero-shot CLAP from over-capturing generic piano/acoustic love ballads into
    # "Worship / Praise" unless worship/gospel cues exist in metadata/lyrics/ID3 OR the
    # user's adaptive memory / artist affinity actively corroborates Worship / Praise.
    worship_key = active_lookup.get("worship / praise")
    if worship_key and len(ordered_genres) > 1:
        has_context_worship = filtered_context.get(worship_key, 0.0) >= 0.12
        has_artist_worship = filtered_artist.get(worship_key, 0.0) >= 0.05
        worship_mem = memory_scores.get(worship_key)
        has_memory_worship = bool(worship_mem and worship_mem[1] >= 0.45)
        if not (has_context_worship or has_artist_worship or has_memory_worship):
            if worship_key in filtered_audio:
                filtered_audio[worship_key] *= 0.35

    # 1. Normalized base probability distribution (Audio + Local Context)
    base_raw: dict[str, float] = {}
    for g in ordered_genres:
        raw_val = filtered_audio.get(g, 0.0) * audio_weight + filtered_context.get(g, 0.0)
        base_raw[g] = max(0.0, float(raw_val))

    base_total = sum(base_raw.values())
    if base_total > 0.0:
        base_probs = {g: val / base_total for g, val in base_raw.items()}
    else:
        uniform = 1.0 / len(ordered_genres)
        base_probs = {g: uniform for g in ordered_genres}

    blended: dict[str, float] = {}
    for g in ordered_genres:
        if g in memory_scores:
            alpha, sim_strength = memory_scores[g]
            blended[g] = (1.0 - alpha) * base_probs[g] + alpha * sim_strength
        else:
            blended[g] = base_probs[g]

    # 3. Bounded Individual Artist Affinity prior
    for g, boost in filtered_artist.items():
        clamped = min(MAX_ARTIST_AFFINITY_BOOST, max(0.0, float(boost)))
        blended[g] = blended.get(g, 0.0) + clamped

    total = sum(blended.values()) or 1.0
    normalized = {g: val / total for g, val in blended.items()}
    best_genre, best_prob = max(normalized.items(), key=lambda kv: kv[1])
    confidence = round(min(0.99, max(0.15, float(best_prob))), 3)
    return best_genre, confidence, normalized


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


def _get_clap_text_features_for_genres(
    bundle: tuple[Any, Any, Any, str],
    candidate_genres: list[str],
) -> Any:
    """
    Assemble a [len(candidate_genres), D] normalized CLAP text embedding matrix.
    Uses precomputed embeddings for the 15 curated genres and lazily computes + caches
    embeddings for any custom user-typed genre names.
    Must be called while holding `_clap_lock`.
    """
    import torch

    model, processor, curated_text_feats, device = bundle
    curated_idx = {g.lower(): i for i, g in enumerate(CURATED_GENRES)}

    rows: list[Any] = []
    missing_custom: list[str] = []
    for g in candidate_genres:
        low = g.lower()
        if low not in curated_idx and low not in _clap_custom_text_cache:
            missing_custom.append(g)

    if missing_custom:
        prompts: list[str] = []
        for custom in missing_custom:
            prompts.extend([
                f"{custom} music song",
                f"{custom} musical style and mood",
            ])
        with torch.no_grad():
            text_inputs = processor(text=prompts, return_tensors="pt", padding=True)
            text_inputs = {k: v.to(device) for k, v in text_inputs.items()}
            text_out = model.get_text_features(**text_inputs)
            custom_feats = text_out.pooler_output if hasattr(text_out, "pooler_output") else text_out
            custom_feats = custom_feats / (custom_feats.norm(dim=-1, keepdim=True) + 1e-8)
            custom_feats = custom_feats.view(len(missing_custom), 2, -1).mean(dim=1)
            custom_feats = custom_feats / (custom_feats.norm(dim=-1, keepdim=True) + 1e-8)
            for idx, custom in enumerate(missing_custom):
                _clap_custom_text_cache[custom.lower()] = custom_feats[idx].detach()

    for g in candidate_genres:
        low = g.lower()
        if low in curated_idx:
            rows.append(curated_text_feats[curated_idx[low]])
        else:
            rows.append(_clap_custom_text_cache[low])

    return torch.stack(rows, dim=0)


def _extract_clap_audio_embedding(audio_path: Path) -> Optional[tuple[Any, str]]:
    """Decode audio and extract a unit-normalized 1-D float32 CLAP audio embedding."""
    bundle = _get_clap_bundle()
    if bundle is None:
        return None

    wav = _extract_middle_clip_pcm(audio_path, sample_rate=48000, clip_sec=32.0)
    if wav is None:
        return None

    import numpy as np
    import torch

    model, processor, _, device = bundle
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
            vec = audio_feats.squeeze(0).detach().cpu().numpy().astype(np.float32)

    norm = float(np.linalg.norm(vec))
    if norm < 1e-8:
        return None
    return vec / norm, device


def _score_clap_embedding(
    audio_embedding: Any,
    candidate_genres: list[str],
) -> Optional[tuple[dict[str, float], str]]:
    """Score a unit-normalized CLAP audio embedding against curated + custom text prompts."""
    bundle = _get_clap_bundle()
    if bundle is None:
        return None

    import numpy as np
    import torch

    _, _, _, device = bundle
    vec = np.asarray(audio_embedding, dtype=np.float32).reshape(-1)
    with _clap_lock:
        with torch.no_grad():
            text_matrix = _get_clap_text_features_for_genres(bundle, candidate_genres)
            audio_tensor = torch.from_numpy(vec).to(device=device, dtype=text_matrix.dtype).unsqueeze(0)
            audio_tensor = audio_tensor / (audio_tensor.norm(dim=-1, keepdim=True) + 1e-8)
            sims = (audio_tensor @ text_matrix.T).squeeze(0) * 12.0
            probs = torch.softmax(sims, dim=-1).detach().cpu().tolist()

    scores = {genre: float(prob) for genre, prob in zip(candidate_genres, probs)}
    return scores, f"CLAP ({CLAP_MODEL_ID}, {device})"


def _classify_audio_clap(
    audio_path: Path,
    *,
    candidate_genres: Optional[list[str]] = None,
    cached_embedding: Optional[Any] = None,
) -> Optional[tuple[dict[str, float], Any, str]]:
    """
    Run zero-shot CLAP over a cached or freshly extracted audio embedding and return
    `(scores_by_genre, unit_audio_embedding, engine_label)`.
    """
    genres = candidate_genres if candidate_genres else list(CURATED_GENRES)
    vec = cached_embedding
    if vec is None:
        extracted = _extract_clap_audio_embedding(audio_path)
        if extracted is None:
            return None
        vec, _ = extracted

    scored = _score_clap_embedding(vec, genres)
    if scored is None:
        return None
    scores, engine_label = scored
    return scores, vec, engine_label


def _extract_librosa_embedding_and_scores(
    audio_path: Path,
    *,
    candidate_genres: Optional[list[str]] = None,
    bpm_hint: Optional[float] = None,
    estimated_key: Optional[str] = None,
) -> tuple[dict[str, float], Optional[Any], str]:
    """
    Lightweight 100% offline librosa acoustic feature classifier + 16-D normalized
    fallback feature vector for Few-Shot Audio Embedding Memory compatibility.
    """
    import librosa
    import numpy as np

    genres = candidate_genres if candidate_genres else list(CURATED_GENRES)
    scores = {g: 0.04 for g in genres}
    wav = _extract_middle_clip_pcm(audio_path, sample_rate=22050, clip_sec=30.0)
    if wav is None or wav.size < 4096:
        if "Pop" in scores:
            scores["Pop"] += 0.20
        total = sum(scores.values()) or 1.0
        return {k: v / total for k, v in scores.items()}, None, "Offline Heuristic Fallback"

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
    bandwidth = float(np.mean(librosa.feature.spectral_bandwidth(y=wav, sr=sr)))
    rolloff = float(np.mean(librosa.feature.spectral_rolloff(y=wav, sr=sr)))
    zcr = float(np.mean(librosa.feature.zero_crossing_rate(y=wav)))
    y_harm, y_perc = librosa.effects.hpss(wav)
    harm_ratio = float(np.mean(np.abs(y_harm)) / (np.mean(np.abs(y_harm)) + np.mean(np.abs(y_perc)) + 1e-7))
    mfcc = librosa.feature.mfcc(y=wav, sr=sr, n_mfcc=9)
    mfcc_means = np.mean(mfcc, axis=1).astype(np.float32)

    # Compact deterministic 16-D acoustic signature vector for cosine similarity memory
    feat_vec = np.concatenate([
        np.array(
            [
                min(2.0, tempo_val / 140.0),
                min(2.0, rms * 5.0),
                min(2.0, centroid / 3000.0),
                min(2.0, bandwidth / 2500.0),
                min(2.0, rolloff / 6000.0),
                min(2.0, zcr * 5.0),
                harm_ratio,
            ],
            dtype=np.float32,
        ),
        np.clip(mfcc_means / 100.0, -3.0, 3.0),
    ])
    feat_norm = float(np.linalg.norm(feat_vec))
    embedding = (feat_vec / feat_norm) if feat_norm >= 1e-8 else None

    is_minor = bool(estimated_key and "minor" in estimated_key.lower())

    def _add(name: str, delta: float) -> None:
        if name in scores:
            scores[name] += delta

    # Tempo & acoustic mapping
    if tempo_val < 86:
        _add("Heartbreak / Sad", 0.24 if is_minor else 0.14)
        _add("Romantic / Chill", 0.22 if not is_minor else 0.12)
        _add("R&B / Soul", 0.16)
        _add("Acoustic / Folk", 0.12 if harm_ratio > 0.65 else 0.04)
    elif tempo_val < 112:
        _add("R&B / Soul", 0.18)
        _add("Pop", 0.18)
        _add("Romantic / Chill", 0.14)
        _add("Jazz / Neo-Soul", 0.12 if harm_ratio > 0.58 else 0.05)
        _add("Indie / Alternative", 0.11)
    elif tempo_val < 132:
        _add("Pop", 0.22)
        _add("Upbeat / Energetic", 0.18)
        _add("Rock", 0.16 if centroid > 2400 and rms > 0.12 else 0.07)
        _add("Electronic / Lo-Fi", 0.12 if harm_ratio < 0.56 else 0.05)
    else:
        _add("Upbeat / Energetic", 0.26)
        _add("Rock", 0.20 if centroid > 2300 else 0.08)
        _add("Electronic / Lo-Fi", 0.16)
        _add("Hip-Hop / Rap", 0.14 if harm_ratio < 0.50 else 0.04)

    if harm_ratio > 0.78 and centroid < 1850:
        _add("Classical / Instrumental", 0.20)
        _add("Acoustic / Folk", 0.14)
    if zcr > 0.11 and rms > 0.14:
        _add("Rock", 0.14)

    total = sum(scores.values()) or 1.0
    return {k: v / total for k, v in scores.items()}, embedding, "librosa Offline Acoustic Classifier"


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

    # 4. R&B / Soul artist cues (also check title for "Artist - Song" YouTube uploads)
    if any(rnb_art in artist_low or rnb_art in title.lower() for rnb_art in _RNB_ARTISTS):
        boosts["R&B / Soul"] += 0.24

    # Live open-mic / acoustic cover cues
    if any(w in meta_blob for w in ("open mic", "오픈마이크", "acoustic cover", "unplugged", "cover by")):
        boosts["Acoustic / Folk"] += 0.14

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


def _load_manual_learning_memory(
    conn: sqlite3.Connection,
    *,
    exclude_track_id: str,
    active_genres: Optional[list[str]] = None,
) -> tuple[dict[str, list[tuple[str, Any]]], list[tuple[str, str]], list[str]]:
    """
    Load the user's manual genre corrections from SQLite (excluding `exclude_track_id`):
    - `embeddings_by_model_and_genre`: `{embedding_model: [(canonical_genre, vec), ...]}`
    - `manual_artist_rows`: `[(raw_artist, canonical_genre), ...]`
    - `custom_genres`: ordered list of non-curated custom genre names

    When `active_genres` is provided, only manual corrections belonging to currently
    active `user_genres` are returned (and mapped to their exact active casing).
    """
    active_lookup = (
        {g.strip().lower(): g.strip() for g in active_genres if g and g.strip()}
        if active_genres
        else None
    )

    rows = conn.execute(
        """
        SELECT artist, genre, audio_embedding, embedding_model
        FROM tracks
        WHERE genre_source = 'manual'
          AND genre IS NOT NULL
          AND TRIM(genre) != ''
          AND id != ?
        ORDER BY created_at DESC
        """,
        (exclude_track_id,),
    ).fetchall()

    by_model: dict[str, list[tuple[str, Any]]] = {}
    artist_rows: list[tuple[str, str]] = []
    custom_genres: list[str] = []
    seen_custom_low: set[str] = set()

    for row in rows:
        raw_name = (row["genre"] or "").strip()
        if not raw_name:
            continue
        if active_lookup is not None:
            canon = active_lookup.get(raw_name.lower())
            if not canon:
                continue
        else:
            canon = canonicalize_genre_name(raw_name)
            if not canon:
                continue
        low = canon.lower()
        if low not in _CURATED_GENRE_LOOKUP and low not in seen_custom_low:
            seen_custom_low.add(low)
            custom_genres.append(canon)

        artist_rows.append((str(row["artist"] or ""), canon))

        emb_model = (row["embedding_model"] or "").strip()
        if emb_model and row["audio_embedding"]:
            vec = decode_embedding(row["audio_embedding"])
            if vec is not None:
                by_model.setdefault(emb_model, []).append((canon, vec))

    return by_model, artist_rows, custom_genres


def ensure_track_embedding(track_id: str) -> Optional[str]:
    """
    Extract and persist a track's audio embedding (`tracks.audio_embedding` + `embedding_model`)
    if missing, without altering `genre`, `genre_confidence`, or `genre_source`.
    Returns the `embedding_model` name saved or already present, or `None` if extraction failed.
    """
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT id, file_path, bpm, audio_embedding, embedding_model
            FROM tracks
            WHERE id = ?
            """,
            (track_id,),
        ).fetchone()
    if row is None:
        return None

    existing_model = (row["embedding_model"] or "").strip()
    if row["audio_embedding"] and existing_model:
        if decode_embedding(row["audio_embedding"]) is not None:
            return existing_model

    audio_path = resolve_storage_path(row["file_path"])
    if not audio_path.exists():
        return None

    # Prefer CLAP embedding; fall back cleanly to librosa feature vector
    clap_extracted = _extract_clap_audio_embedding(audio_path)
    if clap_extracted is not None:
        vec, _ = clap_extracted
        _save_track_embedding(track_id, vec, CLAP_MODEL_ID)
        return CLAP_MODEL_ID

    _, fallback_vec, _ = _extract_librosa_embedding_and_scores(
        audio_path,
        bpm_hint=row["bpm"],
    )
    if fallback_vec is not None:
        _save_track_embedding(track_id, fallback_vec, LIBROSA_EMBEDDING_MODEL)
        return LIBROSA_EMBEDDING_MODEL
    return None


def ensure_track_embedding_background(track_id: str) -> None:
    """Non-blocking background helper invoked after a manual genre edit in PATCH /api/tracks/{id}."""
    try:
        model_used = ensure_track_embedding(track_id)
        if model_used:
            logger.info("Cached %s audio embedding for manually tagged track=%s", model_used, track_id)
    except Exception as exc:
        logger.warning("Background embedding extraction skipped for track=%s: %s", track_id, exc)


def classify_track_genre(
    track_id: str,
    *,
    force: bool = False,
    protect_manual: bool = False,
) -> dict[str, Any]:
    """
    Classify a single track using Zero-Shot CLAP (or librosa fallback) + local metadata
    context + Few-Shot Audio Embedding Memory + Individual Artist Affinity, persisting
    `genre`, `genre_confidence`, `genre_source`, `audio_embedding`, and `embedding_model`.

    - When `protect_manual=True` (used by all batch classification & AI re-classification
      jobs), tracks with `genre_source == 'manual'` are NEVER overwritten.
    - When `protect_manual=False` and `force=False`, manual tracks are also preserved.
    """
    global _last_engine_used

    with db_session() as conn:
        row = conn.execute(
            """
            SELECT id, title, artist, album, file_path, bpm, detected_language,
                   genre, genre_confidence, genre_source, audio_embedding, embedding_model
            FROM tracks
            WHERE id = ?
            """,
            (track_id,),
        ).fetchone()
        if row is None:
            raise ValueError(f"Track '{track_id}' not found.")

        if row["genre_source"] == "manual" and row["genre"] and (protect_manual or not force):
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

        candidate_genres = get_active_user_genres(conn)
        manual_by_model, manual_artist_rows, _ = _load_manual_learning_memory(
            conn,
            exclude_track_id=track_id,
            active_genres=candidate_genres,
        )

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

    # Reuse cached audio embedding if it already matches CLAP (avoids audio re-decode)
    cached_model = (row["embedding_model"] or "").strip()
    cached_clap_vec = (
        decode_embedding(row["audio_embedding"])
        if cached_model == CLAP_MODEL_ID and row["audio_embedding"]
        else None
    )

    # 1. Audio classification + embedding extraction (CLAP primary -> librosa fallback)
    target_embedding: Optional[Any] = None
    active_embedding_model: Optional[str] = None
    embedding_needs_save = False

    clap_result = _classify_audio_clap(
        audio_path,
        candidate_genres=candidate_genres,
        cached_embedding=cached_clap_vec,
    )
    if clap_result is not None:
        audio_scores, target_embedding, engine_label = clap_result
        audio_weight = 0.72
        active_embedding_model = CLAP_MODEL_ID
        embedding_needs_save = cached_clap_vec is None
    else:
        cached_librosa_vec = (
            decode_embedding(row["audio_embedding"])
            if cached_model == LIBROSA_EMBEDDING_MODEL and row["audio_embedding"]
            else None
        )
        audio_scores, fallback_vec, engine_label = _extract_librosa_embedding_and_scores(
            audio_path,
            candidate_genres=candidate_genres,
            bpm_hint=bpm,
            estimated_key=estimated_key,
        )
        audio_weight = 0.55
        active_embedding_model = LIBROSA_EMBEDDING_MODEL
        target_embedding = fallback_vec if fallback_vec is not None else cached_librosa_vec
        embedding_needs_save = target_embedding is not None and cached_librosa_vec is None

    _last_engine_used = engine_label

    # 2. Local metadata/lyrics context boosts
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

    # 3. Group matching manual embeddings for the active embedding model
    manual_embeddings_by_genre: dict[str, list[Any]] = {}
    if active_embedding_model and active_embedding_model in manual_by_model:
        for genre_label, vec in manual_by_model[active_embedding_model]:
            manual_embeddings_by_genre.setdefault(genre_label, []).append(vec)

    # 4. Individual Artist Affinity prior (using split_artists)
    artist_boosts = compute_artist_affinity_boosts(
        row["artist"] or "",
        manual_artist_rows,
    )

    # 5. Adaptive hybrid blend (Zero-Shot + Context + Few-Shot Memory + Artist Affinity)
    best_genre, confidence, _ = blend_adaptive_genre_scores(
        candidate_genres=candidate_genres,
        audio_scores=audio_scores,
        audio_weight=audio_weight,
        context_boosts=context_boosts,
        target_embedding=target_embedding,
        manual_embeddings_by_genre=manual_embeddings_by_genre,
        artist_boosts=artist_boosts,
    )

    embedding_blob: Optional[sqlite3.Binary] = None
    if embedding_needs_save and target_embedding is not None and active_embedding_model:
        try:
            embedding_blob = sqlite3.Binary(encode_embedding(target_embedding))
        except Exception as exc:
            logger.warning("Skipping invalid audio embedding for track=%s: %s", track_id, exc)
            embedding_blob = None

    with db_session() as conn:
        # Double-check manual guard right before write to prevent race conditions
        cur = conn.execute("SELECT genre_source, genre FROM tracks WHERE id = ?", (track_id,)).fetchone()
        if cur is not None and cur["genre_source"] == "manual" and cur["genre"] and (protect_manual or not force):
            if embedding_blob is not None and active_embedding_model:
                conn.execute(
                    "UPDATE tracks SET audio_embedding = ?, embedding_model = ? WHERE id = ?",
                    (embedding_blob, active_embedding_model, track_id),
                )
            return {
                "track_id": track_id,
                "genre": cur["genre"],
                "confidence": 1.0,
                "source": "manual",
                "engine": "manual (preserved)",
            }

        if embedding_blob is not None and active_embedding_model:
            conn.execute(
                """
                UPDATE tracks
                SET genre = ?, genre_confidence = ?, genre_source = 'ai',
                    audio_embedding = ?, embedding_model = ?
                WHERE id = ?
                """,
                (best_genre, confidence, embedding_blob, active_embedding_model, track_id),
            )
        else:
            conn.execute(
                """
                UPDATE tracks
                SET genre = ?, genre_confidence = ?, genre_source = 'ai'
                WHERE id = ?
                """,
                (best_genre, confidence, track_id),
            )

    learned_tag = ""
    if manual_embeddings_by_genre or artist_boosts:
        learned_tag = f", mem_genres={len(manual_embeddings_by_genre)}, artist_prior={len(artist_boosts)}"

    logger.info(
        "Classified track '%s' -> '%s' (conf=%.2f, engine=%s%s)",
        row["title"],
        best_genre,
        confidence,
        engine_label,
        learned_tag,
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
        classify_track_genre(track_id, force=False, protect_manual=True)
    except Exception as exc:
        logger.warning("Background auto-genre classification skipped for track=%s: %s", track_id, exc)


def run_library_genre_classification_job(job_id: str, *, force: bool = False) -> None:
    """
    Background worker job classifying library tracks using adaptive Few-Shot Memory +
    Artist Affinity:
    - `force=False`: classifies only untagged non-manual tracks.
    - `force=True` (Re-classify AI mode): re-classifies all non-manual tracks using the
      user's latest manual corrections while STRICTLY locking `genre_source == 'manual'`.
    """
    try:
        with db_session() as conn:
            manual_missing_rows = conn.execute(
                """
                SELECT id, title FROM tracks
                WHERE genre_source = 'manual'
                  AND genre IS NOT NULL
                  AND TRIM(genre) != ''
                  AND (audio_embedding IS NULL OR embedding_model IS NULL)
                """
            ).fetchall()

            if force:
                rows = conn.execute(
                    """
                    SELECT id, title FROM tracks
                    WHERE COALESCE(genre_source, '') != 'manual'
                    ORDER BY created_at DESC
                    """
                ).fetchall()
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
            # Still ensure any manual tracks missing embeddings get cached for future imports
            for mrow in manual_missing_rows:
                try:
                    ensure_track_embedding(mrow["id"])
                except Exception as exc:
                    logger.warning("Manual embedding backfill failed for track=%s: %s", mrow["id"], exc)
            update_job(
                job_id,
                status="completed",
                progress=100,
                message=(
                    "No AI-tagged tracks to re-classify (manual genres remain locked)."
                    if force
                    else "All tracks already have genres assigned."
                ),
            )
            return

        if manual_missing_rows:
            update_job(
                job_id,
                status="processing",
                progress=3,
                message=f"Indexing {len(manual_missing_rows)} manual correction(s) into offline memory...",
            )
            for mrow in manual_missing_rows:
                try:
                    ensure_track_embedding(mrow["id"])
                except Exception as exc:
                    logger.warning("Manual embedding backfill failed for track=%s: %s", mrow["id"], exc)

        action_label = "Re-classifying" if force else "Classifying"
        update_job(
            job_id,
            status="processing",
            progress=6,
            message=f"{action_label} {total} track(s) offline...",
        )

        classified_count = 0
        failed_count = 0
        for idx, row in enumerate(rows, start=1):
            from app.services.job_queue import check_job_canceled

            check_job_canceled(job_id)
            pct = 6 + int((idx - 1) / max(1, total) * 89)
            update_job(
                job_id,
                status="processing",
                progress=pct,
                message=f"{action_label} {idx}/{total}: {row['title']}...",
                track_id=row["id"],
            )
            try:
                classify_track_genre(row["id"], force=force, protect_manual=True)
                classified_count += 1
            except Exception as exc:
                failed_count += 1
                logger.warning("Genre classification failed for track=%s: %s", row["id"], exc)

        verb = "Re-classified" if force else "Classified"
        summary = f"{verb} {classified_count} track(s) ({get_last_genre_engine()})."
        if failed_count > 0:
            summary += f" {failed_count} skipped."
        update_job(
            job_id,
            status="completed",
            progress=100,
            message=summary,
        )
    except Exception as exc:
        from app.services.job_queue import JobCanceledError

        if isinstance(exc, JobCanceledError):
            raise
        logger.exception("Library genre classification job failed: %s", exc)
        update_job(
            job_id,
            status="failed",
            message=f"Auto-genre classification failed: {exc}",
            error_message=f"Auto-genre classification failed: {exc}",
        )
