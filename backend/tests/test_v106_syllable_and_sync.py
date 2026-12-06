"""
StudioFlow v1.0.6 — Fast Deterministic Unit & Integration Tests:
  - Multilingual offline syllabifier (Indonesian, English, Korean Hangul, Chinese/Japanese)
  - Stage 3 windowed syllable refinement (collapsed-word rejection & held-note preservation)
  - Sync service & router (32-byte token auth, localhost-only config, token regeneration,
    zero-compression bit-identical audio + HTTP 206 Range, 320x320 mobile cover resize,
    delta manifest + tombstones, `/connect` mobile landing HTML)
"""

from __future__ import annotations

import hashlib
import io
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

BACKEND_DIR = Path(__file__).resolve().parent.parent


class TestStudioSyllableUnit(unittest.TestCase):
    def setUp(self) -> None:
        if str(BACKEND_DIR) not in sys.path:
            sys.path.insert(0, str(BACKEND_DIR))

    def test_multilingual_syllabifier_roundtrip_and_splits(self) -> None:
        from app.services.studio_syllable import syllabify_word

        expected = {
            "Melodi,": ["Me", "lo", "di,"],
            "bahagia": ["ba", "ha", "gi", "a"],
            "together": ["to", "ge", "ther"],
            "mengapa": ["me", "nga", "pa"],
            "사랑해,": ["사", "랑", "해,"],
            "오직": ["오", "직"],
            "きょう": ["きょ", "う"],
            "世界": ["世", "界"],
            "love": ["love"],
            "little": ["lit", "tle"],
            "jalan-jalan": ["ja", "lan-", "ja", "lan"],
            "don't": ["don't"],
        }
        for word, want in expected.items():
            got = syllabify_word(word)
            self.assertEqual("".join(got), word, f"Character loss on {word}")
            self.assertEqual(got, want, f"Unexpected split for {word}: {got}")

    def test_compressed_whisper_word_rejected_in_stage3(self) -> None:
        import numpy as np
        from app.services.studio_syllable import refine_line_syllables

        n_frames = 500
        contour = {
            "times": np.arange(n_frames, dtype=np.float32) * 0.016,
            "rms_norm": np.full(n_frames, 0.5, dtype=np.float32),
            "voiced_prob": np.full(n_frames, 0.7, dtype=np.float32),
            "onset_env": np.full(n_frames, 0.1, dtype=np.float32),
            "singing_active": np.ones(n_frames, dtype=bool),
            "hop_sec": 0.016,
            "duration_sec": 8.0,
        }
        # Simulate collapsed Whisper DTW token ("Jiwaku" crushed to 0.05s inside an 8.0s line)
        collapsed_words = [
            (1.00, 1.05, "Jiwaku"),
            (2.80, 3.80, "hancur"),
            (4.20, 4.26, "merindukan"),
            (5.50, 7.60, "pelataran-Mu"),
        ]
        syls = refine_line_syllables(
            "Jiwaku hancur merindukan pelataran-Mu",
            1.0,
            7.6,
            collapsed_words,
            contour,
        )
        self.assertGreater(len(syls), 8)
        self.assertAlmostEqual(syls[0]["start"], 1.0, places=3)
        self.assertAlmostEqual(syls[-1]["end"], 7.6, places=3)
        # Reconstructed text exact match
        rebuilt = "".join(s["text"] + (" " if s["space_after"] else "") for s in syls)
        self.assertEqual(rebuilt, "Jiwaku hancur merindukan pelataran-Mu")
        # None of "Ji-wa-ku" should collapse to 0.02s anymore!
        jiwaku_syls = [s for s in syls if s["word_index"] == 0]
        self.assertEqual([s["text"] for s in jiwaku_syls], ["Ji", "wa", "ku"])
        for s in jiwaku_syls:
            self.assertGreaterEqual(s["end"] - s["start"], 0.15)


