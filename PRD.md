# PRD: StudioFlow — Offline Musician Audio Player & Analysis Suite

## 1. Product Overview
**StudioFlow** is a local-first, offline-capable web application designed for musicians and avid listeners. It solves two core problems:
1. **Ad-free, Offline Listening:** Store and play music locally without ads or an active internet connection, supporting both manual file uploads and URL imports from YouTube and Spotify.
2. **Musician Practice & Transcription Toolkit:** Analyze songs locally to detect tempo, time signature, complex chords (170-class vocabulary), and time-synced multilingual lyrics, plus real-time pitch transposition, speed control, selective instrument stem separation, and MIDI export for creating sheet music.

**Application Language:** Strictly **English** for all UI labels, tooltips, notifications, and error messages.

---

## 2. System Architecture & Tech Stack
The application runs locally on the user's computer (accessible via desktop browser and optionally via local Wi-Fi on mobile browsers).

### Frontend (`/frontend`)
- **Framework:** Next.js (App Router) with TypeScript
- **Styling:** Tailwind CSS (clean, minimalist, high-contrast UI with Light & Dark mode)
- **Audio Visualization:** `wavesurfer.js` (interactive waveform seekbar & A-B loop regions)
- **Real-time Pitch & Tempo Engine:** Web Audio API + `soundtouchjs` (real-time pitch shifting without tempo change, and playback speed control without pitch change)
- **State & Data Fetching:** React Hooks / TanStack Query (or native `fetch` with clean polling for background jobs)

### Backend (`/backend`)
- **Framework:** Python 3.10+ with FastAPI and Uvicorn
- **Database:** SQLite (`SQLAlchemy` or `sqlite3`) stored at `/storage/studioflow.db`
- **Local File Storage:**
  - `/storage/audio/` — Original uploaded or downloaded audio files
  - `/storage/stems/` — Separated instrument audio stems
  - `/storage/midi/` — Exported `.mid` files for sheet music
  - `/storage/models/` — Cached ML model weights so inference works 100% offline after initial setup
- **Core Audio & ML Libraries:**
  - **Media Processing:** `FFmpeg` (required system binary)
  - **URL Downloading:** `yt-dlp` (YouTube) and `spotdl` (Spotify metadata matching & audio download, with `yt-dlp` search fallback)
  - **Beat, BPM & Time Signature Detection:** `beat_this` (PyTorch neural beat & downbeat tracker)
  - **Complex Chord Detection:** **BTC (Bi-directional Transformer for Chord Recognition)** configured with the **170-class large vocabulary (`large_voca`)** supporting Major, Minor, Diminished, Augmented, Sus2, Sus4, 6, m6, 7, Maj7, m7, mMaj7, Dim7, and Half-diminished (`m7b5`)
  - **Multilingual Synced Lyrics Detection:** `faster-whisper` (CTranslate2 Whisper engine) with automatic language detection across all supported languages and timestamped segments
  - **Stem Separation:** `demucs` (model `htdemucs_6s`: Vocals, Piano, Bass, Drums, Guitar, Other)
  - **Audio-to-MIDI Conversion:** `basic-pitch` (Spotify) for converting isolated stems into `.mid` files for sheet music software (e.g., MuseScore)

---

## 3. Phased Development Plan

### Phase 1: Offline Music Player & Local Library (MVP)
- **Manual Upload:** Drag-and-drop or file picker supporting `.mp3`, `.wav`, `.m4a`, `.flac`, and `.ogg`.
- **Metadata Extraction:** Automatically read ID3/audio tags (title, artist, album, duration, cover art) using `mutagen`; allow manual metadata editing.
- **Local Library & Playlists:** Searchable track list, create/edit/delete playlists, play queue, shuffle, and repeat modes.
- **Core Audio Player:**
  - Interactive waveform seekbar (`wavesurfer.js`).
  - Play/Pause, Previous/Next, Volume/Mute.
  - **A-B Loop:** Set start (`A`) and end (`B`) markers on the waveform to continuously loop difficult sections for practice.
  - Keyboard shortcuts: `Space` (Play/Pause), `Left/Right Arrow` (Seek 5s), `L` (Toggle A-B Loop).
- **100% Offline Verification:** All playback and library browsing must function with zero internet connectivity.

### Phase 2: YouTube & Spotify URL Downloader
- **Import Modal:** Single URL input field with automatic source detection (YouTube video/playlist URL or Spotify track/playlist URL).
- **Download Engine:**
  - YouTube URLs download best-quality audio via `yt-dlp` and convert/tag cleanly via `FFmpeg`.
  - Spotify URLs resolve track metadata via `spotdl` (or metadata lookup + `yt-dlp` audio match) and save locally with artwork and tags.
