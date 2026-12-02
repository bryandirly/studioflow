"""
Automated verification tests for StudioFlow Patch v1.0.4:
1. Startup healing of orphaned/interrupted jobs AND track_chord_analyses / track_analysis / track_stems rows
   (preserving completed chords when valid segments already exist, and preserving task/song identity + retry payload).
2. Real job cancellation (`POST /api/jobs/{id}/cancel` and `POST /api/tracks/{id}/cancel-analysis`):
   terminating a live child process tree, setting status='canceled', healing table state, and blocking late writes.
3. Real job retry (`POST /api/jobs/{id}/retry`): replacing failed/canceled cards without duplicates and re-dispatching
   with original stored parameters.
4. Strict reference-guided AI lyrics alignment (`align_reference_lines_to_whisper`): 100% verbatim preservation of
   user-edited wording/punctuation/line breaks with monotonic timestamps.
5. Instant `Save Text Only` (`PATCH /api/tracks/{id}/lyrics/text`): preserving exact timestamps, regenerating offline
   Latin romanization for non-Latin lyrics, and returning 400 on line-count mismatch.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import config, database
from app.main import app
from app.routers import jobs as jobs_router
from app.services import job_queue, lyrics as lyrics_service, lyrics_align


class PatchV104JobsAndLyricsTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_root = Path(self._tmpdir.name)
        self.tmp_db = self.tmp_root / "test_v104.db"
        self.tmp_audio = self.tmp_root / "audio"
        self.tmp_audio.mkdir(parents=True, exist_ok=True)

        self._patches = [
            patch.object(config, "STORAGE_DIR", self.tmp_root),
            patch.object(config, "AUDIO_DIR", self.tmp_audio),
            patch.object(config, "DB_PATH", self.tmp_db),
            patch.object(database, "DB_PATH", self.tmp_db),
            patch.object(database, "ensure_storage_dirs", lambda: None),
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
        title: str = "MELODI (Israel Edition)",
        artist: str = "GMS Live",
        duration_sec: float = 320.976,
    ) -> str:
        now = datetime.now(timezone.utc).isoformat()
        rel_path = f"audio/{track_id}.mp3"
        (self.tmp_audio / f"{track_id}.mp3").write_bytes(b"ID3" + b"\x00" * 64)
        with database.db_session() as conn:
            conn.execute(
                """
                INSERT INTO tracks (
                    id, title, artist, album, duration_sec, file_path,
                    cover_path, source_type, source_url, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'upload', NULL, ?)
                """,
                (track_id, title, artist, "Single", duration_sec, rel_path, now),
            )
            conn.commit()
        return track_id

    def test_01_startup_recovery_heals_jobs_and_orphaned_analysis_tables(self) -> None:
        track_id = self._insert_track("trk-melodi", title="MELODI (Israel Edition)")
        now = datetime.now(timezone.utc).isoformat()

        # Seed a stuck 'running' detailed chord job + stuck 'running' track_chord_analyses rows
        job_id = job_queue.create_job(
            "analyze_chords",
            track_id=track_id,
            message="Detailed mode: isolating harmonic/bass stems...",
            task_label="Chord Analysis (Detailed)",
            target_title="MELODI (Israel Edition)",
            payload={"track_id": track_id, "mode": "detailed", "force": True},
        )
        job_queue.update_job(job_id, status="running", progress=62)

        # Legacy job with NULL task_label & target_title (simulating pre-v1.0.4 DB row)
        legacy_job_id = "legacy-job-001"
        with database.db_session() as conn:
            conn.execute(
                """
                INSERT INTO jobs (id, job_type, status, progress, message, track_id, created_at, updated_at)
                VALUES (?, 'analyze_chords', 'failed', 62, 'Interrupted because the backend server restarted.', ?, ?, ?)
                """,
                (legacy_job_id, track_id, now, now),
            )
            # Detailed mode stuck 'running' with NO saved chords -> must heal to 'failed'
            conn.execute(
                """
                INSERT INTO track_chord_analyses (
                    track_id, mode, chords_json, analysis_status, analysis_error, analyzed_at
                ) VALUES (?, 'detailed', '[]', 'running', NULL, ?)
                """,
                (track_id, now),
            )
            # Normal mode stuck 'running' WITH valid prior chords -> must restore to 'completed'
            valid_chords = json.dumps(
                [{"bar": 1, "beat": 1, "start_time": 0.0, "end_time": 2.0, "chord": "C"}]
            )
            conn.execute(
                """
                INSERT INTO track_chord_analyses (
                    track_id, mode, chords_json, analysis_status, analysis_error, analyzed_at
                ) VALUES (?, 'normal', ?, 'running', NULL, ?)
                """,
                (track_id, valid_chords, now),
            )
            # Legacy track_analysis row stuck 'running' with no chords -> must heal to 'failed'
            conn.execute(
                """
                INSERT INTO track_analysis (
                    track_id, chords_json, analysis_status, analysis_error, analyzed_at
                ) VALUES (?, '[]', 'running', NULL, ?)
                """,
                (track_id, now),
            )
            # Stems row stuck 'running' with no stems -> must heal to 'failed'
            conn.execute(
                """
                INSERT INTO track_stems (
                    track_id, status, stems_json, created_at, updated_at
                ) VALUES (?, 'running', '{}', ?, ?)
                """,
                (track_id, now, now),
            )
            conn.commit()

        # Run startup recovery!
        healed = job_queue.recover_interrupted_jobs()
        self.assertGreaterEqual(healed, 1)

        # Verify jobs table & API response
        resp = self.client.get("/api/jobs")
        self.assertEqual(resp.status_code, 200)
        jobs_by_id = {item["id"]: item for item in resp.json()}

        healed_job = jobs_by_id[job_id]
        self.assertEqual(healed_job["status"], "failed")
        self.assertEqual(healed_job["task_label"], "Chord Analysis (Detailed)")
        self.assertEqual(healed_job["target_title"], "MELODI (Israel Edition)")
        self.assertTrue(healed_job["can_retry"])
        self.assertIn("interrupted", (healed_job["error_message"] or "").lower())

        # Legacy row should infer label, join tracks.title cleanly, and still be retryable!
        legacy_job = jobs_by_id[legacy_job_id]
        self.assertEqual(legacy_job["task_label"], "Chord Analysis")
        self.assertEqual(legacy_job["target_title"], "MELODI (Israel Edition)")
        self.assertTrue(legacy_job["can_retry"])

        # Verify track_chord_analyses, track_analysis, and track_stems were all healed
        with database.db_session() as conn:
            detailed_row = conn.execute(
                "SELECT analysis_status, analysis_error FROM track_chord_analyses WHERE track_id = ? AND mode = 'detailed'",
                (track_id,),
            ).fetchone()
            normal_row = conn.execute(
                "SELECT analysis_status, chords_json FROM track_chord_analyses WHERE track_id = ? AND mode = 'normal'",
                (track_id,),
            ).fetchone()
            legacy_analysis = conn.execute(
                "SELECT analysis_status FROM track_analysis WHERE track_id = ?",
                (track_id,),
            ).fetchone()
            stems_row = conn.execute(
                "SELECT status, error FROM track_stems WHERE track_id = ?",
                (track_id,),
            ).fetchone()

        self.assertEqual(detailed_row["analysis_status"], "failed")
        self.assertIsNotNone(detailed_row["analysis_error"])
        self.assertEqual(normal_row["analysis_status"], "completed")
        self.assertEqual(len(json.loads(normal_row["chords_json"])), 1)
        self.assertEqual(legacy_analysis["analysis_status"], "failed")
        self.assertEqual(stems_row["status"], "failed")
        self.assertIsNotNone(stems_row["error"])

    def test_02_real_cancel_terminates_process_and_blocks_late_writes(self) -> None:
        track_id = self._insert_track("trk-cancel", title="Cancelable Song")
        now = datetime.now(timezone.utc).isoformat()

        job_id = job_queue.create_job(
            "analyze_chords",
            track_id=track_id,
            message="Detailed mode: isolating stems...",
            task_label="Chord Analysis (Detailed)",
            target_title="Cancelable Song",
            payload={"track_id": track_id, "mode": "detailed", "force": True},
        )
        job_queue.update_job(job_id, status="running", progress=40)

        with database.db_session() as conn:
            conn.execute(
                """
                INSERT INTO track_chord_analyses (
                    track_id, mode, chords_json, analysis_status, analysis_error, analyzed_at
                ) VALUES (?, 'detailed', '[]', 'running', NULL, ?)
                """,
                (track_id, now),
            )
            conn.commit()

        # Spawn a real sleep subprocess in its own process group and register it
        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            start_new_session=True,
        )
        try:
            job_queue.register_job_process(job_id, proc)
            self.assertIsNone(proc.poll())

            # Cancel via HTTP API
            resp = self.client.post(f"/api/jobs/{job_id}/cancel")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["status"], "canceled")
            self.assertEqual(body["task_label"], "Chord Analysis (Detailed)")
            self.assertEqual(body["target_title"], "Cancelable Song")
            self.assertTrue(body["can_retry"])

            # Child process must exit swiftly
            deadline = time.monotonic() + 3.0
            while proc.poll() is None and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertIsNotNone(proc.poll(), "Canceled child process did not terminate!")

            # Flag is set & late update_job CANNOT overwrite 'canceled'
            self.assertTrue(job_queue.is_job_canceled(job_id))
            job_queue.update_job(job_id, status="completed", progress=100, message="Late write!")
            after_late_resp = self.client.get(f"/api/jobs/{job_id}")
            self.assertEqual(after_late_resp.status_code, 200)
            self.assertEqual(after_late_resp.json()["status"], "canceled")

            # track_chord_analyses must be healed out of 'running'
            with database.db_session() as conn:
                row = conn.execute(
                    "SELECT analysis_status FROM track_chord_analyses WHERE track_id = ? AND mode = 'detailed'",
                    (track_id,),
                ).fetchone()
            self.assertEqual(row["analysis_status"], "idle")

            # Also verify POST /api/tracks/{track_id}/cancel-analysis directly heals orphaned running rows
            with database.db_session() as conn:
                conn.execute(
                    "UPDATE track_chord_analyses SET analysis_status = 'running' WHERE track_id = ? AND mode = 'detailed'",
                    (track_id,),
                )
                conn.commit()
            resp2 = self.client.post(f"/api/tracks/{track_id}/cancel-analysis?mode=detailed")
            self.assertEqual(resp2.status_code, 200)
            with database.db_session() as conn:
                row2 = conn.execute(
                    "SELECT analysis_status FROM track_chord_analyses WHERE track_id = ? AND mode = 'detailed'",
                    (track_id,),
                ).fetchone()
            self.assertEqual(row2["analysis_status"], "idle")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=2)

    def test_03_retry_replaces_failed_job_and_dispatches_original_payload(self) -> None:
        track_id = self._insert_track("trk-retry", title="Retry Song")

        # 1. Retry a failed detailed chord analysis job
        old_job_id = job_queue.create_job(
            "analyze_chords",
            track_id=track_id,
            message="Chord analysis failed.",
            task_label="Chord Analysis (Detailed)",
            target_title="Retry Song",
            payload={"track_id": track_id, "mode": "detailed", "force": True},
        )
        job_queue.update_job(
            old_job_id,
            status="failed",
            progress=62,
            message="Interrupted because the backend server restarted.",
            error_message="Interrupted because the backend server restarted.",
        )

        dispatched_calls: list[tuple] = []

        def fake_submit(job_id_arg, fn, *args, **kwargs):
            dispatched_calls.append((job_id_arg, fn.__name__, args, kwargs))
            return None

        with patch.object(jobs_router, "submit_job", side_effect=fake_submit):
            resp = self.client.post(f"/api/jobs/{old_job_id}/retry")

        self.assertEqual(resp.status_code, 202)
        data = resp.json()
        new_job_id = data["id"]
        self.assertNotEqual(new_job_id, old_job_id)
        self.assertEqual(data["status"], "queued")

        # Old failed job card should be replaced (deleted), leaving no duplicate failed card
        self.assertEqual(self.client.get(f"/api/jobs/{old_job_id}").status_code, 404)
        new_job_resp = self.client.get(f"/api/jobs/{new_job_id}")
        self.assertEqual(new_job_resp.status_code, 200)
        new_job = new_job_resp.json()
        self.assertEqual(new_job["task_label"], "Chord Analysis (Detailed)")
        self.assertEqual(new_job["target_title"], "Retry Song")
        self.assertEqual(len(dispatched_calls), 1)
        dispatched_job_id, fn_name, fn_args, _fn_kwargs = dispatched_calls[0]
        self.assertEqual(dispatched_job_id, new_job_id)
        self.assertEqual(fn_name, "run_chord_analysis_subprocess")
        self.assertEqual(fn_args, (track_id, "detailed"))

        # 2. Retry a canceled lyrics transcription job preserving reference_lyrics & strict_reference
        lyr_job_id = job_queue.create_job(
            "detect_lyrics",
            track_id=track_id,
            message="Canceled by user.",
            task_label="AI Lyrics Re-Sync",
            target_title="Retry Song",
            payload={
                "track_id": track_id,
                "model_size": "base",
                "language": "ko",
                "reference_lyrics": "사랑해\n오늘도",
                "strict_reference": True,
            },
        )
        job_queue.update_job(lyr_job_id, status="canceled", progress=25)
        dispatched_calls.clear()

        with patch.object(jobs_router, "submit_job", side_effect=fake_submit):
            resp_lyr = self.client.post(f"/api/jobs/{lyr_job_id}/retry")

        self.assertEqual(resp_lyr.status_code, 202)
        new_lyr_id = resp_lyr.json()["id"]
        self.assertEqual(self.client.get(f"/api/jobs/{lyr_job_id}").status_code, 404)
        self.assertEqual(len(dispatched_calls), 1)
        dispatched_lyr_id, fn_name, fn_args, _fn_kwargs = dispatched_calls[0]
        self.assertEqual(dispatched_lyr_id, new_lyr_id)
        self.assertEqual(fn_name, "run_whisper_transcription_job")
        self.assertEqual(
            fn_args,
            (track_id, "base", "ko", "사랑해\n오늘도", True),
        )

    def test_04_strict_reference_lyrics_alignment_preserves_exact_text(self) -> None:
        # Ensure LRC timestamps are cleanly stripped when parsing reference text
        raw_input = "[00:05.10] First line — edited!\n\n[00:10.50] 사랑해요, 언제나.\nThird line (acoustic)\nFourth line forever"
        parsed = lyrics_align.parse_editable_reference_lines(raw_input)
        self.assertEqual(
            parsed,
            [
                "First line — edited!",
                "사랑해요, 언제나.",
                "Third line (acoustic)",
                "Fourth line forever",
            ],
        )

        # Simulated imperfect Whisper segments (with misheard words & missing 3rd line)
        whisper_segments = [
            (4.8, 8.9, "first line edit"),
            (10.2, 14.4, "사랑해 언제"),
            (21.0, 25.5, "fourth line for ever"),
        ]
        whisper_words = [
            (4.8, 5.6, "first"),
            (5.7, 6.8, "line"),
            (7.0, 8.9, "edit"),
            (10.2, 12.1, "사랑해"),
            (12.3, 14.4, "언제"),
            (21.0, 22.2, "fourth"),
            (22.3, 23.4, "line"),
            (23.5, 25.5, "forever"),
        ]

        aligned, anchored = lyrics_align.align_reference_lines_to_whisper(
            whisper_segments,
            raw_input,
            whisper_words=whisper_words,
            duration_sec=30.0,
        )

        # Exact 1:1 count and 100% verbatim user wording/punctuation
        self.assertEqual(len(aligned), len(parsed))
        self.assertEqual([seg[2] for seg in aligned], parsed)
        self.assertGreaterEqual(anchored, 2)

        # Strictly monotonic non-overlapping timestamps
        for idx, (st, et, _txt) in enumerate(aligned):
            self.assertGreater(et, st)
            if idx > 0:
                self.assertGreaterEqual(st, aligned[idx - 1][0])

        # Anchored lines lock onto Whisper timestamps cleanly, and interpolated line 3 falls between 2 & 4
        self.assertAlmostEqual(aligned[0][0], 4.8, delta=0.6)
        self.assertAlmostEqual(aligned[1][0], 10.2, delta=0.6)
        self.assertGreater(aligned[2][0], aligned[1][0])
        self.assertLess(aligned[2][0], aligned[3][0])
        self.assertAlmostEqual(aligned[3][0], 21.0, delta=0.6)

    def test_05_save_lyrics_text_only_preserves_timestamps_and_updates_romanization(self) -> None:
        track_id = self._insert_track("trk-korean", title="Korean Ballad", artist="IU")

        # Save initial synced Korean lyrics
        initial_synced = "[00:05.20] 사랑해\n[00:10.80] 오늘도 너를 생각해"
        saved = lyrics_service.save_track_lyrics_db(
            track_id,
            synced_lyrics=initial_synced,
            plain_lyrics="사랑해\n오늘도 너를 생각해",
            lyrics_source="whisper",
            detected_language="ko",
        )
        self.assertTrue(saved.has_synced)
        self.assertEqual(len(saved.lines), 2)
        orig_rom_0 = saved.lines[0].romanized
        self.assertIsNotNone(orig_rom_0)

        # Instant Save Text Only with corrected spelling (same line count)
        resp = self.client.patch(
            f"/api/tracks/{track_id}/lyrics/text",
            json={"lines": ["사랑해요 정말로", "오늘도 너만 생각해"]},
        )
        self.assertEqual(resp.status_code, 200)
        updated = resp.json()
        self.assertTrue(updated["has_synced"])
        self.assertEqual(len(updated["lines"]), 2)
        self.assertEqual(updated["lines"][0]["text"], "사랑해요 정말로")
        self.assertEqual(updated["lines"][1]["text"], "오늘도 너만 생각해")
        # Timestamps MUST remain preserved verbatim
        self.assertAlmostEqual(updated["lines"][0]["start_time"], 5.2, places=2)
        self.assertAlmostEqual(updated["lines"][1]["start_time"], 10.8, places=2)
        # Offline Latin romanization MUST refresh automatically to reflect the edit
        new_rom_0 = updated["lines"][0]["romanized"]
        self.assertIsNotNone(new_rom_0)
        self.assertNotEqual(new_rom_0, orig_rom_0)
        self.assertIn("jeongmal", new_rom_0.lower())

        # Mismatched line count must return 400 guiding user to Re-sync with AI
        bad_resp = self.client.patch(
            f"/api/tracks/{track_id}/lyrics/text",
            json={"lines": ["Line 1", "Line 2", "Line 3"]},
        )
        self.assertEqual(bad_resp.status_code, 400)
        self.assertIn("Re-sync with AI", bad_resp.json()["detail"])


if __name__ == "__main__":
    unittest.main()
