from contextlib import contextmanager
import sqlite3
from typing import Iterator

from app.config import DB_PATH, ensure_storage_dirs


def get_connection() -> sqlite3.Connection:
    """Open a configured SQLite connection with foreign keys and busy timeout."""
    conn = sqlite3.connect(str(DB_PATH), timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 10000;")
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
    """Initialize Phase 1 SQLite tables and indexes idempotently."""
    ensure_storage_dirs()
    with db_session() as conn:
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
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS playlists (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id TEXT NOT NULL,
                track_id TEXT NOT NULL,
                position INTEGER NOT NULL,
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
            """
        )

        # Idempotent migration guards for existing SQLite databases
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
