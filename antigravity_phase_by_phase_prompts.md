# Antigravity Phase-by-Phase Execution Prompts

Use this guide to build **StudioFlow** step by step inside Google Antigravity.
- Use **Planning Mode** at the start of every Phase to review `implementation_plan.md` before approving code execution.
- Switch to **Fast Mode** only for small UI tweaks, color adjustments, or quick bug fixes.
- **Important:** After each Phase works cleanly, ask Antigravity to make a Git commit (checkpoint), then open a **new chat session** before starting the next Phase.

---

## Phase 1 Prompt — Offline Music Player & Library (MVP)
*(Mode: **Planning Mode**)*

```text
Read PRD.md and AGENTS.md thoroughly.

Create an implementation plan (`implementation_plan.md`) ONLY for Phase 1 (Offline Music Player & Local Library). Do not implement Phase 2, 3, or 4 yet.

Scope for Phase 1:
1. Initialize the monorepo structure: `/frontend` (Next.js App Router, TypeScript, Tailwind CSS), `/backend` (Python FastAPI with `.venv`), `/storage`, and `.gitignore`.
2. Set up the SQLite database (`tracks`, `playlists`, `playlist_tracks`, `jobs` tables) and `/api/health` endpoint (including FFmpeg check).
3. Implement manual audio file upload (`.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`) with metadata extraction via `mutagen`, local file saving to `/storage/audio`, and HTTP Range audio streaming.
4. Build the clean, English-only minimalist UI (Light & Dark mode toggle) with:
   - Library view with search and playlist management.
   - Persistent bottom player using `wavesurfer.js` with waveform seeking, volume, queue controls, keyboard shortcuts, and working A-B Loop markers.

Wait for my review of the plan before writing code.
```

---

## Checkpoint Prompt (Run After Every Completed Phase)
*(Mode: **Fast Mode**)*

```text
Everything in this phase works as expected. Please update `/backend/requirements.txt`, check that `.gitignore` excludes `/storage` and `.venv`, and create a clean Git commit summarizing what we completed in this phase.
```

---

## Phase 2 Prompt — YouTube & Spotify URL Downloader
*(Mode: **Planning Mode** — Start in a **New Chat Session**)*

```text
Read PRD.md and AGENTS.md. Phase 1 is complete and committed.

Create an implementation plan ONLY for Phase 2 (YouTube & Spotify URL Downloader). Do not touch Phase 3 or 4 yet.

Scope for Phase 2:
1. Install and configure `yt-dlp` and `spotdl` in `/backend/.venv` and expose their availability in `/api/health`.
2. Build an asynchronous background job worker in FastAPI backed by the SQLite `jobs` table so downloads never block the server.
3. Implement `POST /api/downloads` supporting:
   - YouTube track/video URLs via `yt-dlp` (extracting best audio, converting cleanly with FFmpeg, embedding title/artist/thumbnail).
   - Spotify track URLs via `spotdl` (with clean fallback to metadata search + `yt-dlp` if needed).
4. Once downloaded, automatically save the file to `/storage/audio` and insert it into the `tracks` library table.
5. Add an "Import from URL" modal and a live "Downloads / Jobs" status drawer in the frontend UI showing progress (`Queued`, `Downloading`, `Processing`, `Completed`, `Failed`) with readable error feedback.

Wait for my approval of the plan before implementing.
```

---

## Phase 3 Prompt — Transpose, Beat/Time Signature, BTC Chord Detection & Multilingual Lyrics
*(Mode: **Planning Mode** — Start in a **New Chat Session**)*

```text
Read PRD.md and AGENTS.md. Phases 1 and 2 are complete and committed.

Create an implementation plan ONLY for Phase 3 (Musician Toolkit: Real-time Transpose/Speed, Beat/Time Signature, BTC 170-Class Chord Detection, and Multilingual Synced Lyrics). Do not implement Phase 4 yet.

Scope for Phase 3:
1. Frontend Audio Controls:
   - Integrate `soundtouchjs` (or Web Audio pitch-shifting pipeline compatible with our player) for real-time Pitch Transpose (`-12` to `+12` semitones without tempo change) and Playback Speed (`0.50x` to `1.50x` without pitch change).
2. Backend Hardware & Model Caching Setup:
   - Auto-detect CUDA GPU vs. CPU fallback and store all downloaded ML model weights inside `/storage/models` so inference runs offline after initial download.
3. Automatic Beat, BPM, Time Signature & BTC Chord Pipeline (`POST /api/tracks/{id}/analyze-chords`):
   - Run as a background job with progress updates.
   - Use `beat_this` to detect BPM, beats, and downbeats, and infer the time signature (e.g., 4/4, 3/4, 6/8).
   - Integrate the **BTC (Bi-directional Transformer) 170-class (`large_voca`)** chord recognition model to detect complex chords (Maj, Min, Dim, Aug, Sus2/4, 6, m6, 7, Maj7, m7, mMaj7, Dim7, m7b5).
   - Align/quantize chord boundaries cleanly onto the detected beat grid and save to `track_analysis`.
4. Multilingual Synced Lyrics Pipeline (`POST /api/tracks/{id}/detect-lyrics`):
   - Run `faster-whisper` as a background job with automatic language detection (`language=None`) to support any language with accurate segment timestamps.
   - Save detected language and timestamped segments to `track_lyrics`, plus endpoints to edit lyrics and export `.lrc` / `.txt`.
5. Frontend Musician Workspace (Tabs on the Track Page):
   - **Chords & Grid Tab:** Measure-by-measure chord grid synced to playback, click-to-seek on any beat, time signature override option, and automatic harmonic transposition of all displayed chord symbols whenever the Transpose slider changes (with `#` / `b` toggle).
   - **Lyrics Tab:** Detected language badge, auto-scrolling synced lyrics highlighting the current line, click-to-seek, inline edit mode, and `.lrc` / `.txt` export buttons.