- **Background Job Queue:** Downloads run asynchronously in FastAPI background workers so the UI stays responsive.
- **Progress Tracking:** Dedicated Downloads/Jobs drawer showing live status (`Queued`, `Downloading`, `Processing`, `Completed`, `Failed`) with percentage progress and clear error messages.

### Phase 3: Musician Toolkit — Transpose, Beat/Chord Detection & Multilingual Lyrics
- **Real-time Pitch Transpose:** Slider and `-1 / +1` buttons ranging from `-12` to `+12` semitones without altering tempo. Includes a quick `Reset (0)` button.
- **Real-time Speed Control:** Playback rate adjustment from `0.50x` to `1.50x` (in `0.05x` increments) while preserving pitch.
- **Automatic Beat, Tempo & Time Signature Analysis:**
  - Triggered via an **"Analyze Chords & Tempo"** button per track (runs as a background job).
  - Uses `beat_this` to detect BPM, exact beat timestamps, and downbeat (beat 1 of each measure) timestamps.
  - Infers time signature automatically (e.g., `4/4`, `3/4`, `6/8`) from beat counts between consecutive downbeats, with a manual UI override option if a rubato song needs adjustment.
- **BTC 170-Class Chord Detection (Beat-Synchronized):**
  - Runs the **BTC (`large_voca`)** model on the track to recognize complex chords (`maj`, `min`, `dim`, `aug`, `sus2`, `sus4`, `6`, `m6`, `7`, `maj7`, `m7`, `minmaj7`, `dim7`, `hdim7`/`m7b5`).
  - Aligns/quantizes predicted chord intervals onto the detected beat/downbeat grid so chord changes snap cleanly to musical beats.
  - **Synchronized Measure Grid UI:** Displays chords inside measure boxes grouped by time signature. The active beat/chord highlights dynamically during playback, and clicking any chord jumps playback to that beat.
  - **Dynamic Chord Transposition:** When the user shifts pitch (e.g., `+2` semitones), every displayed chord symbol automatically transposes harmonically in real time (with preference toggle for sharps `#` vs. flats `b`).
- **Automatic Multilingual Synced Lyrics Detection:**
  - Triggered via a **"Detect Lyrics"** button per track (runs as a background job).
  - Uses `faster-whisper` (`small` or `medium` model configurable in Settings, defaulting to `small` on CPU and `medium` on GPU) with automatic language detection (`language=None`) so it works on English, Indonesian, Japanese, Korean, Mandarin, Spanish, or any other language.
  - Displays the detected language badge alongside time-synced lyrics lines.
  - **Interactive Lyrics View:** Highlights the currently sung line in real time during playback, auto-scrolls smoothly, allows clicking any line to seek to that timestamp, allows manual text edits to fix misheard words, and supports exporting lyrics as `.lrc` or `.txt`.

### Phase 4: Selective Stem Separation & MIDI Export (Sheet Music Prep)
- **Stem Separation Panel:** Triggered via a **"Separate Stems"** button per track.
- **Instrument Selection:** Before running or exporting, users check which stems they want to keep/export from Demucs `htdemucs_6s`:
  - `Vocals`
  - `Piano`
  - `Bass`
  - `Drums`
  - `Guitar`
  - `Other` (strings, synths, brass, etc.)
- **Multi-Track Stem Mixer:**
  - Synchronized playback of all separated stems together.
  - Individual **Volume slider**, **Mute (M)**, and **Solo (S)** buttons per instrument.
  - Still compatible with A-B Loop, Speed Control, and Pitch Transpose.
- **Download Individual Stems:** One-click download of any selected stem as `.wav` or `.mp3`.
- **Enhanced Lyrics Option:** If the `Vocals` stem exists, offer a toggle to run **"Detect Lyrics (Vocals Only)"** using the isolated vocal file for noticeably cleaner transcription.
- **Audio-to-MIDI Export for Sheet Music:**
  - Provide a **"Convert to MIDI"** button next to each stem (especially useful for `Piano`, `Bass`, `Guitar`, or `Vocals`).
  - Uses Spotify `basic-pitch` to transcribe the isolated stem into a standard `.mid` file stored in `/storage/midi/` and engraves interactive MusicXML sheet music via `music21` + OpenSheetMusicDisplay with PDF / MusicXML / MIDI export.

