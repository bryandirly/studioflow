<div align="center">

# StudioFlow

**Local-First Offline Musician Audio Player & AI Analysis Suite**

Standalone Windows desktop app and local web suite featuring ad-free offline playback, YouTube/Spotify URL import, real-time pitch & speed practice tools, beat-synced 170-class chord & key modulation detection, multilingual synced lyrics with offline romanization, 3-stage 6-stem mixing, on-demand sheet music engraving, and adaptive offline AI library organization.

[![Release](https://img.shields.io/badge/Release-v1.0.11-2F855A?style=flat-square)](https://github.com/bryandirly/studioflow/releases/tag/v1.0.11)
[![Electron](https://img.shields.io/badge/Electron-Desktop%20App-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Android](https://img.shields.io/badge/Android-Capacitor%20Companion-3DDC84?style=flat-square&logo=android&logoColor=white)](https://github.com/bryandirly/studioflow/releases/latest)
[![Next.js](https://img.shields.io/badge/Next.js-15-000000?style=flat-square&logo=next.js)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Python%203.12-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![PyTorch](https://img.shields.io/badge/PyTorch-CUDA%20%2F%20CPU-EE4C2C?style=flat-square&logo=pytorch&logoColor=white)](https://pytorch.org/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

<br />

<img src="docs/screenshots/hero-library-dark.png" alt="StudioFlow Main Library View in Dark Mode with Cover-Adaptive Accents" width="100%" />

</div>

---

## Interface Showcase

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/chords-lyrics.png" alt="StudioFlow Chords and Synced Romanized Lyrics Workspace" width="100%" />
      <br />
      <strong>Chords + Synced Romanized Lyrics &amp; Practice Deck</strong>
      <br />
      <sub>Beat-synced Chordify strip, floating slash chords, unified active lyric + Latin romanization highlighting, and expandable waveform deck.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/stems-mixer.png" alt="StudioFlow Interactive 6-Stem Mixer" width="100%" />
      <br />
      <strong>Interactive 6-Stem Mixer &amp; Practice Presets</strong>
      <br />
      <sub>Lossless 6-stem isolation (Vocals, Drums, Bass, Piano, Guitar, Other) with live faders, Mute/Solo, one-click presets, and sheet music links.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center" valign="top">
      <img src="docs/screenshots/light-mode-textures.png" alt="StudioFlow Warm Paper Light Mode, Surface Textures, and Drag-and-Drop Queue" width="84%" />
      <br />
      <strong>Warm-Paper Light Mode, Customizable Surface Textures &amp; Drag-and-Drop Queue</strong>
      <br />
      <sub>Low-glare warm studio paper palette, four pure-CSS/SVG panel finishes (<code>Plain</code>, <code>Marble</code>, <code>Paper</code>, <code>Fine Grain</code>), and interactive queue reordering.</sub>
    </td>
  </tr>
</table>

### StudioFlow Mobile (Android Companion)

<table>
  <tr>
    <td width="25%" align="center" valign="top">
      <img src="docs/screenshots/mobile-library.png" alt="StudioFlow Mobile Offline Library with Cover-Adaptive Glow and Floating Mini-Player" width="100%" />
      <br />
      <strong>Offline Library &amp; Mini-Player</strong>
      <br />
      <sub>Zero-compression offline library, sticky filters, cover-adaptive top ambient glow &amp; floating Mini-Player.</sub>
    </td>
    <td width="25%" align="center" valign="top">
      <img src="docs/screenshots/mobile-now-playing.png" alt="StudioFlow Mobile Full-Screen Now Playing with Lyrics and Chords Toggles" width="100%" />
      <br />
      <strong>Now Playing &amp; Study Toggles</strong>
      <br />
      <sub>Scrollable player with independent <code>Lyrics</code> &amp; <code>Chords</code> pills, live Transpose, EQ trigger &amp; Lyrics Preview card.</sub>
    </td>
    <td width="25%" align="center" valign="top">
      <img src="docs/screenshots/mobile-lyrics-chords.png" alt="StudioFlow Mobile Live Chords and Synced Lyrics with Interactive Seekbar" width="100%" />
      <br />
      <strong>Live Chords + Karaoke Lyrics</strong>
      <br />
      <sub>Beat-synced top chord strip, inline slash chords, upper-zone auto-scroll &amp; interactive study-mode seekbar.</sub>
    </td>
    <td width="25%" align="center" valign="top">
      <img src="docs/screenshots/mobile-equalizer.png" alt="StudioFlow Mobile 5-Band Equalizer and Presets with Automatic Headroom" width="100%" />
      <br />
      <strong>5-Band Equalizer &amp; Headroom</strong>
      <br />
      <sub>9 presets with true native <code>Flat (Off)</code> bypass, automatic negative preamp headroom &amp; safety peak limiter.</sub>
    </td>
  </tr>
</table>

---

## Features

### Playback, Practice Deck & Native Desktop Experience
- **100% Offline Audio Engine:** HTTP Range streaming for instant seeking across `.mp3`, `.wav`, `.m4a`, `.flac`, and `.ogg`.
- **Cached Waveform & A-B Looping:** Pre-computed ~1000-point waveform peaks rendered via WaveSurfer.js with visual A-B loop markers, repeat/shuffle, and real-time playback controls.
- **Real-Time Pitch Transpose & Speed:** High-clarity Rubber Band pitch transposition (`-12` to `+12` semitones) with automatic LRU/TTL cache cleanup, plus native pitch-preserving speed control (`0.50x`–`1.50x`).
- **Cover-Adaptive Dynamic UI & Surface Textures:** Automatically extracts harmonized accent palettes from each song's cover art across the workspace (while keeping the circular StudioFlow emblem distinct). Choose between **Dark** (obsidian), **Warm Light** (low-glare studio paper), or **System** mode, paired with four lightweight pure-CSS/inline-SVG **Surface Textures** (`Plain`, `Marble`, `Paper`, and `Fine Grain`) inside **Settings → Appearance**.
- **Interactive Drag-and-Drop Queue:** Reorder songs freely inside **Next in Queue** and **Next Up**, drag tracks from **Next Up** directly into **Next in Queue** without duplicates, and see the **Now Playing** fanned 3-cover artwork stack update instantaneously.
- **True OS Fullscreen & Windows 11 SMTC Media Controls:** Press `F` to enter borderless OS fullscreen (`Esc` or `F` to exit), and control playback with cover art, title, artist, and Prev/Play-Pause/Next directly from Windows 11 Quick Settings, Taskbar, and Lock Screen (including active 6-Stem Mixer sessions).
- **Customizable Keyboard Shortcuts:** Rebind every playback and navigation shortcut inside **Settings → Keyboard Shortcuts** with conflict detection and one-click reset.

### Chords, Modulation & Multilingual Synced Lyrics
- **Dual-Mode Chord Persistence (`Normal` + `Detailed`):**
  - **Normal Mode:** Fast `beat_this` tempo/downbeat tracking + **BTC 170-class** harmonic recognition + Viterbi key & modulation detection.
  - **Detailed Mode:** Hybrid Demucs harmonic/bass isolation + CQT extended chord refinement + isolated bass-stem slash inversions (`C/E`, `G/B`, `Am7/G`).
  - Both modes persist side-by-side in SQLite for instant `0ms` switching.
- **Combined Chords + Lyrics Workspace:** Beat-synced Chordify grid (Top Strip or Vertical auto-scroll), dynamic chord transposition with `♯/♭` enharmonic toggle, fine sync trim (`±50ms`), and actively highlighted `Intro` / `Instrumental` / `Outro` cues.
- **Multilingual Synced Lyrics & Offline Latin Romanization:** Instant LRCLIB search & auto-fetch plus offline `faster-whisper` transcription and `.lrc` / `.txt` export. Non-Latin lyrics (Korean, Japanese, Mandarin, Cyrillic, Thai, Greek, etc.) automatically display toggleable (`Aa`) offline Latin romanization subtitles that highlight seamlessly together with the active lyric line across all views.

### 6-Stem Separation, Mixer & Sheet Music
- **3-Stage Precision Stem Cascade:** Separates tracks into 6 sample-locked lossless `.flac` stems (`Vocals`, `Drums`, `Bass`, `Piano`, `Guitar`, `Other`) using BS-RoFormer (12.97 SDR) → Demucs `htdemucs_ft` → BS-RoFormer-SW (with Fast single-pass `htdemucs_6s` option), running in an isolated worker subprocess so playback and UI never freeze.
- **Live Web Audio 6-Stem Mixer:** Tactile volume faders, Mute, Solo, practice presets (*No Vocals*, *No Piano*, *No Guitar*, *No Drums*, *Instrumental*), and selective stem download (`.mp3` / `.wav`, merged mix or `.zip`).
- **On-Demand Instrument Sheet Music:** Transcribes Piano, Vocals, Guitar, Bass, Other, or Full Mix via `basic-pitch` ONNX and engraves readable notation with `music21` + OpenSheetMusicDisplay, exporting directly to **PDF**, **MusicXML**, and **MIDI**.

### Library Management, Hygiene & Adaptive Offline AI
- **Smart Duplicate Prevention & Title Normalization:** Automatically strips noisy video tags (`(Official Lyric Video)`, `[MV]`, redundant artist prefixes) while preserving featured artist credits, and prevents duplicate downloads/uploads via 3-layer canonical URL, content-hash, and metadata matching—plus safe **Clean Track Titles** and **Remove Duplicates** utilities in Settings.
- **Complete Playlists & Auto-Playlist Import:** Create, edit, reorder, and delete playlists with automatic 2×2 artwork mosaics. Importing any YouTube or Spotify playlist URL via `yt-dlp` / `spotdl` automatically creates and links a matching StudioFlow playlist in exact source order without duplicating audio files.
- **Smart Individual Artist Splitting:** Preserves full track credits while indexing individual artists cleanly (`Daniel Caesar, H.E.R.` → 2 individual profiles) with an allowlist protecting singular band names (`Earth, Wind & Fire`, `Simon & Garfunkel`, `Tyler, The Creator`, etc.).
- **Liked Songs & Adaptive Offline AI Auto-Genre:** Persistent favorites plus offline zero-shot **CLAP** (`laion/clap-htsat-unfused`) + **Few-Shot Audio Embedding Memory** + **Individual Artist Affinity** learning across 15 curated categories AND custom user-created genres, with quick `Wrong genre?` reassignment and strict protection of manual edits.

---

## Default Keyboard Shortcuts

All shortcuts can be customized or reset to defaults in **Settings → Keyboard Shortcuts**:

| Action | Default Key |
| --- | --- |
| Play / Pause | `Space` |
| Seek Backward 5s | `←` |
| Seek Forward 5s | `→` |
| Toggle A-B Loop | `L` |
| Toggle Mute | `M` |
| Toggle OS Fullscreen | `F` (`Esc` to exit) |
| Toggle Shuffle | `S` |
| Cycle Repeat Mode | `R` |

### StudioFlow Mobile Companion (Android APK)
- **Zero-Compression Laptop-to-Phone Sync:** Pair via QR code over Same Wi-Fi (LAN) or on-demand `cloudflared` tunnel, preview exact new/updated songs, chords, lyrics, and playlists before syncing, and play original lossless/high-bitrate audio 100% offline.
- **Studio-Clean Mobile Audio, Transpose & 5-Band Equalizer:** True native audio bypass at `0 st` & `Flat (Off)` with `-1.72 dB` inter-sample peak headroom matching PC, studio-grade offline **Signalsmith Stretch WASM** pitch transposition (`-12` to `+12 st`) locked to live chord/key transposition, and a 5-band Equalizer (`60 Hz`–`14 kHz`, 9 presets + `Custom`) with automatic negative preamp headroom compensation and a transparent peak limiter.
- **Spotify-Grade Player, Study Modes & Queue Reordering:** Native Android `MediaSessionCompat` lockscreen controls with blurred cover art, interactive seekbar across `Now Playing`, `Lyrics`, `Chords`, and `Lyrics + Chords`, touch-friendly drag-to-reorder Queue (`⋮⋮`), and **Hybrid Auto-Updates** (instant SHA-256 verified OTA web patches with crash-safe rollback + 1-tap in-app signed APK updates).

---

## Release Highlights

- **`v1.0.11`:** Upgraded Mobile **Artist**, **Genre**, and **Playlist** detail screens with a PC-style `MobileCollectionHeader` hero (2×2 album cover collage, uppercase category label, song count, total formatted duration, `Offline Ready` / `X/N Offline` badge, and cover-adaptive `Play All`, `Shuffle`, `Play Next`, and `Add to Queue` buttons); added full **Queue Freedom** (`Play Next` & `Add to Queue` for 1 single track, 1 full playlist, 1 full genre, or 1 full artist without interrupting playback) across BOTH **Desktop PC** (detail heroes, card `⋮` menus, track row hover & right-click context menus) and **StudioFlow Mobile** (detail heroes, card/row `⋮` action sheets); audited and hardened **AI Lyrics Highlighting** (`Studio Syllable` + `Classic Sync`) across 34 diverse tracks (acoustic-gated silent-intro/outro & multilingual boilerplate hallucination filtering, bidirectional unbroken-vocal onset locking eliminating both premature starts and delayed phrase entries, resilient sustained-tail extension across adjacent instrumental breaks, zero-collapse syllable balancing, bare `♪` marker recognition, and Mobile Web Audio DSP output latency compensation during Transpose/EQ); and hardened **Seamless In-Place Updates** across both platforms (instant OTA `StudioFlow-Mobile-Web.zip` auto-restart on `v1.0.10+` phones, strict CI `apksigner verify --print-certs` certificate SHA-256 verification + monotonic `versionCode = 10011`, and silent in-place Desktop PC `.blockmap` auto-updates via `quitAndInstall(true, true)` + `autoInstallOnAppQuit`).
- **`v1.0.10`:** Added permanent Android release signing keystore & deterministic monotonic `versionCode` in GitHub Actions for clean in-place APK upgrades; built a **Hybrid Mobile Auto-Updater** (`MobileUpdaterPlugin` + `mobile-update.json`) supporting instant SHA-256 verified **OTA Web Updates** (`StudioFlow-Mobile-Web.zip` with crash-safe boot watchdog & auto-rollback) alongside 1-tap **In-App APK Installation** via `FileProvider`; restored the interactive playback **Seekbar** right above `Prev / Play-Pause / Next` across Mobile `Lyrics`, `Chords`, and `Lyrics + Chords`; completed empirical forensic audio diagnostics & root-cause fixes eliminating harsh/clipped phone playback (`0.82` / `-1.72 dB` true-peak native headroom matching PC + `AudioManager.STREAM_MUSIC` + deep-buffer `latencyHint: "playback"`) and transpose buzzing ("dengung") by replacing the 2-tap WSOLA worklet with offline MIT **Signalsmith Stretch WASM** (`+12.2 dB` polyphonic SNR, zero stale-buffer corruption); introduced a 5-band **Mobile Equalizer** (`Flat (Off)` true bypass, 8 curated presets + `Custom`, automatic preamp headroom + `-1 dB` safety limiter); added touch-friendly **Drag-to-Reorder Queue** (`⋮⋮` drag handles + quick remove) in `MobileQueueSheet`; and added live **StudioFlow Mobile** screenshots to `README.md`.
- **`v1.0.9`:** Eliminated bottom Android gesture-bar cover-color bleed via split native top/bottom system-bar rendering (`SystemBarSplitDrawable` + opaque Bottom Nav extending cleanly through `safe-area-inset-bottom`) and sticky Library filter chips (`All | Liked | Artists | Genres`); removed `Clear Cover Cache` in favor of automatic per-track & orphan cover cleanup, resilient `MobileCoverArt` music-note fallbacks (zero broken-image icons), and clean player/queue reset on offline track deletion; added `START_NOT_STICKY` + `onTaskRemoved()` (`stopWithTask="false"`) so force-closing StudioFlow Mobile immediately dismisses the Android media notification and stops its timer; fixed `Scan Desktop QR Code` centered square camera framing & viewfinder alignment; upgraded the Android Media Notification to Spotify-grade polish (center-cropped `512x512` album art for Android 13–16 adaptive blurred media cards, monochrome `ic_stat_studioflow` small icon, interactive lockscreen seekbar, and live Like + Shuffle `CustomAction` controls); redesigned Full-Screen `Now Playing` into a scrollable Spotify-style screen (`Lyrics Preview`, `Chords Preview` with 1-tap `+ Lyrics`, `Up Next`, and `Track Details` cards) controlled by two independent `Lyrics` & `Chords` toggle pills; switched portrait Mobile `Chords` grid to 1 full-width bar per row with dynamic beat columns (preserving every detected beat with zero `...` chord truncation); and raised auto-scroll & `Sync to playback` targeting to the upper ~22% reading zone across Lyrics, Chords, and Combined views.
- **`v1.0.8`:** Permanent Same Wi-Fi (LAN) sync reliability across Windows + WSL2 + Android (Electron streaming LAN reverse proxy with strict physical Wi-Fi IPv4 selection & adapter selector dropdown, `/api/sync/ping`, `CapacitorHttp` native bridge + Android `network_security_config.xml`); native Spotify-style Android `MediaSessionCompat` + `MediaStyle` lockscreen & shade controls with offline album artwork; cover-adaptive top ambient glow, active track accent, and live Android status bar color blending; itemized **"What's New on PC"** hash-based sync preview showing exact song/chord/lyrics/playlist changes before downloading; floating **`Sync to playback`** pill across Lyrics, Chords & Both; in-app GitHub Releases APK update checker in Mobile Settings; full PC-parity **Track | Lyrics | Chords (beat-synced grid) | Both (Top Beat Strip + syllable chords)** modes with an always-visible compact Track Identity Bar; dedicated offline real-time **Mobile Transpose** (zero-overhead native bypass at `0 st` + offline stereo WSOLA `AudioWorklet` `-12 st` to `+12 st` lockstep with live chord & key transposition); and smooth GPU-composited transitions, Mini-Player swipe-up expand, swipe-down dismiss, and native Android back-button stack navigation.
- **`v1.0.7`:** Dedicated standalone **StudioFlow Mobile** Android companion architecture (`out-mobile/` mobile-only Capacitor entrypoint with zero Desktop UI leakage and zero localhost boot calls), deterministic Android 10–16 / HyperOS `WindowInsetsCompat` status-bar & navigation-bar protection with live Light/Dark contrast sync, and a redesigned Spotify-style mobile player (clean top header, 3-tab bottom navigation across `Library` with `All`/`Liked`/`Artists`/`Genres`, `Playlists` with 2×2 mosaics, and `Sync`, cover-adaptive Floating Mini-Player, Full-Screen Now Playing with `Track` / read-only `Lyrics` / read-only `Chords` + slide-up Queue Sheet, and Mobile-Only Settings with Light/Dark/System themes, Surface Textures, and Phone Storage management).
- **`v1.0.6`:** Dual-Mode AI Lyrics (`Studio Syllable` 3-stage singing-aware pitch/energy/onset contour + `stable-ts` DTW anchor-island alignment + offline multilingual Indonesian/English/Korean/CJK syllabifier alongside `Classic Sync`), strict zero premature karaoke highlighting ("no rushing") with 60fps per-syllable fill and 100% decoupled syllable-exact chord projection; Desktop-to-Phone zero-compression offline sync (`GET /api/sync/tracks/{id}/audio` exact byte-for-byte original audio, `320x320` cached mobile covers, incremental delta manifests, smart QR pairing over Same Wi-Fi or on-demand `cloudflared` remote tunnel, and zero-CDN `/connect` landing page); and **StudioFlow Mobile** — a responsive Spotify-style Android companion app built with Capacitor (permanent offline original-quality playback, lock-screen background media service, swipeable Mini-Player, Full-Screen cover-adaptive Now Playing with `Player` / `Lyrics` / `Chords` pills, QR scanner, and automated cloud APK builds via GitHub Actions).
- **`v1.0.5`:** Cover-resilient karaoke AI lyrics alignment with isolated Demucs vocal extraction, Silero VAD + vocal-band RMS gap detection, and automatic `♪ Intro` / `♪ Instrumental` / `♪ Outro` break highlighting (with live progress bar & pulsing note across Lyrics, Combined, Fullscreen, and Right Panel Preview); user-editable structural & break markers (`[Intro]`, `[Instrumen]`, `[Interlude]`, `[Solo]`, `[Outro]`, `[Verse]`/`[Chorus]`/`[Reff]`) plus precision `[mm:ss]` time pinning & Quick-Insert Chip Bar (`+ Pin Time [mm:ss]` reading live playback); one-click `Re-sync to Cover (AI)` for mismatched LRCLIB durations; and strictly decoupled, upgraded acoustic chord recognition (50%-overlapping raised-cosine BTC windows, metric-position-aware musical Viterbi HMM smoothing, fundamental-octave slash-bass inversion filtering, cached 6-stem harmonic reuse, and key-consistent + chord-tone-aware enharmonic spelling).
- **`v1.0.4`:** Automatic startup healing of stuck/interrupted chord, stem, and background analysis jobs; isolated killable chord analysis worker with CUDA OOM fallback, watchdog timeouts, and real **Cancel** & **Retry** controls; pre-filled editable **Auto-Detect / Edit Lyrics** modal with strict reference-guided AI re-sync (preserving exact corrected text & updating offline romanization) plus instant **Save Text Only**; redesigned **Downloads & Background Jobs** cards showing exact task & song identity with explicit `Cancel`, `Retry`, and `Dismiss` actions and specific failure notifications; and live-playback metadata editing stability.
- **`v1.0.3`:** Unified active lyric + romanization subtitle highlighting across all views, centered collision-free Right Panel header (`Now Playing | Queue | Downloads` + `X`), full pointer-based drag-and-drop reordering across **Next in Queue** and **Next Up** (with cross-section promotion & live 3-cover stack sync), customizable pure-CSS/SVG **Surface Textures** (`Plain`, `Marble`, `Paper`, `Fine Grain`) in Settings, and visual `README.md` showcase.
- **`v1.0.2`:** True OS Fullscreen mode (`F`/`Esc`), cover-adaptive dynamic accent colors, automatic clean song title normalization, offline Latin-alphabet romanization subtitles, customizable keyboard shortcuts, low-glare warm-paper Light Mode, native Windows 11 SMTC media controls, and 3-layer smart duplicate prevention + cleanup utility.
- **`v1.0.1`:** Full song title layout priority across all collection views, bespoke animated startup splash screen, quick `Wrong genre?` reassignment + custom genre manager + verified adaptive AI learning, and PE icon resource patching for `StudioFlow.exe`.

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
│   │   ├── services/       # Lazy-loaded audio, adaptive genre, romanizer, title cleaner, dedup, ML, metadata & cache services
│   │   ├── workers/        # Isolated subprocess workers (non-blocking stem separation)
│   │   ├── config.py       # STUDIOFLOW_DATA_DIR resolution, portable paths, offline model caches
│   │   └── database.py     # SQLite WAL setup, portable-path migrations & performance indexes
│   ├── tests/              # Isolated backend unit tests
│   └── requirements.txt
├── frontend/
│   ├── next.config.ts      # Static export (output: "export") for lean Electron packaging
│   └── src/
│       ├── app/            # Next.js App Router shell, CSS surface textures & dynamic view loading
│       ├── components/     # Sidebar, TrackList, PlayerBar, RightPanel (DnD Queue), Settings (Textures, Shortcuts, Updates), Musician views
│       ├── context/        # PlayerCoreContext, PlaybackTimeContext, ThemeContext, ShortcutsContext, ToastContext
│       └── lib/            # Dynamic API base URL resolver, cover-adaptive palette extractor, chord transposer, stem Web Audio engine
├── electron/
│   ├── main.js             # Desktop window, OS fullscreen, single-instance lock, desktop-config.json, static loopback UI server
│   ├── preload.js          # Strict contextIsolation bridge (window.studioflowDesktop)
│   ├── backendManager.js   # Silent external Python runtime discovery (Windows venv / WSL2 CUDA) & port manager
│   ├── updater.js          # Differential GitHub Releases updater (electron-updater)
│   ├── splash.html         # Bespoke offline animated startup splash screen & first-run runtime setup trigger
│   ├── electron-builder.yml# Lean NSIS x64 packaging (maximum compression, locale pruning, .blockmap)
│   └── scripts/            # afterPack.js (PE icon patching + locale pruning), installer.nsi & setup-runtime.ps1
├── docs/
│   └── screenshots/        # Optimized live application screenshots for README showcase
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
- [x] **Phase 6:** Standalone Electron Windows Desktop App, Portable Persistent Library (`%APPDATA%\StudioFlow\storage`) & Differential GitHub Releases Auto-Updating (`.blockmap`)
- [x] **Patches `v1.0.1` – `v1.0.11`:** Full-title list layout, animated boot splash, quick genre learning & custom genres, OS fullscreen, cover-adaptive accents, title cleaner, offline romanization with unified active highlighting, customizable shortcuts, warm-paper Light Mode, Windows 11 SMTC controls, smart duplicate prevention, drag-and-drop queue reordering, full PC + Mobile queue freedom (`Play Next` & `Add to Queue` for 1 track, playlist, genre, or artist), customizable surface textures, isolated cancelable/retryable chord & background jobs, cover-resilient vocal-isolated karaoke lyrics alignment with `[Intro]`/`[Instrumen]`/`[mm:ss]` markers, upgraded key-consistent Viterbi chord recognition, 3-stage `Studio Syllable` per-syllable karaoke & syllable-exact chord projection (empirically benchmarked & hardened across 34 diverse tracks with acoustic-gated hallucination filtering, bidirectional onset locking & Mobile DSP latency compensation), rock-solid Laptop ↔ Phone zero-compression LAN + `cloudflared` QR sync with itemized diff previews, and a standalone Spotify-style **StudioFlow Mobile** Android companion app featuring PC-style 2×2 collection headers (`Artist`/`Genre`/`Playlist`), Spotify-grade `MediaSessionCompat` lockscreen & blurred cover-art controls (`onTaskRemoved` auto-dismiss, Like & Shuffle actions, interactive seekbar), split status/nav bar appearance with sticky filters, resilient `MobileCoverArt` fallbacks, scrollable `Now Playing` with independent `Lyrics` & `Chords` toggles, interactive study-mode seekbar, full-width 1-bar-per-row untruncated chord grids, upper-zone auto-scroll, true-bypass `-1.72 dB` headroom audio + offline **Signalsmith Stretch WASM** pitch Transpose + 5-band **Equalizer** with automatic headroom, drag-to-reorder Queue, permanent release signing with CI certificate verification, silent in-place Desktop `.blockmap` auto-updates, and **Hybrid Mobile Auto-Updates** (instant SHA-256 OTA web patches with auto-rollback + 1-tap in-app signed APK installs)

---

## License

Distributed under the MIT License. See [`LICENSE`](LICENSE) for details.
