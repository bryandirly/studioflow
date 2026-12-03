"""
Automated verification tests for StudioFlow Patch v1.0.5:
1. Forgiving marker & time-pin parser (`[Intro]`, `[Instrumen]`, `[Interlude]`,
   `[Guitar Solo]`, `[Outro]`, `[Verse 1]`, `[Reff]`, `[mm:ss]` pins on lyrics & breaks).
2. Pin-partitioned, vocal-VAD-constrained alignment (`align_structured_lyrics_to_audio`):
   exact ±0.000s pins, interior `[Instrumen]` locking to real vocal-silence gap,
   non-sung section headers, zero runaway line stretching across solos, and auto
   `>= 4.0s` instrumental break insertion without duplicating explicit markers.
3. Instant `Save Text Only` (`PATCH /api/tracks/{id}/lyrics/text`) preserving
   `is_instrumental` and `section_label` while refreshing romanization on sung lines only.
4. Metric-position-aware musical Viterbi HMM chord quantization suppressing 1-beat
   offbeat glitches while preserving real chord changes.
5. Key-consistent + chord-tone-aware enharmonic spelling across flat keys, sharp keys,
   secondary dominant inversions (`D/F#` in F Major, never `D/Gb`), and mid-song modulations.
6. Strict zero-coupling boundary between Lyrics AI and Chord AI.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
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
from app.schemas import ChordSegmentResponse, KeySegmentResponse
from app.services import analysis, lyrics as lyrics_service, lyrics_align


class PatchV105LyricsAndChordsTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_root = Path(self._tmpdir.name)
        self.tmp_db = self.tmp_root / "test_v105.db"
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

    def _insert_track(self, track_id: str, title: str = "Cover Ballad") -> str:
        now = datetime.now(timezone.utc).isoformat()
        (self.tmp_audio / f"{track_id}.mp3").write_bytes(b"ID3" + b"\x00" * 64)
        with database.db_session() as conn:
            conn.execute(
                """INSERT INTO tracks (
                    id, title, artist, album, duration_sec, file_path, source_type, created_at
                ) VALUES (?, ?, 'Tester', 'Live', 120.0, ?, 'upload', ?)""",
                (track_id, title, f"audio/{track_id}.mp3", now),
            )
            conn.commit()
        return track_id

    def test_01_forgiving_marker_and_time_pin_parser(self) -> None:
        raw = """
        [Intro]
        [Verse 1]
        [00:18] Jiwaku hancur merindukan-Mu
        Satu yang kupinta
        [00:45] [Instrumen]
        [Reff]
        Kau setia selamanya
        [Guitar Solo]
        [Bridge]
        Hanya bagi-Mu Rajaku
        [Outro]
        """
        entries = lyrics_align.parse_structured_lyrics(raw, honor_pins=True)
        self.assertEqual(
            [(e.kind, e.marker_label, e.pinned_time) for e in entries],
            [
                ("instrumental", "Intro", None),
                ("section", "Verse 1", None),
                ("lyric", None, 18.0),
                ("lyric", None, None),
                ("instrumental", "Instrumental", 45.0),
                ("section", "Reff", None),
                ("lyric", None, None),
                ("instrumental", "Guitar Solo", None),
                ("section", "Bridge", None),
                ("lyric", None, None),
                ("instrumental", "Outro", None),
            ],
        )
        # Verify Indonesian & English display labels
        self.assertEqual(entries[0].text, "♪ Intro")
        self.assertEqual(entries[4].text, "♪ Instrumental")
        self.assertEqual(entries[7].text, "♪ Guitar Solo")
        # Initial prompt must NEVER contain bracket markers like [Intro] or [Instrumen]
        prompt = lyrics_align.build_whisper_initial_prompt([e.text for e in entries]) or ""
        self.assertNotIn("Intro", prompt)
        self.assertNotIn("Instrumental", prompt)
        self.assertIn("Jiwaku hancur", prompt)

    def test_02_pin_partitioned_and_break_constrained_alignment(self) -> None:
        # Track structure:
        # 0..14s Intro (silent vocals)
        # 14..26s Verse 1 (2 lines)
        # 26..44s 18-second Guitar Solo (silent vocals!)
        # 44..56s Chorus (2 lines, line 1 pinned at 00:44)
        # 56..70s Outro (silent vocals)
        vocal_segments = [(14.0, 25.8), (44.0, 55.6)]
        whisper_segments = [
            (14.1, 19.2, "jiwaku hancur merindu"),
            (19.6, 25.5, "satu yang kupinta diam"),
            (44.1, 49.4, "kau setia s lamanya"),
            (49.8, 55.4, "hanya bagimu rajaku"),
        ]
        whisper_words = [
            (14.1, 15.5, "jiwaku"), (15.6, 17.0, "hancur"), (17.2, 19.2, "merindu"),
            (19.6, 20.9, "satu"), (21.0, 22.1, "yang"), (22.2, 24.0, "kupinta"), (24.1, 25.5, "diam"),
            (44.1, 45.2, "kau"), (45.3, 47.0, "setia"), (47.2, 49.4, "selamanya"),
            (49.8, 51.4, "hanya"), (51.5, 53.3, "bagimu"), (53.4, 55.4, "rajaku"),
        ]
        user_lyrics = "\n".join([
            "[Intro]",
            "[Verse 1]",
            "Jiwaku hancur merindukan-Mu",
            "Satu yang kupinta diam di rumah-Mu",
            "[Instrumen]",
            "[Chorus]",
            "[00:44] Kau setia selamanya!",
            "Hanya bagi-Mu, Rajaku",
            "[Outro]",
        ])

        aligned, anchored = lyrics_align.align_structured_lyrics_to_audio(
            whisper_segments,
            user_lyrics,
            whisper_words=whisper_words,
            vocal_segments=vocal_segments,
            duration_sec=70.0,
            honor_pins=True,
            auto_insert_breaks=True,
        )

        # Must emit exact 3 instrumental cues (no duplicates!) + 4 sung lines verbatim
        insts = [s for s in aligned if s.is_instrumental]
        sung = [s for s in aligned if not s.is_instrumental]
        self.assertEqual(len(insts), 3)
        self.assertEqual([i.section_label for i in insts], ["Intro", "Instrumental", "Outro"])
        self.assertEqual(
            [s.text for s in sung],
            [
                "Jiwaku hancur merindukan-Mu",
                "Satu yang kupinta diam di rumah-Mu",
                "Kau setia selamanya!",
                "Hanya bagi-Mu, Rajaku",
            ],
        )
        # Non-sung headers attached cleanly to first sung line of each section
        self.assertEqual(sung[0].section_label, "Verse 1")
        self.assertEqual(sung[2].section_label, "Chorus")
        # Hard pin [00:44] MUST stay exact ±0.000s
        self.assertAlmostEqual(sung[2].start_time, 44.0, places=3)
        # Intro spans 0..~14s, Instrumental spans ~25.5..44.0s, Outro spans ~55.4..70.0s
        self.assertAlmostEqual(insts[0].start_time, 0.0, places=2)
        self.assertAlmostEqual(insts[0].end_time, 14.0, delta=0.5)
        self.assertGreaterEqual(insts[1].start_time, 25.0)
        self.assertAlmostEqual(insts[1].end_time, 44.0, delta=0.5)
        self.assertGreaterEqual(insts[2].start_time, 55.0)
        self.assertAlmostEqual(insts[2].end_time, 70.0, places=2)
        self.assertGreaterEqual(anchored, 3)

        # Strictly monotonic & non-overlapping
        for i in range(len(aligned) - 1):
            self.assertLessEqual(aligned[i].start_time, aligned[i + 1].start_time)
            self.assertLessEqual(aligned[i].end_time, aligned[i + 1].start_time + 0.02)

    def test_03_save_text_only_preserves_instrumental_and_skips_inst_romanization(self) -> None:
        tid = self._insert_track("trk-v105-save", title="Korean Cover")
        segs_json = json.dumps(
            [
                {"start_time": 0.0, "end_time": 8.0, "text": "♪ Intro", "is_instrumental": True, "section_label": "Intro"},
                {"start_time": 8.0, "end_time": 12.0, "text": "사랑해", "is_instrumental": False, "section_label": "Verse 1"},
                {"start_time": 12.5, "end_time": 16.5, "text": "오늘도", "is_instrumental": False},
            ],
            ensure_ascii=False,
        )
        lyrics_service.save_track_lyrics_db(
            tid,
            synced_lyrics="[00:00.00] ♪ Intro\n[00:08.00] 사랑해\n[00:12.50] 오늘도",
            plain_lyrics="♪ Intro\n사랑해\n오늘도",
            segments_json=segs_json,
            lyrics_source="ai_guided",
            detected_language="ko",
        )

        resp = self.client.patch(
            f"/api/tracks/{tid}/lyrics/text",
            json={"lines": ["[Intro]", "사랑해요", "오늘도 너와"]},
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(len(data["lines"]), 3)
        self.assertTrue(data["lines"][0]["is_instrumental"])
        self.assertIsNone(data["lines"][0]["romanized"])
        self.assertFalse(data["lines"][1]["is_instrumental"])
        self.assertEqual(data["lines"][1]["section_label"], "Verse 1")
        self.assertAlmostEqual(data["lines"][1]["start_time"], 8.0, places=2)
        self.assertIsNotNone(data["lines"][1]["romanized"])
        self.assertIn("saranghaeyo", data["lines"][1]["romanized"].lower())

    def test_04_musical_viterbi_hmm_suppresses_offbeat_glitches(self) -> None:
        # 8 beats (2 bars of 4/4 at 120 BPM): Bar 1 = C, Bar 2 = G, with a noisy offbeat glitch on beat 2
        labels = ["C", "G", "Am", "F", "X", "N"]
        beats = [i * 0.5 for i in range(8)]
        downbeats = [0.0, 2.0]
        frame_times = np.linspace(0.05, 3.95, 80, dtype=np.float32)
        frame_probs = np.zeros((80, len(labels)), dtype=np.float32)

        # Bar 1 (0.0..2.0s): mostly C, except a brief ambiguous glitch on beat 2 (0.5..1.0s)
        for i, t in enumerate(frame_times):
            if t < 2.0:
                if 0.5 <= t < 1.0:
                    frame_probs[i] = [0.42, 0.05, 0.46, 0.03, 0.02, 0.02]  # weak noisy Am spike on offbeat
                else:
                    frame_probs[i] = [0.85, 0.04, 0.04, 0.03, 0.02, 0.02]
            else:
                frame_probs[i] = [0.05, 0.86, 0.03, 0.02, 0.02, 0.02]

        chords = analysis._quantize_chords_to_beats(
            frame_times=frame_times,
            frame_probs=frame_probs,
            labels=labels,
            beats=beats,
            downbeats=downbeats,
            time_signature="4/4",
            duration_sec=4.0,
        )
        self.assertEqual([c.chord for c in chords], ["C", "C", "C", "C", "G", "G", "G", "G"])

    def test_05_key_consistent_and_chord_tone_aware_enharmonic_spelling(self) -> None:
        # Bar 1-4 in F Major (flat key, INCLUDING secondary dominant D/F# -> Gm7 -> C7 -> Bb/D)
        # Bar 5-8 modulates up to A Major (sharp key: A -> E/G# -> F#m7 -> D/F#)
        raw_chords = [
            ChordSegmentResponse(bar=1, beat=1, start_time=0.0, end_time=2.0, chord="Fmaj7"),
            ChordSegmentResponse(bar=2, beat=1, start_time=2.0, end_time=4.0, chord="D/F#"),
            ChordSegmentResponse(bar=3, beat=1, start_time=4.0, end_time=6.0, chord="A#/D"),
            ChordSegmentResponse(bar=4, beat=1, start_time=6.0, end_time=8.0, chord="D#/G"),
            ChordSegmentResponse(bar=5, beat=1, start_time=8.0, end_time=10.0, chord="A"),
            ChordSegmentResponse(bar=6, beat=1, start_time=10.0, end_time=12.0, chord="E/Ab"),
            ChordSegmentResponse(bar=7, beat=1, start_time=12.0, end_time=14.0, chord="Gbm7"),
            ChordSegmentResponse(bar=8, beat=1, start_time=14.0, end_time=16.0, chord="D/Gb"),
        ]
        key_segs = [
            KeySegmentResponse(start_time=0.0, end_time=8.0, start_bar=1, end_bar=4, key="F Major", confidence=0.92),
            KeySegmentResponse(start_time=8.0, end_time=16.0, start_bar=5, end_bar=8, key="A Major", confidence=0.94),
        ]

        respelled = analysis.respell_chords_for_key_segments(raw_chords, key_segs)
        self.assertEqual(
            [c.chord for c in respelled],
            [
                "Fmaj7",
                "D/F#",   # Major 3rd of D MUST stay F# even inside F Major!
                "Bb/D",   # A# respelled to Bb in F Major
                "Eb/G",   # D# respelled to Eb in F Major
                "A",
                "E/G#",   # Major 3rd of E respelled to G# in A Major
                "F#m7",   # Gbm7 respelled to F#m7 in A Major
                "D/F#",   # D/Gb respelled to D/F# in A Major
            ],
        )

    def test_06_chord_ai_strictly_decoupled_from_lyrics(self) -> None:
        # Static architectural check: chord services must NEVER import or query track_lyrics
        for rel in ("analysis.py", "detailed_chords.py", "btc_model.py"):
            src = (BACKEND_ROOT / "app" / "services" / rel).read_text(encoding="utf-8")
            self.assertNotIn("track_lyrics", src, f"{rel} must never read or reference track_lyrics!")
            self.assertNotIn("lyrics_align", src, f"{rel} must never import lyrics_align!")
            self.assertNotIn("whisper_lyrics", src, f"{rel} must never import whisper_lyrics!")

        # Runtime DB check: saving/editing lyrics with markers must produce 0 changes to chord rows
        tid = self._insert_track("trk-decouple", title="Decouple Track")
        now = datetime.now(timezone.utc).isoformat()
        chords_json = json.dumps([{"bar": 1, "beat": 1, "start_time": 0.0, "end_time": 2.0, "chord": "Bb"}])
        with database.db_session() as conn:
            conn.execute(
                """INSERT INTO track_chord_analyses (
                    track_id, mode, bpm, time_signature, estimated_key, chords_json, analysis_status, analyzed_at
                ) VALUES (?, 'detailed', 120.0, '4/4', 'F Major', ?, 'completed', ?)""",
                (tid, chords_json, now),
            )
            before = conn.execute(
                "SELECT * FROM track_chord_analyses WHERE track_id = ?", (tid,)
            ).fetchall()

        lyrics_service.save_track_lyrics_db(
            tid,
            synced_lyrics="[00:00.00] ♪ Intro\n[00:15.00] Line 1\n[00:45.00] ♪ Instrumental",
            plain_lyrics="♪ Intro\nLine 1\n♪ Instrumental",
            lyrics_source="ai_guided",
        )

        with database.db_session() as conn:
            after = conn.execute(
                "SELECT * FROM track_chord_analyses WHERE track_id = ?", (tid,)
            ).fetchall()

        self.assertEqual([dict(r) for r in before], [dict(r) for r in after])


if __name__ == "__main__":
    unittest.main()