### Phase 5: Complete Library Management, Smart Artists, Auto-Genre, Dual Chords & Pre-Electron Optimization
- **Complete Persistent Playlists & Auto-Playlist Import:**
  - Full SQLite CRUD (`name`, `description`, `updated_at`), automatic 2×2 artwork mosaics, custom track ordering, and **"Add to Playlist"** menus across every view.
  - Importing any YouTube or Spotify playlist URL automatically creates (or updates) a matching StudioFlow playlist in exact source track order, linking existing library tracks without duplicating audio files.
- **Smart Individual Artist Splitting:**
  - Preserves full track artist credits while indexing each contributing artist individually (splitting `, `, `feat.`, `ft.`, `&`, `x`, `/`, `;`, `with`, and parenthesized features) with a curated allowlist protecting singular band names (`Earth, Wind & Fire`, `Simon & Garfunkel`, `Tyler, The Creator`, etc.) and clickable individual artist links throughout the UI.
- **Liked Songs & 15-Category Offline AI Auto-Genre / Mood Classification:**
  - Persistent Liked Songs (`is_liked`, `liked_at`) with Heart toggles across Track rows, Player Bar, and Now Playing, plus a pinned Sidebar view.
  - Curated 15-category English taxonomy (`Pop`, `Heartbreak / Sad`, `Romantic / Chill`, `K-Drama OST`, `Worship / Praise`, `Soundtrack / Cinematic`, `R&B / Soul`, `Jazz / Neo-Soul`, `Acoustic / Folk`, `Indie / Alternative`, `Rock`, `Classical / Instrumental`, `Hip-Hop / Rap`, `Electronic / Lo-Fi`, `Upbeat / Energetic`) powered offline by lazy-loaded zero-shot **CLAP** (`laion/clap-htsat-unfused`, cached in `/storage/models/clap/`) + `librosa`/ID3 fallback + local metadata/lyrics context boost, strictly protecting manual edits.
- **Dual-Mode Chord Persistence (`Normal` + `Detailed` Side-by-Side):**
  - Stores both `normal` and `detailed` chord analyses per track in `track_chord_analyses` so toggling between modes switches instantaneously (`0ms`) without losing or overwriting either result.
- **Pre-Electron Performance & Storage Optimization:**
  - Zero heavy top-level DSP/ML imports on backend boot, SQLite WAL + query indexes, cached ~1000-point waveform peaks (`storage/cache/peaks/{track_id}.json`), cover art optimization (max `600×600` JPEG `q=85` + `ETag`/`304`), `next/dynamic` code-splitting, `optimizePackageImports`, and `PlaybackTimeContext` isolation with memoized track rows.

### Phase 6: Standalone Electron Desktop App, Portable Persistent Library & Differential Auto-Updating
- **Lean Static Desktop Packaging (`/electron`):**
  - Static Next.js export (`output: "export"`, `productionBrowserSourceMaps: false`) served over loopback HTTP by Electron's main process (zero bundled Next.js Node runtime).
  - `electron-builder` NSIS x64 installer with `asar: true`, `compression: "maximum"`, non-English Chromium locale `.pak` pruning, and strict exclusion of all local songs, databases, AI models, and `.venv` folders.
- **External Portable User Library (`STUDIOFLOW_DATA_DIR`):**
  - All user tracks, SQLite DB, lyrics, dual-mode chords, stems, sheets, waveform peaks, and lazy-downloaded ML models live strictly outside the installer and dev repo in `%APPDATA%\StudioFlow\storage` (or any folder linked via **Settings → System → Library Folder**), with automatic relative POSIX path normalization in SQLite.
- **Decoupled Silent Backend Runtime:**
  - Bundled FastAPI source (`resources/backend/`) launched silently (`windowsHide: true`) via a standalone external Python runtime (`%LOCALAPPDATA%\StudioFlow\runtime\venv` on Windows or `~/.local/share/studioflow/venv` on WSL2) on a dynamically chosen free loopback port, with clean process-tree teardown on quit.
- **Differential In-Place Auto-Updating:**
  - Fixed `appId` (`com.studioflow.desktop`) and NSIS GUID with `differentialPackage: true` (`.exe` + `.blockmap` + `latest.yml`) powered by `electron-updater` against GitHub Releases, silent offline-safe startup checks, and a calm **Settings → Updates** panel + dismissible update bar.

---