Wait for my approval of the plan before implementing.
```

---

## Phase 4 Prompt — Selective Stem Separation & MIDI Export (Sheet Music Prep)
*(Mode: **Planning Mode** — Start in a **New Chat Session**)*

```text
Read PRD.md and AGENTS.md. Phases 1, 2, and 3 are complete and committed.

Create an implementation plan for Phase 4 (Selective Stem Separation, Multi-Track Mixer, Vocals-Only Lyrics Option, and Audio-to-MIDI Export).

Scope for Phase 4:
1. Backend Stem Separation (`POST /api/tracks/{id}/separate-stems`):
   - Install and integrate `demucs` using the `htdemucs_6s` model (Vocals, Piano, Bass, Drums, Guitar, Other) with GPU auto-detection and CPU fallback.
   - Allow the user to choose which stems to keep/save into `/storage/stems/{track_id}/` and record them in `track_stems`.
   - Run asynchronously via the `jobs` queue with progress reporting.
2. Vocals-Only Lyrics Enhancement:
   - Update `POST /api/tracks/{id}/detect-lyrics` so if a separated `vocals` stem exists, the user can run `faster-whisper` directly on the isolated vocals track for higher accuracy.
3. Audio-to-MIDI Conversion (`POST /api/stems/{stem_id}/to-midi`):
   - Integrate Spotify `basic-pitch` to convert any individual stem (e.g., Piano, Bass, Guitar, Vocals) into a `.mid` file saved in `/storage/midi/` with a one-click download endpoint ready for MuseScore or other sheet music software.
4. Frontend Stems & MIDI Tab:
   - Instrument selection checkboxes before starting separation.
   - Synchronized Multi-Track Stem Mixer with per-stem Volume slider, Mute, and Solo buttons (compatible with Play/Pause, A-B Loop, Speed, and Transpose).
   - Per-stem buttons to Download Audio (`.wav`/`.mp3`) and Convert/Download MIDI (`.mid`).

Wait for my approval of the plan before implementing.
```

---

## Quick Recovery Prompt (If an Error Loops More Than 3 Times)
*(Mode: **Planning Mode**)*

```text
Stop patching this error incrementally. Analyze the root cause from scratch by checking the exact library versions, traceback logs, and architecture constraints in PRD.md. Propose a clean fix (or confirm if we should revert the last unstable change) before editing any files.
```
eof

Ketiga file di atas sudah lengkap dalam bahasa Inggris sesuai permintaanmu:
* **`PRD.md`**: Berisi arsitektur lengkap *offline-first* (Next.js + FastAPI + SQLite), pemutar musik dengan *waveform* & *A-B loop*, pengunduh URL YouTube/Spotify, *real-time transpose* & *speed*, deteksi tempo/birama (`beat_this`), deteksi chord kompleks 170 kelas (**BTC `large_voca`**), deteksi lirik otomatis segala bahasa lengkap dengan *timestamp* (`faster-whisper`), pemisahan instrumen selektif (`demucs htdemucs_6s`), hingga konversi *stem* ke file `.mid` (`basic-pitch`) untuk *music sheet*.
* **`AGENTS.md`**: Mengunci disiplin kerja Antigravity agar mengerjakan 1 fase saja per giliran, memastikan seluruh teks UI berbahasa Inggris, mendeteksi GPU/CPU otomatis, menyimpan *cache* model AI di `/storage/models` supaya tetap jalan 100% *offline* setelah unduhan awal, dan menjalankan proses berat di *background*.
* **`PROMPTS.md`**: Berisi *prompt* siap salin untuk setiap fase (Fase 1 sampai Fase 4), *prompt checkpoint* Git, serta *prompt* penyelamat jika suatu saat terjebak *error*.

**Langkah pakainya di Antigravity:**
1. Buat satu folder kosong di laptopmu (misalnya `studioflow`).
2. Simpan `PRD.md` dan `AGENTS.md` di dalam folder paling luar (*root*) tersebut (`PROMPTS.md` bisa ditaruh di sana juga atau cukup disimpan sebagai contekanmu).
3. Buka folder tersebut di Google Antigravity, aktifkan **Planning Mode**, lalu salin **Phase 1 Prompt** dari `PROMPTS.md` untuk memulai.