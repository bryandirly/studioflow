<div align="center">

# StudioFlow

**Local-First Offline Musician Audio Player & AI Analysis Suite**

Ad-free offline playback, YouTube/Spotify URL import, real-time pitch & speed practice tools, beat-synced 170-class chord & key modulation detection, multilingual synced lyrics, 3-stage 6-stem mixing, on-demand sheet music engraving, and offline AI library organization.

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
- **Native Studio Shell:** Resizable 3-pane desktop layout, Light / Dark / System themes, fanned 3-cover queue preview stack, full user & context queue management, and custom hover tooltips.

### Chords, Modulation & Synced Lyrics
- **Dual-Mode Chord Persistence (`Normal` + `Detailed`):**
  - **Normal Mode:** Fast `beat_this` tempo/downbeat tracking + **BTC 170-class** harmonic recognition + Viterbi key & modulation detection.
  - **Detailed Mode:** Hybrid Demucs harmonic/bass isolation + CQT extended chord refinement + isolated bass-stem slash inversions (`C/E`, `G/B`, `Am7/G`).
  - Both modes persist side-by-side in SQLite for instant `0ms` switching and side-by-side comparison.
- **Combined Chords + Lyrics Workspace:** Beat-synced Chordify grid (Horizontal or Vertical auto-scroll), dynamic chord transposition with `♯/♭` enharmonic toggle, fine sync trim (`±50ms`), and actively highlighted `Intro` / `Instrumental` / `Outro` cues.
- **Multilingual Synced Lyrics:** Instant LRCLIB search & auto-fetch plus offline `faster-whisper` transcription (optional user-supplied reference lyrics for accurate alignment) with `.lrc` / `.txt` export.

### 6-Stem Separation, Mixer & Sheet Music
- **3-Stage Precision Stem Cascade:** Separates tracks into 6 sample-locked lossless `.flac` stems (`Vocals`, `Drums`, `Bass`, `Piano`, `Guitar`, `Other`) using BS-RoFormer (12.97 SDR) → Demucs `htdemucs_ft` → BS-RoFormer-SW (with Fast single-pass `htdemucs_6s` option), running in an isolated worker subprocess so playback and UI never freeze.
- **Live Web Audio 6-Stem Mixer:** Tactile volume faders, Mute, Solo, practice presets (*No Vocals*, *No Piano*, *No Guitar*, *No Drums*, *Instrumental*), and selective stem download (`.mp3` / `.wav`, merged mix or `.zip`).
- **On-Demand Instrument Sheet Music:** Transcribes Piano, Vocals, Guitar, Bass, Other, or Full Mix via `basic-pitch` ONNX and engraves readable notation with `music21` + OpenSheetMusicDisplay, exporting directly to **PDF**, **MusicXML**, and **MIDI**.

### Library Management & Offline AI Organization
- **Complete Playlists & Auto-Playlist Import:** Create, edit, reorder, and delete playlists with automatic 2×2 artwork mosaics. Importing any YouTube or Spotify playlist URL via `yt-dlp` / `spotdl` automatically creates and links a matching StudioFlow playlist in exact source order without duplicating existing audio files.
- **Smart Individual Artist Splitting:** Preserves full track credits while indexing individual artists cleanly (`Yovie Widianto, Tulus, Glenn Fredly` → 3 individual profiles) with an allowlist protecting singular band names (`Earth, Wind & Fire`, `Simon & Garfunkel`, `Tyler, The Creator`, etc.).
- **Liked Songs & 15-Category Offline AI Auto-Genre:** Persistent favorites plus offline zero-shot **CLAP** (`laion/clap-htsat-unfused`) + acoustic/context classification across 15 curated categories (*Pop*, *Heartbreak / Sad*, *Romantic / Chill*, *K-Drama OST*, *Worship / Praise*, *Soundtrack / Cinematic*, *R&B / Soul*, *Jazz / Neo-Soul*, *Acoustic / Folk*, *Indie / Alternative*, *Rock*, *Classical / Instrumental*, *Hip-Hop / Rap*, *Electronic / Lo-Fi*, *Upbeat / Energetic*), strictly protecting manual edits.

---

