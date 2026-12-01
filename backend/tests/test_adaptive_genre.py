"""
Focused unit & integration tests for StudioFlow's adaptive offline AI Auto-Genre engine:
1. Compact normalized audio embedding storage & strict exclusion from public track payloads.
2. Few-Shot Audio Embedding Memory (Centroid + Top-3 NN) for both preset and custom genres.
3. Individual Artist Affinity via `split_artists()` on collaborative credits with strict cap.
4. Batch AI re-classification (`POST /api/library/classify-genres?force=true`) preserving
   all `genre_source == 'manual'` tracks untouched + `GET /api/genres` learning stats.
5. `librosa_fallback` embedding persistence & model-space isolation.
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from fastapi.testclient import TestClient

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import config, database
from app.main import app
from app.services import genre_service


def _unit_vec(dim: int, hot_indices: dict[int, float]) -> np.ndarray:
    vec = np.zeros(dim, dtype=np.float32)
    for idx, val in hot_indices.items():
        vec[idx] = float(val)
    norm = float(np.linalg.norm(vec))
    assert norm > 0
    return vec / norm


class AdaptiveGenreTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_root = Path(self._tmpdir.name)
        self.tmp_db = self.tmp_root / "test_studioflow.db"
        self.tmp_audio = self.tmp_root / "audio"
        self.tmp_audio.mkdir(parents=True, exist_ok=True)

        self._patches = [
            patch.object(config, "STORAGE_DIR", self.tmp_root),
            patch.object(config, "AUDIO_DIR", self.tmp_audio),
            patch.object(config, "DB_PATH", self.tmp_db),
            patch.object(database, "DB_PATH", self.tmp_db),
            patch.object(database, "ensure_storage_dirs", lambda: None),
            patch.object(genre_service, "resolve_storage_path", lambda rel: self.tmp_root / rel),
        ]
        for p in self._patches:
            p.start()

        database.init_db()
        self.client = TestClient(app)

    def tearDown(self) -> None:
        for p in reversed(self._patches):
            p.stop()
        self._tmpdir.cleanup()

    def _insert_track(
        self,
        track_id: str,
        *,
        title: str = "Test Song",
        artist: str = "Test Artist",
        album: str = "Test Album",
        genre: str | None = None,
        genre_source: str | None = None,
        genre_confidence: float | None = None,
        embedding: np.ndarray | None = None,
        embedding_model: str | None = None,
    ) -> Path:
        rel_path = f"audio/{track_id}.mp3"
        abs_path = self.tmp_root / rel_path
        abs_path.write_bytes(b"ID3-fake-audio-bytes")
        now = datetime.now(timezone.utc).isoformat()
        blob = sqlite3.Binary(genre_service.encode_embedding(embedding)) if embedding is not None else None
        with database.db_session() as conn:
            conn.execute(
                """
                INSERT INTO tracks (
                    id, title, artist, album, duration_sec, file_path,
                    source_type, genre, genre_confidence, genre_source,
                    audio_embedding, embedding_model, created_at
                )
                VALUES (?, ?, ?, ?, 180.0, ?, 'upload', ?, ?, ?, ?, ?, ?)
                """,
                (
                    track_id,
                    title,
                    artist,
                    album,
                    rel_path,
                    genre,
                    genre_confidence,
                    genre_source,
                    blob,
                    embedding_model,
                    now,
                ),
            )
        return abs_path

    def test_1_embedding_persistence_and_slim_api_payloads(self) -> None:
        vec = _unit_vec(512, {0: 0.8, 17: 0.5, 42: -0.3})
        blob = genre_service.encode_embedding(vec)
        self.assertEqual(len(blob), 512 * 2)  # compact float16 = 1 KB

        decoded = genre_service.decode_embedding(blob)
        self.assertIsNotNone(decoded)
        assert decoded is not None
        cos_sim = float(np.dot(vec, decoded))
        self.assertGreater(cos_sim, 0.999)

        self._insert_track(
            "t-embed-1",
            title="Smooth Ballad",
            artist="Raisa, Afgan",
            genre="R&B / Soul",
            genre_source="ai",
            genre_confidence=0.81,
            embedding=vec,
            embedding_model=genre_service.CLAP_MODEL_ID,
        )
        # Create playlist and link track
        pl_res = self.client.post("/api/playlists", json={"name": "Test Set"})
        self.assertEqual(pl_res.status_code, 201)
        pl_id = pl_res.json()["id"]
        self.client.post(f"/api/playlists/{pl_id}/tracks", json={"track_id": "t-embed-1"})

        # Verify embedding BLOB & model are strictly excluded across every track endpoint
        endpoints = [
            "/api/tracks",
            "/api/tracks/t-embed-1",
            f"/api/playlists/{pl_id}",
            f"/api/playlists/{pl_id}/tracks",
            "/api/artists/Raisa/tracks",
        ]
        for url in endpoints:
            resp = self.client.get(url)
            self.assertEqual(resp.status_code, 200, f"Failed GET {url}")
            body = resp.json()
            items = body["tracks"] if isinstance(body, dict) and "tracks" in body else (body if isinstance(body, list) else [body])
            self.assertTrue(len(items) >= 1)
            for item in items:
                self.assertNotIn("audio_embedding", item, f"BLOB leaked on {url}")
                self.assertNotIn("embedding_model", item, f"embedding_model leaked on {url}")

        # Verify PATCH with manual genre triggers background embedding extraction ONLY when missing
        self._insert_track("t-no-embed", title="Manual Song", artist="Solo Artist")
        extracted_ids: list[str] = []
        with patch("app.routers.tracks.ensure_track_embedding_background", side_effect=lambda tid: extracted_ids.append(tid)):
            patch_res = self.client.patch("/api/tracks/t-no-embed", json={"genre": "City Pop"})
            self.assertEqual(patch_res.status_code, 200)
            self.assertEqual(patch_res.json()["genre"], "City Pop")
            self.assertEqual(patch_res.json()["genre_source"], "manual")
            self.assertNotIn("audio_embedding", patch_res.json())
            self.assertEqual(extracted_ids, ["t-no-embed"])

            # Already-embedded track should NOT trigger duplicate extraction
            patch_res2 = self.client.patch("/api/tracks/t-embed-1", json={"genre": "Jazz / Neo-Soul"})
            self.assertEqual(patch_res2.status_code, 200)
            self.assertEqual(patch_res2.json()["genre_source"], "manual")
            self.assertEqual(extracted_ids, ["t-no-embed"])

    def test_2_few_shot_learning_shifts_preset_and_custom_genres(self) -> None:
        worship_vec = _unit_vec(512, {3: 0.9, 4: 0.4})
        worship_near = _unit_vec(512, {3: 0.88, 4: 0.42, 5: 0.1})
        rock_vec = _unit_vec(512, {100: 0.95, 101: 0.3})
        citypop_vec = _unit_vec(512, {210: 0.92, 211: 0.38})
        citypop_near = _unit_vec(512, {210: 0.90, 211: 0.40, 212: 0.08})

        self._insert_track("t-target-preset", title="Anthem Song", artist="Neutral Singer", embedding=worship_near, embedding_model=genre_service.CLAP_MODEL_ID)
        self._insert_track("t-control-rock", title="Guitar Riff", artist="Rock Band", embedding=rock_vec, embedding_model=genre_service.CLAP_MODEL_ID)
        self._insert_track("t-target-custom", title="Midnight Drive", artist="Tokyo Synth", embedding=citypop_near, embedding_model=genre_service.CLAP_MODEL_ID)

        def fake_clap(audio_path: Path, *, candidate_genres=None, cached_embedding=None):
            genres = candidate_genres or list(genre_service.CURATED_GENRES)
            scores = {g: 0.04 for g in genres}
            stem = audio_path.stem
            if stem == "t-control-rock":
                scores["Rock"] = 0.48
                vec = rock_vec
            elif stem == "t-target-custom":
                scores["Pop"] = 0.28
                if "City Pop" in scores:
                    scores["City Pop"] = 0.14
                vec = citypop_near
            else:
                scores["Pop"] = 0.30
                scores["Worship / Praise"] = 0.07
                vec = worship_near
            total = sum(scores.values())
            return {k: v / total for k, v in scores.items()}, vec, "CLAP (mock)"

        with patch.object(genre_service, "_classify_audio_clap", side_effect=fake_clap):
            # Baseline (no manual examples): predicts base CLAP winner ("Pop")
            res_before = genre_service.classify_track_genre("t-target-preset", force=True)
            self.assertEqual(res_before["genre"], "Pop")

            # Add 2 manual "Worship / Praise" examples with similar audio embeddings
            self._insert_track(
                "m-worship-1",
                title="Grace 1",
                artist="Band A",
                genre="Worship / Praise",
                genre_source="manual",
                genre_confidence=1.0,
                embedding=worship_vec,
                embedding_model=genre_service.CLAP_MODEL_ID,
            )
            self._insert_track(
                "m-worship-2",
                title="Grace 2",
                artist="Band B",
                genre="Worship / Praise",
                genre_source="manual",
                genre_confidence=1.0,
                embedding=_unit_vec(512, {3: 0.91, 4: 0.39, 6: 0.05}),
                embedding_model=genre_service.CLAP_MODEL_ID,
            )

            # Target shifts cleanly to user's manual preset genre
            res_after = genre_service.classify_track_genre("t-target-preset", force=True)
            self.assertEqual(res_after["genre"], "Worship / Praise")

            # Orthogonal rock control track remains completely undisturbed
            res_rock = genre_service.classify_track_genre("t-control-rock", force=True)
            self.assertEqual(res_rock["genre"], "Rock")

            # Add 2 manual examples of a CUSTOM user-typed genre ("City Pop")
            self._insert_track(
                "m-citypop-1",
                title="Neon 1984",
                artist="Vintage A",
                genre="City Pop",
                genre_source="manual",
                genre_confidence=1.0,
                embedding=citypop_vec,
                embedding_model=genre_service.CLAP_MODEL_ID,
            )
            self._insert_track(
                "m-citypop-2",
                title="Shibuya Night",
                artist="Vintage B",
                genre="City Pop",
                genre_source="manual",
                genre_confidence=1.0,
                embedding=_unit_vec(512, {210: 0.91, 211: 0.39, 213: 0.06}),
                embedding_model=genre_service.CLAP_MODEL_ID,
            )

            res_custom = genre_service.classify_track_genre("t-target-custom", force=True)
            self.assertEqual(res_custom["genre"], "City Pop")

    def test_3_artist_affinity_splits_collaborations_and_is_bounded(self) -> None:
        manual_rows = [
            ("Raisa", "R&B / Soul"),
            ("Raisa feat. Afgan", "R&B / Soul"),
            ("Raisa", "R&B / Soul"),
            ("Yovie Widianto", "R&B / Soul"),
            ("Yovie Widianto", "R&B / Soul"),
            ("Yovie Widianto", "R&B / Soul"),
            ("Yovie Widianto", "R&B / Soul"),
            ("Yovie Widianto", "R&B / Soul"),
        ]
        boosts = genre_service.compute_artist_affinity_boosts("Yovie Widianto, Raisa", manual_rows)
        self.assertIn("R&B / Soul", boosts)
        self.assertGreater(boosts["R&B / Soul"], 0.12)
        self.assertLessEqual(boosts["R&B / Soul"], genre_service.MAX_ARTIST_AFFINITY_BOOST)

        # Single matching collaborator inside a multi-artist track also receives boost
        partial_boosts = genre_service.compute_artist_affinity_boosts("New Guest (feat. Raisa)", manual_rows)
        self.assertIn("R&B / Soul", partial_boosts)
        self.assertGreater(partial_boosts["R&B / Soul"], 0.10)
        self.assertLessEqual(partial_boosts["R&B / Soul"], genre_service.MAX_ARTIST_AFFINITY_BOOST)

        # Style-breaking song with strong opposing audio still classifies by actual audio
        audio_scores = {g: 0.02 for g in genre_service.CURATED_GENRES}
        audio_scores["Rock"] = 0.72
        best, _, _ = genre_service.blend_adaptive_genre_scores(
            candidate_genres=list(genre_service.CURATED_GENRES),
            audio_scores=audio_scores,
            audio_weight=0.72,
            context_boosts={g: 0.0 for g in genre_service.CURATED_GENRES},
            artist_boosts=boosts,
        )
        self.assertEqual(best, "Rock")

    def test_4_batch_reclassify_force_updates_ai_and_strictly_locks_manual(self) -> None:
        citypop_vec = _unit_vec(512, {300: 0.94, 301: 0.34})
        citypop_near = _unit_vec(512, {300: 0.92, 301: 0.38, 302: 0.05})
        sad_vec = _unit_vec(512, {400: 0.96, 401: 0.28})

        # 2 manual tracks (preset + custom)
        self._insert_track(
            "m-sad",
            title="Manual Sad Ballad",
            artist="Ballad Singer",
            genre="Heartbreak / Sad",
            genre_source="manual",
            genre_confidence=1.0,
            embedding=sad_vec,
            embedding_model=genre_service.CLAP_MODEL_ID,
        )
        self._insert_track(
            "m-custom",
            title="Manual City Pop",
            artist="Retro Synth",
            genre="City Pop",
            genre_source="manual",
            genre_confidence=1.0,
            embedding=citypop_vec,
            embedding_model=genre_service.CLAP_MODEL_ID,
        )
        # 2 AI tracks: one sonically similar to City Pop + same artist, one neutral Pop
        self._insert_track(
            "ai-similar",
            title="Night Cruise",
            artist="Retro Synth, Guest Vocal",
            genre="Pop",
            genre_source="ai",
            genre_confidence=0.41,
            embedding=citypop_near,
            embedding_model=genre_service.CLAP_MODEL_ID,
        )
        self._insert_track(
            "ai-pop",
            title="Radio Hit",
            artist="Pop Star",
            genre="Pop",
            genre_source="ai",
            genre_confidence=0.65,
            embedding=_unit_vec(512, {50: 1.0}),
            embedding_model=genre_service.CLAP_MODEL_ID,
        )

        def fake_clap(audio_path: Path, *, candidate_genres=None, cached_embedding=None):
            genres = candidate_genres or list(genre_service.CURATED_GENRES)
            scores = {g: 0.04 for g in genres}
            scores["Pop"] = 0.30
            if "City Pop" in scores and audio_path.stem == "ai-similar":
                scores["City Pop"] = 0.14
            total = sum(scores.values())
            vec = cached_embedding if cached_embedding is not None else _unit_vec(512, {50: 1.0})
            return {k: v / total for k, v in scores.items()}, vec, "CLAP (mock)"

        # Execute submit_job synchronously inside TestClient so batch completes deterministically
        def run_sync(job_id, fn, *args, **kwargs):
            fn(job_id, *args, **kwargs)

        with (
            patch.object(genre_service, "_classify_audio_clap", side_effect=fake_clap),
            patch("app.routers.genres.submit_job", side_effect=run_sync),
        ):
            res = self.client.post("/api/library/classify-genres?force=true")
            self.assertEqual(res.status_code, 202)

        with database.db_session() as conn:
            rows = {
                r["id"]: dict(r)
                for r in conn.execute(
                    "SELECT id, genre, genre_source, genre_confidence FROM tracks"
                ).fetchall()
            }

        # Manual tracks MUST remain 100% locked
        self.assertEqual(rows["m-sad"]["genre"], "Heartbreak / Sad")
        self.assertEqual(rows["m-sad"]["genre_source"], "manual")
        self.assertEqual(rows["m-custom"]["genre"], "City Pop")
        self.assertEqual(rows["m-custom"]["genre_source"], "manual")

        # AI track similar to manual City Pop + collaborator shifts to City Pop
        self.assertEqual(rows["ai-similar"]["genre"], "City Pop")
        self.assertEqual(rows["ai-similar"]["genre_source"], "ai")
        # Unrelated AI Pop track stays Pop
        self.assertEqual(rows["ai-pop"]["genre"], "Pop")
        self.assertEqual(rows["ai-pop"]["genre_source"], "ai")

        # Verify GET /api/genres exposes accurate learning stats
        genres_resp = self.client.get("/api/genres")
        self.assertEqual(genres_resp.status_code, 200)
        payload = genres_resp.json()
        self.assertEqual(payload["manual_correction_count"], 2)
        self.assertEqual(payload["learned_genres_count"], 2)
        self.assertEqual(payload["ai_classified_count"], 2)
        self.assertEqual(payload["embedded_manual_count"], 2)
        by_name = {g["name"]: g["track_count"] for g in payload["genres"]}
        self.assertEqual(by_name["City Pop"], 2)
        self.assertEqual(by_name["Heartbreak / Sad"], 1)
        self.assertEqual(by_name["Pop"], 1)

    def test_5_librosa_fallback_embedding_compatibility_and_model_isolation(self) -> None:
        librosa_vec = _unit_vec(16, {1: 0.85, 2: 0.52})
        librosa_near = _unit_vec(16, {1: 0.84, 2: 0.53, 3: 0.05})
        clap_vec = _unit_vec(512, {1: 1.0})

        # Manual CLAP track (512-D) must be cleanly ignored when running 16-D librosa fallback
        self._insert_track(
            "m-clap-other",
            title="CLAP Track",
            artist="Other",
            genre="Rock",
            genre_source="manual",
            genre_confidence=1.0,
            embedding=clap_vec,
            embedding_model=genre_service.CLAP_MODEL_ID,
        )
        # 2 manual librosa_fallback tracks (16-D)
        self._insert_track(
            "m-lib-1",
            title="Acoustic 1",
            artist="Folk A",
            genre="Acoustic / Folk",
            genre_source="manual",
            genre_confidence=1.0,
            embedding=librosa_vec,
            embedding_model=genre_service.LIBROSA_EMBEDDING_MODEL,
        )
        self._insert_track(
            "m-lib-2",
            title="Acoustic 2",
            artist="Folk B",
            genre="Acoustic / Folk",
            genre_source="manual",
            genre_confidence=1.0,
            embedding=_unit_vec(16, {1: 0.86, 2: 0.50, 4: 0.05}),
            embedding_model=genre_service.LIBROSA_EMBEDDING_MODEL,
        )
        self._insert_track("t-lib-target", title="Unplugged Track", artist="New Singer")

        def fake_librosa(audio_path, *, candidate_genres=None, bpm_hint=None, estimated_key=None):
            genres = candidate_genres or list(genre_service.CURATED_GENRES)
            scores = {g: 0.04 for g in genres}
            scores["Pop"] = 0.25
            total = sum(scores.values())
            return {k: v / total for k, v in scores.items()}, librosa_near, "librosa Offline Acoustic Classifier"

        with (
            patch.object(genre_service, "_classify_audio_clap", return_value=None),
            patch.object(genre_service, "_extract_librosa_embedding_and_scores", side_effect=fake_librosa),
        ):
            res = genre_service.classify_track_genre("t-lib-target", force=True)
            self.assertEqual(res["genre"], "Acoustic / Folk")

        with database.db_session() as conn:
            saved = conn.execute(
                "SELECT embedding_model, LENGTH(audio_embedding) AS blob_len FROM tracks WHERE id = ?",
                ("t-lib-target",),
            ).fetchone()
        self.assertEqual(saved["embedding_model"], genre_service.LIBROSA_EMBEDDING_MODEL)
        self.assertEqual(saved["blob_len"], 16 * 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
