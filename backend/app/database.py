from contextlib import contextmanager
from datetime import datetime, timezone
import json
import sqlite3
from typing import Iterator
import uuid

from app.config import DB_PATH, ensure_storage_dirs, normalize_portable_storage_path


def get_connection() -> sqlite3.Connection:
    """Open a configured SQLite connection with foreign keys, busy timeout, and perf PRAGMAs."""
    conn = sqlite3.connect(str(DB_PATH), timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 10000;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA temp_store = MEMORY;")
    conn.execute("PRAGMA cache_size = -16000;")
    return conn


@contextmanager
def db_session() -> Iterator[sqlite3.Connection]:
    """Provide a transactional SQLite session context manager."""
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """Initialize SQLite tables, WAL mode, safe migrations, and indexes idempotently."""
    ensure_storage_dirs()
    with db_session() as conn:
        try:
            conn.execute("PRAGMA journal_mode = WAL;")
        except sqlite3.DatabaseError:
            pass
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS tracks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                artist TEXT NOT NULL DEFAULT 'Unknown Artist',
                album TEXT NOT NULL DEFAULT 'Unknown Album',
                duration_sec REAL NOT NULL DEFAULT 0.0,
                file_path TEXT NOT NULL,
                cover_path TEXT,
                source_type TEXT NOT NULL DEFAULT 'upload',
                source_url TEXT,
                bpm REAL,
                time_signature TEXT,
                detected_language TEXT,
                is_liked INTEGER NOT NULL DEFAULT 0,
                liked_at TEXT,
                genre TEXT,
                genre_confidence REAL,
                genre_source TEXT,
                audio_embedding BLOB,
                embedding_model TEXT,
                active_chord_mode TEXT NOT NULL DEFAULT 'normal',
                title_manual INTEGER NOT NULL DEFAULT 0,
                content_hash TEXT,
                canonical_key TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS playlists (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                cover_path TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT
            );

            CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id TEXT NOT NULL,
                track_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                added_at TEXT,
                PRIMARY KEY (playlist_id, track_id),
                FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_playlist_tracks_order
                ON playlist_tracks (playlist_id, position);

            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                track_id TEXT,
                job_type TEXT NOT NULL,
                status TEXT NOT NULL,
                progress INTEGER NOT NULL DEFAULT 0,
                message TEXT,
                task_label TEXT,
                target_title TEXT,
                payload_json TEXT,
                error_message TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE SET NULL
            );

            CREATE INDEX IF NOT EXISTS idx_jobs_created_at
                ON jobs (created_at DESC);

            CREATE TABLE IF NOT EXISTS track_lyrics (
                track_id TEXT PRIMARY KEY,
                synced_lyrics TEXT,
                plain_lyrics TEXT,
                segments_json TEXT,
                lyrics_source TEXT NOT NULL DEFAULT 'online',
                lyrics_offset_ms INTEGER NOT NULL DEFAULT 0,
                detected_language TEXT,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS track_analysis (
                track_id TEXT PRIMARY KEY,
                bpm REAL,
                time_signature TEXT,
                estimated_key TEXT,
                key_segments_json TEXT NOT NULL DEFAULT '[]',
                beats_json TEXT NOT NULL DEFAULT '[]',
                downbeats_json TEXT NOT NULL DEFAULT '[]',
                chords_json TEXT NOT NULL DEFAULT '[]',
                chord_mode TEXT NOT NULL DEFAULT 'normal',
                chord_engine TEXT,
                beat_engine TEXT,
                analysis_status TEXT NOT NULL DEFAULT 'idle',
                analysis_error TEXT,
                analyzed_at TEXT,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS track_chord_analyses (
                track_id TEXT NOT NULL,
                mode TEXT NOT NULL CHECK (mode IN ('normal', 'detailed')),
                bpm REAL,
                time_signature TEXT,
                estimated_key TEXT,
                key_segments_json TEXT NOT NULL DEFAULT '[]',
                beats_json TEXT NOT NULL DEFAULT '[]',
                downbeats_json TEXT NOT NULL DEFAULT '[]',
                chords_json TEXT NOT NULL DEFAULT '[]',
                chord_engine TEXT,
                beat_engine TEXT,
                analysis_status TEXT NOT NULL DEFAULT 'idle',
                analysis_error TEXT,
                analyzed_at TEXT,
                PRIMARY KEY (track_id, mode),
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS track_stems (
                track_id TEXT PRIMARY KEY,
                model_name TEXT NOT NULL DEFAULT 'htdemucs_6s',
                separation_quality TEXT NOT NULL DEFAULT 'clean',
                pipeline_label TEXT,
                stems_json TEXT NOT NULL DEFAULT '{}',
                status TEXT NOT NULL DEFAULT 'idle',
                error TEXT,
                created_at TEXT,
                updated_at TEXT,
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS track_sheets (
                id TEXT PRIMARY KEY,
                track_id TEXT NOT NULL,
                instrument TEXT NOT NULL,
                musicxml_path TEXT NOT NULL,
                midi_path TEXT NOT NULL,
                engine TEXT NOT NULL,
                clef_layout TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(track_id, instrument),
                FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_track_sheets_track
                ON track_sheets (track_id);

            CREATE TABLE IF NOT EXISTS app_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS user_genres (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                is_curated INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_user_genres_sort
                ON user_genres (sort_order ASC, name ASC);

            CREATE TABLE IF NOT EXISTS sync_tombstones (
                entity_type TEXT NOT NULL,
                entity_id TEXT NOT NULL,
                deleted_at TEXT NOT NULL,
                PRIMARY KEY (entity_type, entity_id)
            );

            CREATE TRIGGER IF NOT EXISTS trg_tracks_sync_tombstone
            AFTER DELETE ON tracks
            BEGIN
                INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at)
                VALUES ('track', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                ON CONFLICT(entity_type, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at;
            END;

            CREATE TRIGGER IF NOT EXISTS trg_playlists_sync_tombstone
            AFTER DELETE ON playlists
            BEGIN
                INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at)
                VALUES ('playlist', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                ON CONFLICT(entity_type, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at;
            END;
            """
        )

        # Idempotent migration guards for existing SQLite databases
        tracks_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(tracks)").fetchall()
        }
        for col_name, col_ddl in (
            ("is_liked", "INTEGER NOT NULL DEFAULT 0"),
            ("liked_at", "TEXT"),
            ("genre", "TEXT"),
            ("genre_confidence", "REAL"),
            ("genre_source", "TEXT"),
            ("audio_embedding", "BLOB"),
            ("embedding_model", "TEXT"),
            ("active_chord_mode", "TEXT NOT NULL DEFAULT 'normal'"),
            ("title_manual", "INTEGER NOT NULL DEFAULT 0"),
            ("content_hash", "TEXT"),
            ("canonical_key", "TEXT"),
        ):
            if col_name not in tracks_cols:
                conn.execute(f"ALTER TABLE tracks ADD COLUMN {col_name} {col_ddl}")

        playlists_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(playlists)").fetchall()
        }
        if "description" not in playlists_cols:
            conn.execute("ALTER TABLE playlists ADD COLUMN description TEXT NOT NULL DEFAULT ''")
        if "cover_path" not in playlists_cols:
            conn.execute("ALTER TABLE playlists ADD COLUMN cover_path TEXT")
        if "updated_at" not in playlists_cols:
            conn.execute("ALTER TABLE playlists ADD COLUMN updated_at TEXT")
            conn.execute("UPDATE playlists SET updated_at = created_at WHERE updated_at IS NULL")

        pt_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(playlist_tracks)").fetchall()
        }
        if "added_at" not in pt_cols:
            conn.execute("ALTER TABLE playlist_tracks ADD COLUMN added_at TEXT")

        lyrics_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(track_lyrics)").fetchall()
        }
        if "synced_lyrics" not in lyrics_cols:
            conn.execute("ALTER TABLE track_lyrics ADD COLUMN synced_lyrics TEXT")
        if "plain_lyrics" not in lyrics_cols:
            conn.execute("ALTER TABLE track_lyrics ADD COLUMN plain_lyrics TEXT")
        if "lyrics_source" not in lyrics_cols:
            conn.execute(
                "ALTER TABLE track_lyrics ADD COLUMN lyrics_source TEXT NOT NULL DEFAULT 'online'"
            )
        if "lyrics_offset_ms" not in lyrics_cols:
            conn.execute(
                "ALTER TABLE track_lyrics ADD COLUMN lyrics_offset_ms INTEGER NOT NULL DEFAULT 0"
            )
        if "detected_language" not in lyrics_cols:
            conn.execute("ALTER TABLE track_lyrics ADD COLUMN detected_language TEXT")
        if "segments_json" not in lyrics_cols:
            conn.execute("ALTER TABLE track_lyrics ADD COLUMN segments_json TEXT")

        analysis_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(track_analysis)").fetchall()
        }
        for col_name, col_ddl in (
            ("bpm", "REAL"),
            ("time_signature", "TEXT"),
            ("estimated_key", "TEXT"),
            ("key_segments_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("beats_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("downbeats_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("chords_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("chord_mode", "TEXT NOT NULL DEFAULT 'normal'"),
            ("chord_engine", "TEXT"),
            ("beat_engine", "TEXT"),
            ("analysis_status", "TEXT NOT NULL DEFAULT 'idle'"),
            ("analysis_error", "TEXT"),
            ("analyzed_at", "TEXT"),
        ):
            if col_name not in analysis_cols:
                conn.execute(f"ALTER TABLE track_analysis ADD COLUMN {col_name} {col_ddl}")

        stems_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(track_stems)").fetchall()
        }
        if "separation_quality" not in stems_cols:
            conn.execute(
                "ALTER TABLE track_stems ADD COLUMN separation_quality TEXT NOT NULL DEFAULT 'fast'"
            )
        if "pipeline_label" not in stems_cols:
            conn.execute("ALTER TABLE track_stems ADD COLUMN pipeline_label TEXT")

        jobs_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(jobs)").fetchall()
        }
        for col_name, col_ddl in (
            ("task_label", "TEXT"),
            ("target_title", "TEXT"),
            ("payload_json", "TEXT"),
            ("error_message", "TEXT"),
        ):
            if col_name not in jobs_cols:
                conn.execute(f"ALTER TABLE jobs ADD COLUMN {col_name} {col_ddl}")

        # Non-destructive migration: copy existing single-mode `track_analysis` rows
        # into `track_chord_analyses` under their stored mode so zero tracks lose chords.
        legacy_rows = conn.execute(
            """
            SELECT track_id, bpm, time_signature, estimated_key, key_segments_json,
                   beats_json, downbeats_json, chords_json, chord_mode,
                   chord_engine, beat_engine, analysis_status, analysis_error, analyzed_at
            FROM track_analysis
            WHERE analysis_status != 'idle'
            """
        ).fetchall()
        for row in legacy_rows:
            mode = "detailed" if (row["chord_mode"] or "").strip().lower() == "detailed" else "normal"
            existing = conn.execute(
                "SELECT 1 FROM track_chord_analyses WHERE track_id = ? AND mode = ?",
                (row["track_id"], mode),
            ).fetchone()
            if existing is None:
                conn.execute(
                    """
                    INSERT INTO track_chord_analyses (
                        track_id, mode, bpm, time_signature, estimated_key, key_segments_json,
                        beats_json, downbeats_json, chords_json, chord_engine, beat_engine,
                        analysis_status, analysis_error, analyzed_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        row["track_id"],
                        mode,
                        row["bpm"],
                        row["time_signature"],
                        row["estimated_key"],
                        row["key_segments_json"] or "[]",
                        row["beats_json"] or "[]",
                        row["downbeats_json"] or "[]",
                        row["chords_json"] or "[]",
                        row["chord_engine"],
                        row["beat_engine"],
                        row["analysis_status"] or "idle",
                        row["analysis_error"],
                        row["analyzed_at"],
                    ),
                )
                if mode == "detailed" and row["analysis_status"] == "completed":
                    conn.execute(
                        "UPDATE tracks SET active_chord_mode = 'detailed' WHERE id = ? AND active_chord_mode = 'normal'",
                        (row["track_id"],),
                    )

        # Performance indexes for fast library filtering, playlist queries, and analysis lookups
        conn.executescript(
            """
            CREATE INDEX IF NOT EXISTS idx_tracks_artist
                ON tracks (artist);
            CREATE INDEX IF NOT EXISTS idx_tracks_genre
                ON tracks (genre);
            CREATE INDEX IF NOT EXISTS idx_tracks_genre_source
                ON tracks (genre_source);
            CREATE INDEX IF NOT EXISTS idx_tracks_is_liked
                ON tracks (is_liked);
            CREATE INDEX IF NOT EXISTS idx_tracks_content_hash
                ON tracks (content_hash);
            CREATE INDEX IF NOT EXISTS idx_tracks_canonical_key
                ON tracks (canonical_key);
            CREATE INDEX IF NOT EXISTS idx_track_chord_analyses_track_mode
                ON track_chord_analyses (track_id, mode);
            CREATE INDEX IF NOT EXISTS idx_track_stems_track
                ON track_stems (track_id);
            CREATE INDEX IF NOT EXISTS idx_track_sheets_track_instrument
                ON track_sheets (track_id, instrument);
            """
        )

        # Ensure all persisted file paths remain portable (relative to STUDIOFLOW_DATA_DIR)
        _migrate_portable_storage_paths(conn)

        # One-time non-destructive seeding of customizable active genre taxonomy
        _seed_user_genres_if_needed(conn)

        # One-time non-destructive v1.0.2 title normalization & canonical_key backfill
        _clean_existing_titles_once(conn)
        _backfill_canonical_keys(conn)


_DEFAULT_CURATED_GENRES: tuple[str, ...] = (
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


def _seed_user_genres_if_needed(conn: sqlite3.Connection) -> None:
    """
    Seed `user_genres` exactly once (tracked via `app_meta`) with the 15 curated genres
    plus any custom genres already assigned on existing tracks. Because seeding is guarded
    by `app_meta`, genres intentionally removed by the user will never reappear on restart.
    """
    seeded = conn.execute(
        "SELECT value FROM app_meta WHERE key = 'user_genres_seeded'"
    ).fetchone()
    if seeded is not None:
        return

    now_iso = datetime.now(timezone.utc).isoformat()
    curated_low = {g.lower() for g in _DEFAULT_CURATED_GENRES}

    for idx, name in enumerate(_DEFAULT_CURATED_GENRES):
        conn.execute(
            """
            INSERT OR IGNORE INTO user_genres (id, name, is_curated, sort_order, created_at)
            VALUES (?, ?, 1, ?, ?)
            """,
            (str(uuid.uuid4()), name, idx, now_iso),
        )

    # Preserve any custom genres already present on existing tracks
    existing_custom = conn.execute(
        """
        SELECT DISTINCT TRIM(genre) AS genre_name
        FROM tracks
        WHERE genre IS NOT NULL AND TRIM(genre) != ''
        ORDER BY LOWER(TRIM(genre)) ASC
        """
    ).fetchall()
    next_order = len(_DEFAULT_CURATED_GENRES)
    for row in existing_custom:
        name = str(row["genre_name"] or "").strip()
        if not name or name.lower() in curated_low:
            continue
        conn.execute(
            """
            INSERT OR IGNORE INTO user_genres (id, name, is_curated, sort_order, created_at)
            VALUES (?, ?, 0, ?, ?)
            """,
            (str(uuid.uuid4()), name, next_order, now_iso),
        )
        next_order += 1

    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('user_genres_seeded', '1')"
    )


def _clean_existing_titles_once(conn: sqlite3.Connection) -> None:
    """
    One-time idempotent v1.0.2 migration: strip noisy video tags, extract feat./ft.
    credits into `artist`, and remove redundant artist prefixes from existing
    non-manually-edited tracks without touching any audio files.
    """
    already = conn.execute(
        "SELECT value FROM app_meta WHERE key = 'titles_cleaned_v102'"
    ).fetchone()
    if already is not None:
        return

    from app.services.dedup_service import compute_canonical_key
    from app.services.title_cleaner import clean_track_metadata

    rows = conn.execute(
        "SELECT id, title, artist, title_manual FROM tracks"
    ).fetchall()
    for row in rows:
        if bool(row["title_manual"]):
            continue
        raw_title = str(row["title"] or "")
        raw_artist = str(row["artist"] or "Unknown Artist")
        new_title, new_artist = clean_track_metadata(raw_title, raw_artist)
        ckey = compute_canonical_key(new_title, new_artist)
        if new_title != raw_title or new_artist != raw_artist:
            conn.execute(
                "UPDATE tracks SET title = ?, artist = ?, canonical_key = ? WHERE id = ?",
                (new_title, new_artist, ckey, row["id"]),
            )
        else:
            conn.execute(
                "UPDATE tracks SET canonical_key = ? WHERE id = ? AND (canonical_key IS NULL OR canonical_key = '')",
                (ckey, row["id"]),
            )

    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('titles_cleaned_v102', '1')"
    )


def _backfill_canonical_keys(conn: sqlite3.Connection) -> None:
    """Ensure every track row has an indexed `canonical_key` for instant duplicate checks."""
    rows = conn.execute(
        "SELECT id, title, artist FROM tracks WHERE canonical_key IS NULL OR TRIM(canonical_key) = ''"
    ).fetchall()
    if not rows:
        return
    from app.services.dedup_service import compute_canonical_key

    for row in rows:
        ckey = compute_canonical_key(row["title"], row["artist"])
        conn.execute(
            "UPDATE tracks SET canonical_key = ? WHERE id = ?",
            (ckey, row["id"]),
        )


def _migrate_portable_storage_paths(conn: sqlite3.Connection) -> None:
    """
    Idempotently convert any legacy absolute paths stored in SQLite into clean POSIX
    paths relative to `STORAGE_DIR` so moving the library folder never breaks media links.
    """
    # 1. tracks.file_path & tracks.cover_path
    for row in conn.execute("SELECT id, file_path, cover_path FROM tracks").fetchall():
        new_fp = normalize_portable_storage_path(row["file_path"])
        new_cp = normalize_portable_storage_path(row["cover_path"]) if row["cover_path"] else None
        if (new_fp and new_fp != row["file_path"]) or (row["cover_path"] and new_cp != row["cover_path"]):
            conn.execute(
                "UPDATE tracks SET file_path = ?, cover_path = ? WHERE id = ?",
                (new_fp or row["file_path"], new_cp, row["id"]),
            )

    # 2. playlists.cover_path
    for row in conn.execute("SELECT id, cover_path FROM playlists WHERE cover_path IS NOT NULL").fetchall():
        new_cp = normalize_portable_storage_path(row["cover_path"])
        if new_cp and new_cp != row["cover_path"]:
            conn.execute("UPDATE playlists SET cover_path = ? WHERE id = ?", (new_cp, row["id"]))

    # 3. track_sheets.musicxml_path & midi_path
    for row in conn.execute("SELECT id, musicxml_path, midi_path FROM track_sheets").fetchall():
        new_xml = normalize_portable_storage_path(row["musicxml_path"])
        new_mid = normalize_portable_storage_path(row["midi_path"])
        if (new_xml and new_xml != row["musicxml_path"]) or (new_mid and new_mid != row["midi_path"]):
            conn.execute(
                "UPDATE track_sheets SET musicxml_path = ?, midi_path = ? WHERE id = ?",
                (new_xml or row["musicxml_path"], new_mid or row["midi_path"], row["id"]),
            )

    # 4. track_stems.stems_json (map of stem -> {path, bytes, ...} or raw path string)
    for row in conn.execute("SELECT track_id, stems_json FROM track_stems WHERE stems_json IS NOT NULL").fetchall():
        raw_json = row["stems_json"] or "{}"
        try:
            data = json.loads(raw_json)
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        changed = False
        for stem_name, val in list(data.items()):
            if isinstance(val, dict) and isinstance(val.get("path"), str):
                norm = normalize_portable_storage_path(val["path"])
                if norm and norm != val["path"]:
                    val["path"] = norm
                    changed = True
            elif isinstance(val, str):
                norm = normalize_portable_storage_path(val)
                if norm and norm != val:
                    data[stem_name] = norm
                    changed = True
        if changed:
            conn.execute(
                "UPDATE track_stems SET stems_json = ? WHERE track_id = ?",
                (json.dumps(data), row["track_id"]),
            )