class TestSyncApiEndToEnd(unittest.TestCase):
    def test_sync_auth_manifest_zero_compression_and_connect(self) -> None:
        tmp = Path(tempfile.mkdtemp(prefix="studioflow_sync_unit_"))
        try:
            # Test in isolated subprocess so STUDIOFLOW_DATA_DIR binds cleanly before config import
            script = f"""
import hashlib, io, os, sys
from pathlib import Path
from PIL import Image

os.environ["STUDIOFLOW_DATA_DIR"] = {str(tmp)!r}
sys.path.insert(0, {str(BACKEND_DIR)!r})

from fastapi.testclient import TestClient
from app.config import AUDIO_DIR, COVERS_DIR
from app.database import db_session, init_db
from app.main import app

init_db()

# Create deterministic synthetic audio & large 1000x1000 cover
audio_bytes = bytes(range(256)) * 400
audio_file = AUDIO_DIR / "track-sync-1.flac"
audio_file.write_bytes(audio_bytes)
expected_sha = hashlib.sha256(audio_bytes).hexdigest()

cover_file = COVERS_DIR / "track-sync-1.png"
Image.new("RGB", (1000, 1000), color=(30, 90, 200)).save(cover_file, format="PNG")

with db_session() as conn:
    conn.execute(
        "INSERT INTO tracks (id, title, artist, album, duration_sec, file_path, cover_path, source_type, is_liked, created_at) "
        "VALUES ('track-sync-1', 'Test Song', 'Test Artist', 'Test Album', 180.0, 'audio/track-sync-1.flac', 'audio/covers/track-sync-1.png', 'upload', 1, '2026-12-06T10:00:00+00:00')"
    )

client = TestClient(app)
cfg = client.get("/api/sync/local-config").json()
tok = cfg["sync_token"]
assert len(tok) >= 32
assert client.get("/api/sync/local-config", headers={{"X-StudioFlow-Sync-Proxy": "1"}}).status_code == 403
assert client.get("/api/sync/info", headers={{"Authorization": "Bearer invalid"}}).status_code == 401

headers = {{"Authorization": f"Bearer {{tok}}"}}
assert client.get("/api/sync/info", headers=headers).json()["track_count"] == 1

manifest = client.get("/api/sync/manifest", headers=headers).json()
assert len(manifest["tracks"]) == 1
assert manifest["tracks"][0]["audio_size_bytes"] == len(audio_bytes)

# Bit-identical zero-compression audio
dl = client.get("/api/sync/tracks/track-sync-1/audio", headers=headers)
assert dl.status_code == 200
assert hashlib.sha256(dl.content).hexdigest() == expected_sha
r206 = client.get("/api/sync/tracks/track-sync-1/audio", headers={{**headers, "Range": "bytes=0-255"}})
assert r206.status_code == 206 and len(r206.content) == 256

# Thumbnail resized <= 320x320
cov = client.get("/api/sync/tracks/track-sync-1/cover", headers=headers)
assert cov.status_code == 200
im = Image.open(io.BytesIO(cov.content))
assert im.size == (320, 320)

# Token regeneration revokes old token
cfg2 = client.post("/api/sync/regenerate-token").json()
assert cfg2["sync_token"] != tok
assert client.get("/api/sync/info", headers=headers).status_code == 401
assert client.get("/api/sync/info", headers={{"Authorization": f"Bearer {{cfg2['sync_token']}}"}}).status_code == 200

# Tombstone recorded automatically on track deletion
with db_session() as conn:
    conn.execute("DELETE FROM tracks WHERE id = 'track-sync-1'")
m2 = client.get("/api/sync/manifest", headers={{"Authorization": f"Bearer {{cfg2['sync_token']}}"}}).json()
assert "track-sync-1" in m2["deleted_track_ids"]

# /connect HTML
html_resp = client.get("/connect?host=http%3A%2F%2F192.168.1.9%3A8765&token=abc123")
assert html_resp.status_code == 200
assert "studioflow://pair?host=" in html_resp.text
assert "StudioFlow-Mobile.apk" in html_resp.text
print("SYNC_UNIT_OK")
"""
            import subprocess
            proc = subprocess.run(
                [sys.executable, "-c", script],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("SYNC_UNIT_OK", proc.stdout)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