## Architecture & Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS | 3-pane responsive studio UI, dynamic code-splitting, isolated playback timer |
| **Audio UI** | WaveSurfer.js, Web Audio API, OpenSheetMusicDisplay | Cached-peak waveform, 6-stem mixer routing, interactive sheet engraving |
| **Backend** | Python 3.12, FastAPI, Uvicorn | Non-blocking async job queue, Range streaming, lazy ML imports |
| **Database & Storage** | SQLite (WAL mode + indexes), Local `/storage` | Zero-cloud metadata, dual-mode analyses, lyrics, stems, peaks, cached models |
| **DSP & AI Models** | PyTorch (CUDA / CPU), `beat_this`, BTC 170-class, `faster-whisper`, BS-RoFormer + Demucs, `basic-pitch`, CLAP | 100% local offline audio intelligence cached inside `/storage/models` |
| **Media Tools** | FFmpeg, Rubber Band, `yt-dlp`, `spotdl`, `mutagen`, `music21`, Pillow | Audio conversion, pitch shifting, URL import, cover optimization, notation |

---

## Quick Start

### Prerequisites
- **Python 3.10+** (3.12 recommended)
- **Node.js 20+** and `npm`
- **FFmpeg** available on `PATH`
- *(Optional)* **NVIDIA GPU with CUDA** for accelerated chord detection, lyrics transcription, 3-stage stem separation, and CLAP genre classification (automatically falls back to CPU when CUDA is unavailable).

### 1. Backend Setup
```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# Linux / macOS / WSL:
# source .venv/bin/activate

pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

### 2. Frontend Setup
```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:3000** in your browser.

### One-Click Windows Launch
On Windows, double-click **`start-studioflow.bat`** from the project root to start both the FastAPI backend (`:8000`) and Next.js frontend (`:3000`) automatically.

---

## Project Structure

```text
├── backend/
│   ├── app/
│   │   ├── routers/        # FastAPI endpoints (tracks, playlists, artists, genres, analysis, lyrics, stems, sheets, downloads, storage)
│   │   ├── services/       # Lazy-loaded audio, ML, metadata, peaks, artist parser & cache services
│   │   ├── workers/        # Isolated subprocess workers (non-blocking stem separation)
│   │   ├── config.py       # Storage directories, offline model cache paths, host/port config
│   │   └── database.py     # SQLite WAL setup, safe migrations & performance indexes
│   └── requirements.txt
├── frontend/
│   └── src/
│       ├── app/            # Next.js App Router shell & dynamic view loading
│       ├── components/     # Sidebar, TrackList, PlayerBar, RightPanel, Chords/Lyrics/Stems/Sheets/Playlists/Genres views
│       ├── context/        # PlayerCoreContext, PlaybackTimeContext, ThemeContext, ToastContext
│       └── lib/            # API client, chord transposer, stem Web Audio engine, artist parser
├── docs/screenshots/       # Showcase screenshot assets
├── storage/                # Local runtime audio, stems, sheets, peaks, models & studioflow.db (gitignored)
├── start-studioflow.bat    # Windows one-click launcher
├── PRD.md                  # Full product requirements & phase specifications
└── LICENSE                 # MIT License
```

---

## Roadmap

- [x] **Phase 1:** Offline Music Player, Local Upload, SQLite Library, WaveSurfer.js Waveform & A-B Loop
- [x] **Phase 2:** YouTube (`yt-dlp`) & Spotify (`spotdl`) URL Downloader + Async Job Queue
- [x] **Phase 3:** Rubber Band Pitch Transpose, Speed Control, `beat_this` Tempo/Modulation, BTC 170-Class Chords & Multilingual AI/LRCLIB Lyrics
- [x] **Phase 4:** 3-Stage 6-Stem Separation & Live Web Audio Mixer, Selective Stem Export & On-Demand Sheet Music (PDF / MusicXML / MIDI)
- [x] **Phase 5:** Complete Playlists + Auto-Playlist Import, Smart Individual Artist Splitting, Liked Songs, 15-Category Offline AI Auto-Genre, Dual-Mode Chord Persistence & Pre-Electron Performance Optimization
- [ ] **Phase 6 (Next):** Electron Standalone Desktop App Packaging (Windows / macOS / Linux installer with bundled local runtime)

---

## License

Distributed under the MIT License. See [`LICENSE`](LICENSE) for details.