## 4. Database Schema (SQLite)
Keep the schema clean and normalized:
- `tracks`: `id`, `title`, `artist`, `album`, `duration_sec`, `file_path`, `cover_path`, `source_type` (`upload`/`youtube`/`spotify`), `source_url`, `bpm`, `time_signature`, `detected_language`, `is_liked`, `liked_at`, `genre`, `genre_confidence`, `genre_source`, `active_chord_mode`, `created_at`
- `playlists`: `id`, `name`, `description`, `cover_path`, `created_at`, `updated_at`
- `playlist_tracks`: `playlist_id`, `track_id`, `position`, `added_at`
- `track_chord_analyses`: `(track_id, mode)` storing dual `normal` & `detailed` BPM, time signature, key modulations, beats, downbeats, and chords side-by-side (plus legacy `track_analysis` mirror)
- `track_lyrics`: `track_id`, `synced_lyrics`, `plain_lyrics`, `segments_json`, `lyrics_source`, `lyrics_offset_ms`, `detected_language`, `updated_at`
- `track_stems`: `track_id`, `model_name`, `separation_quality`, `pipeline_label`, `stems_json`, `status`, `error`, `created_at`, `updated_at`
- `track_sheets`: `id`, `track_id`, `instrument`, `musicxml_path`, `midi_path`, `engine`, `clef_layout`, `created_at`
- `jobs`: `id`, `track_id` (nullable), `job_type`, `status`, `progress` (`0-100`), `message`, `created_at`, `updated_at`

---

## 5. Core API Contract (Backend)
- `GET /api/health` — Returns server status, GPU/CUDA availability, and installed binary status (`ffmpeg`, `yt-dlp`, `spotdl`).
- `GET /api/tracks` (supports `?q=`, `?playlist_id=`, `?artist=`, `?liked=true`, `?genre=`), `POST /api/tracks/upload`, `PATCH /api/tracks/{id}`, `DELETE /api/tracks/{id}`
- `POST /api/tracks/{id}/like` & `PATCH /api/tracks/{id}/like` — Toggle or explicitly set Liked Songs state.
- `GET /api/tracks/{id}/stream` (HTTP Range), `GET /api/tracks/{id}/cover` (`ETag` + `304`), `GET /api/tracks/{id}/peaks` (cached waveform peaks).
- `GET /api/artists` & `GET /api/artists/{artist_name}/tracks` — Smart individual artist aggregation & exact artist matching.
- `GET /api/playlists`, `POST /api/playlists`, `GET /api/playlists/{id}`, `PATCH /api/playlists/{id}`, `DELETE /api/playlists/{id}`, `POST /api/playlists/{id}/tracks`, `DELETE /api/playlists/{id}/tracks/{track_id}`, `PUT /api/playlists/{id}/reorder`.
- `GET /api/genres`, `GET /api/genres/taxonomy`, `POST /api/tracks/{id}/classify-genre`, `POST /api/library/classify-genres`.
- `POST /api/downloads` — Accepts `{ "url": "..." }` (auto-creates matching playlists for YouTube & Spotify playlist URLs).
- `POST /api/tracks/{id}/analyze-chords?mode=normal|detailed`, `GET /api/tracks/{id}/analysis?mode=...`, `PATCH /api/tracks/{id}/analysis/mode`.
- `POST /api/tracks/{id}/transcribe-lyrics`, `GET/PUT/DELETE /api/tracks/{id}/lyrics`, `PATCH /api/tracks/{id}/lyrics/offset`, `GET /api/lyrics/search`.
- `POST /api/tracks/{id}/stems/separate`, `GET/DELETE /api/tracks/{id}/stems`, `GET /api/tracks/{id}/stems/{stem}/stream`, `POST /api/tracks/{id}/stems/download`.
- `GET /api/tracks/{id}/sheets`, `POST /api/tracks/{id}/sheets/generate`, `GET /api/tracks/{id}/sheets/{instrument}/musicxml`, `GET /api/tracks/{id}/sheets/{instrument}/midi`.
- `GET /api/jobs`, `GET /api/jobs/{job_id}`, `DELETE /api/jobs/finished`, `GET /api/storage/cache`, `POST /api/storage/cache/clear`.

---

## 6. UI/UX Design Principles
- **Layout:** Left sidebar (Library, Playlists, Downloads/Jobs, Settings), main workspace (Track view with tabs: **Chords & Grid**, **Lyrics**, **Stems & MIDI**), and a persistent bottom audio player bar with waveform, transpose, speed, and A-B loop controls.
- **Visual Style:** Clean, minimalist, high-contrast typography (inspired by modern studio tools like Notion/Linear). Avoid visual clutter or unnecessary animations.
- **Hardware Transparency:** Display a subtle badge in Settings showing whether AI tasks are running on **GPU (CUDA)** or **CPU**, along with estimated processing speed.
