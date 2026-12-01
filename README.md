<div align="center">

# StudioFlow

**Local-First Offline Musician Audio Player & AI Analysis Suite**

Standalone Windows desktop app and local web suite featuring ad-free offline playback, YouTube/Spotify URL import, real-time pitch & speed practice tools, beat-synced 170-class chord & key modulation detection, multilingual synced lyrics, 3-stage 6-stem mixing, on-demand sheet music engraving, and adaptive offline AI library organization.

[![Electron](https://img.shields.io/badge/Electron-Desktop%20App-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Next.js](https://img.shields.io/badge/Next.js-15-000000?style=flat-square&logo=next.js)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Python%203.12-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![PyTorch](https://img.shields.io/badge/PyTorch-CUDA%20%2F%20CPU-EE4C2C?style=flat-square&logo=pytorch&logoColor=white)](https://pytorch.org/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

</div>

---

## Features

### Playback & Practice Deck
- **100% Offline Audio Engine:** HTTP Range streaming for instant seeking across `.mp3`, `.wav`, `.m4a`, `.flac`, and `.ogg`.
- **Cached Waveform & A-B Looping:** Pre-computed ~1000-point waveform peaks rendered via WaveSurfer.js with visual A-B loop markers, repeat/shuffle, and keyboard shortcuts (`Space`, `←/→`, `L`, `M`).
- **Real-Time Pitch Transpose & Speed:** High-clarity Rubber Band pitch transposition (`-12` to `+12` semitones) with automatic LRU/TTL cache cleanup, plus native pitch-preserving speed control (`0.50x`–`1.50x`).
- **Native Desktop Shell:** Standalone Electron desktop window with remembered size/position, single-instance lock, resizable 3-pane workspace, Light / Dark / System themes, fanned 3-cover queue stack, and custom hover tooltips.

### Chords, Modulation & Synced Lyrics
- **Dual-Mode Chord Persistence (`Normal` + `Detailed`):**
  - **Normal Mode:** Fast `beat_this` tempo/downbeat tracking + **BTC 170-class** harmonic recognition + Viterbi key & modulation detection.
  - **Detailed Mode:** Hybrid Demucs harmonic/bass isolation + CQT extended chord refinement + isolated bass-stem slash inversions (`C/E`, `G/B`, `Am7/G`).
  - Both modes persist side-by-side in SQLite for instant `0ms` switching.
- **Combined Chords + Lyrics Workspace:** Beat-synced Chordify grid (Horizontal or Vertical auto-scroll), dynamic chord transposition with `♯/♭` enharmonic toggle, fine sync trim (`±50ms`), and actively highlighted `Intro` / `Instrumental` / `Outro` cues.
- **Multilingual Synced Lyrics:** Instant LRCLIB search & auto-fetch plus offline `faster-whisper` transcription (with optional user-supplied reference lyrics) and `.lrc` / `.txt` export.

### 6-Stem Separation, Mixer & Sheet Music
- **3-Stage Precision Stem Cascade:** Separates tracks into 6 sample-locked lossless `.flac` stems (`Vocals`, `Drums`, `Bass`, `Piano`, `Guitar`, `Other`) using BS-RoFormer (12.97 SDR) → Demucs `htdemucs_ft` → BS-RoFormer-SW (with Fast single-pass `htdemucs_6s` option), running in an isolated worker subprocess so playback and UI never freeze.
- **Live Web Audio 6-Stem Mixer:** Tactile volume faders, Mute, Solo, practice presets (*No Vocals*, *No Piano*, *No Guitar*, *No Drums*, *Instrumental*), and selective stem download (`.mp3` / `.wav`, merged mix or `.zip`).
- **On-Demand Instrument Sheet Music:** Transcribes Piano, Vocals, Guitar, Bass, Other, or Full Mix via `basic-pitch` ONNX and engraves readable notation with `music21` + OpenSheetMusicDisplay, exporting directly to **PDF**, **MusicXML**, and **MIDI**.

### Library Management & Adaptive Offline AI Organization
- **Complete Playlists & Auto-Playlist Import:** Create, edit, reorder, and delete playlists with automatic 2×2 artwork mosaics. Importing any YouTube or Spotify playlist URL via `yt-dlp` / `spotdl` automatically creates and links a matching StudioFlow playlist in exact source order without duplicating audio files.
- **Smart Individual Artist Splitting:** Preserves full track credits while indexing individual artists cleanly (`Yovie Widianto, Tulus, Glenn Fredly` → 3 individual profiles) with an allowlist protecting singular band names (`Earth, Wind & Fire`, `Simon & Garfunkel`, `Tyler, The Creator`, etc.).
- **Liked Songs & Adaptive Offline AI Auto-Genre:** Persistent favorites plus offline zero-shot **CLAP** (`laion/clap-htsat-unfused`) + **Few-Shot Audio Embedding Memory** + **Individual Artist Affinity** learning across 15 curated categories AND custom user-typed genres, strictly locking manual edits during `Re-classify AI`.

---

## Standalone Desktop App (Windows)

### Installing & Persistent User Library
1. Download and run **`StudioFlow-Setup-<version>.exe`** from [GitHub Releases](https://github.com/bryandirly/studioflow/releases).
2. **Clean Out-of-the-Box Distribution:** Fresh installers contain **zero** preloaded songs, databases, or AI models. Heavy AI weights download lazily on demand into your persistent library folder and work 100% offline afterward.
3. **Persistent Library Location (`STUDIOFLOW_DATA_DIR`):**
   - By default, all your songs, playlists, SQLite database (`studioflow.db`), chords, lyrics, stems, sheet music, and cached AI models are stored outside the app installer in **`%APPDATA%\StudioFlow\storage`**.
   - Updating, reinstalling, or deleting the local dev repository **never** touches your library.
   - To link an existing library on another drive/folder, open **Settings → System → Library Folder → Change / Link Folder**.
4. **Standalone Local Audio Engine Runtime:**
   - StudioFlow launches its bundled FastAPI engine silently on a local loopback port (`windowsHide: true`, zero terminal windows) using either:
     - Native Windows runtime at `%LOCALAPPDATA%\StudioFlow\runtime\venv` (one-click installer included on first launch), or
     - Standalone WSL2 CUDA runtime at `~/.local/share/studioflow/venv`.

### Differential Auto-Updating (`.blockmap` In-Place Patching)
- StudioFlow uses `electron-updater` with NSIS `differentialPackage: true` (`.exe` + `.blockmap` + `latest.yml`) and a fixed Windows installation GUID.
- Updates check GitHub Releases silently on launch (with zero popups when offline), download **only changed binary blocks**, and patch in place without affecting `%APPDATA%\StudioFlow\storage`.
- You can also check manually anytime under **Settings → System → Updates**.

---

## Future Patch & Release Workflow (Developer Guide)

Whenever you want to add a feature or ship a patch—even if you deleted the local dev workspace earlier:

```bash
# 1. Clone (or pull) the clean repository
git clone https://github.com/bryandirly/studioflow.git
cd studioflow

# 2. Install frontend & Electron dependencies
cd frontend && npm install
cd ../electron && npm install
cd ..

# 3. Make edits, verify TypeScript, and bump version in package.json + electron/package.json
npm run typecheck

# 4. Build static frontend export + Windows NSIS differential installer (.exe + .blockmap + latest.yml)
npm run electron:build

# 5. (Optional) Publish directly to GitHub Releases (requires GH_TOKEN environment variable)
# npm run electron:publish
```

Built installers are output to `electron/dist/` (`StudioFlow-Setup-<version>.exe`, `StudioFlow-Setup-<version>.exe.blockmap`, `latest.yml`). Uploading those three files to a GitHub Release enables automatic differential delta updates for all installed desktop clients.

---

## Local Web Development Setup

### Prerequisites
- **Python 3.10+** (3.12 recommended)
- **Node.js 20+** and `npm`
- **FFmpeg** available on `PATH`
- *(Optional)* **NVIDIA GPU with CUDA** for accelerated chord detection, lyrics transcription, 3-stage stem separation, and CLAP genre classification (automatically falls back to CPU when CUDA is unavailable).

### Manual Terminals
```bash
# Terminal 1 — Backend (uses ./storage by default, or set STUDIOFLOW_DATA_DIR)
cd backend
python -m venv .venv
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
# Linux / macOS / WSL: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

```bash
# Terminal 2 — Frontend Dev Server
cd frontend
npm install
npm run dev
```

Open **http://localhost:3000** in your browser, or double-click **`start-studioflow.bat`** on Windows.

---

## Project Structure

```text
├── backend/
│   ├── app/
│   │   ├── routers/        # FastAPI endpoints (tracks, playlists, artists, genres, analysis, lyrics, stems, sheets, downloads, storage)
│   │   ├── services/       # Lazy-loaded audio, adaptive genre, ML, metadata, peaks, artist parser & cache services
│   │   ├── workers/        # Isolated subprocess workers (non-blocking stem separation)
│   │   ├── config.py       # STUDIOFLOW_DATA_DIR resolution, portable paths, offline model caches
│   │   └── database.py     # SQLite WAL setup, portable-path migrations & performance indexes
│   ├── tests/              # Isolated backend unit tests (adaptive genre learning & slim payloads)
│   └── requirements.txt
├── frontend/
│   ├── next.config.ts      # Static export (output: "export") for lean Electron packaging
│   └── src/
│       ├── app/            # Next.js App Router shell & dynamic view loading
│       ├── components/     # Sidebar, TrackList, PlayerBar, RightPanel, Settings (Library Folder & Updates), Musician views
│       ├── context/        # PlayerCoreContext, PlaybackTimeContext, ThemeContext, ToastContext
│       └── lib/            # Dynamic API base URL resolver, chord transposer, stem Web Audio engine
├── electron/
│   ├── main.js             # Desktop window, single-instance lock, desktop-config.json, static loopback UI server
│   ├── preload.js          # Strict contextIsolation bridge (window.studioflowDesktop)
│   ├── backendManager.js   # Silent external Python runtime discovery (Windows venv / WSL2 CUDA) & port manager
│   ├── updater.js          # Differential GitHub Releases updater (electron-updater)
│   ├── splash.html         # Minimal offline startup screen & first-run runtime setup trigger
│   ├── electron-builder.yml# Lean NSIS x64 packaging (maximum compression, locale pruning, .blockmap)
│   └── scripts/            # afterPack.js (locale/artifact pruning) & setup-runtime.ps1
├── package.json            # Root scripts (electron:dev, electron:build, electron:publish)
├── PRD.md                  # Full product requirements & Phase 1–6 specifications
└── LICENSE                 # MIT License
```

---

## Roadmap

- [x] **Phase 1:** Offline Music Player, Local Upload, SQLite Library, WaveSurfer.js Waveform & A-B Loop
- [x] **Phase 2:** YouTube (`yt-dlp`) & Spotify (`spotdl`) URL Downloader + Async Job Queue
- [x] **Phase 3:** Rubber Band Pitch Transpose, Speed Control, `beat_this` Tempo/Modulation, BTC 170-Class Chords & Multilingual AI/LRCLIB Lyrics
- [x] **Phase 4:** 3-Stage 6-Stem Separation & Live Web Audio Mixer, Selective Stem Export & On-Demand Sheet Music (PDF / MusicXML / MIDI)
- [x] **Phase 5:** Complete Playlists + Auto-Playlist Import, Smart Individual Artist Splitting, Liked Songs, Adaptive Offline AI Auto-Genre (Few-Shot Embedding Learning), Dual-Mode Chord Persistence & Pre-Electron Performance Optimization
- [x] **Phase 6:** Pre-Electron Size Optimization, Standalone Electron Windows Desktop App, Portable Persistent Library (`%APPDATA%\StudioFlow\storage`) & Differential GitHub Releases Auto-Updating (`.blockmap`)

---

## License

Distributed under the MIT License. See [`LICENSE`](LICENSE) for details.
