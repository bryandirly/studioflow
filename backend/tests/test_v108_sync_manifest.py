"""Unit & integration tests for StudioFlow v1.0.8 LAN ping, granular manifest hashes, and full beat-grid sync."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient


class TestV108SyncManifestAndPing(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = Path(tempfile.mkdtemp(prefix="sf_v108_sync_test_"))
        self._old_data_dir = os.environ.get("STUDIOFLOW_DATA_DIR")
        os.environ["STUDIOFLOW_DATA_DIR"] = str(self.tmpdir)

        # Reload config/db modules bound to fresh temp dir
        import importlib
        import app.config as cfg_mod
        import app.database as db_mod
        import app.services.sync_service as sync_svc
        import app.routers.sync as sync_rtr
        import app.main as main_mod

        importlib.reload(cfg_mod)
        importlib.reload(db_mod)
        importlib.reload(sync_svc)
        importlib.reload(sync_rtr)
        importlib.reload(main_mod)

        db_mod.init_db()
        self.db_mod = db_mod
        self.sync_svc = sync_svc
        self.client = TestClient(main_mod.app)

        # Seed one audio file + track + lyrics + dual-mode chord analyses + playlist
        audio_dir = self.tmpdir / "audio"
        audio_dir.mkdir(parents=True, exist_ok=True)
        self.audio_bytes = b"ID3\x03\x00\x00\x00\x00\x00\x00" + (b"\xAA\x55" * 4096)
        audio_file = audio_dir / "track1.mp3"
        audio_file.write_bytes(self.audio_bytes)

        with db_mod.db_session() as conn:
            conn.execute(
                """
                INSERT INTO tracks (
                    id, title, artist, album, duration_sec, file_path,
                    source_type, bpm, time_signature, is_liked, genre, active_chord_mode, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                """,
                (
                    "trk-1",
                    "Test Anthem",
                    "Artist A, Artist B",
                    "Studio Album",
                    180.0,
                    "audio/track1.mp3",
                    "upload",
                    120.0,
                    "4/4",
                    1,
                    "Pop",
                    "normal",
                ),
            )
            conn.execute(
                """
                INSERT INTO track_lyrics (
                    track_id, synced_lyrics, plain_lyrics, segments_json,
                    lyrics_source, lyrics_offset_ms, detected_language, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
                """,
                (
                    "trk-1",
                    "[00:01.00]Hello world\n",
                    "Hello world",
                    json.dumps(
                        [
                            {
                                "start_time": 1.0,
                                "end_time": 3.0,
                                "text": "Hello world",
                                "romanized": None,
                            }
                        ]
                    ),
                    "ai",
                    0,
                    "en",
                ),
            )
            conn.execute(
                """
                INSERT INTO track_chord_analyses (
                    track_id, mode, bpm, time_signature, estimated_key,
                    key_segments_json, beats_json, downbeats_json, chords_json,
                    chord_engine, beat_engine, analysis_status, analyzed_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', datetime('now'))
                """,
                (
                    "trk-1",
                    "normal",
                    120.0,
                    "4/4",
                    "C Major",
                    json.dumps(
                        [
                            {
                                "start_time": 0.0,
                                "end_time": 180.0,
                                "start_bar": 1,
                                "end_bar": 2,
                                "key": "C Major",
                                "confidence": 0.95,
                            }
                        ]
                    ),
                    json.dumps([0.5, 1.0, 1.5, 2.0]),
                    json.dumps([0.5]),
                    json.dumps(
                        [
                            {"bar": 1, "beat": 1, "start_time": 0.5, "end_time": 1.0, "chord": "C"},
                            {"bar": 1, "beat": 2, "start_time": 1.0, "end_time": 1.5, "chord": "G"},
                            {"bar": 1, "beat": 3, "start_time": 1.5, "end_time": 2.0, "chord": "Am"},
                            {"bar": 1, "beat": 4, "start_time": 2.0, "end_time": 2.5, "chord": "F"},
                        ]
                    ),
                    "btc_large_voca",
                    "beat_this",
                ),
            )
            conn.execute(
                "INSERT INTO playlists (id, name, description, created_at, updated_at) VALUES (?, ?, ?, datetime('now'), datetime('now'))",
                ("pl-1", "Live Set", "Test playlist"),
            )
            conn.execute(
                "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, 0, datetime('now'))",
                ("pl-1", "trk-1"),
            )

        cfg = sync_svc.get_or_create_sync_config()
        self.token = cfg["sync_token"]

    def tearDown(self) -> None:
        if self._old_data_dir is None:
            os.environ.pop("STUDIOFLOW_DATA_DIR", None)
        else:
            os.environ["STUDIOFLOW_DATA_DIR"] = self._old_data_dir
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def test_ping_manifest_hashes_beats_and_zero_compression(self) -> None:
        # 1. Lightweight /api/sync/ping works without exposing library data
        ping = self.client.get("/api/sync/ping")
        self.assertEqual(ping.status_code, 200)
        ping_data = ping.json()
        self.assertTrue(ping_data["ok"])
        self.assertEqual(ping_data["app"], "StudioFlow")

        # 2. Full hash-annotated manifest with beats & downbeats
        headers = {"Authorization": f"Bearer {self.token}"}
        m1 = self.client.get("/api/sync/manifest", headers=headers)
        self.assertEqual(m1.status_code, 200)
        d1 = m1.json()
        self.assertEqual(len(d1["tracks"]), 1)
        t1 = d1["tracks"][0]
        self.assertEqual(t1["audio_size"], len(self.audio_bytes))
        self.assertEqual(t1["audio_size_bytes"], len(self.audio_bytes))
        self.assertIsNotNone(t1["lyrics_hash"])
        self.assertIsNotNone(t1["chords_hash"])
        self.assertIsNotNone(t1["metadata_hash"])
        self.assertEqual(t1["analyses"]["normal"]["beats"], [0.5, 1.0, 1.5, 2.0])
        self.assertEqual(t1["analyses"]["normal"]["downbeats"], [0.5])
        self.assertIsNotNone(d1["playlists"][0]["playlist_hash"])

        # 3. Updating ONLY chords changes ONLY chords_hash
        with self.db_mod.db_session() as conn:
            conn.execute(
                "UPDATE track_chord_analyses SET estimated_key = 'D Major' WHERE track_id = 'trk-1' AND mode = 'normal'"
            )
        t2 = self.client.get("/api/sync/manifest", headers=headers).json()["tracks"][0]
        self.assertNotEqual(t2["chords_hash"], t1["chords_hash"])
        self.assertEqual(t2["lyrics_hash"], t1["lyrics_hash"])
        self.assertEqual(t2["metadata_hash"], t1["metadata_hash"])

        # 4. Updating ONLY lyrics changes ONLY lyrics_hash
        with self.db_mod.db_session() as conn:
            conn.execute(
                "UPDATE track_lyrics SET plain_lyrics = 'Updated lyrics line' WHERE track_id = 'trk-1'"
            )
        t3 = self.client.get("/api/sync/manifest", headers=headers).json()["tracks"][0]
        self.assertNotEqual(t3["lyrics_hash"], t2["lyrics_hash"])
        self.assertEqual(t3["chords_hash"], t2["chords_hash"])
        self.assertEqual(t3["metadata_hash"], t2["metadata_hash"])

        # 5. Bit-identical uncompressed audio download
        audio_res = self.client.get("/api/sync/tracks/trk-1/audio", headers=headers)
        self.assertEqual(audio_res.status_code, 200)
        self.assertEqual(
            hashlib.sha256(audio_res.content).hexdigest(),
            hashlib.sha256(self.audio_bytes).hexdigest(),
        )


if __name__ == "__main__":
    unittest.main()
