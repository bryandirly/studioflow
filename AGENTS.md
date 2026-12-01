# Project Rules & Agent Operating Guidelines

Follow these rules strictly in every session without exception.

## 1. Source of Truth
- Always read `PRD.md` completely before proposing an implementation plan, creating files, or modifying architecture.
- Never invent features outside `PRD.md` unless explicitly requested by the user.

## 2. Strict Phase-Gated Workflow
- Work on **ONLY ONE Phase** at a time as specified by the user.
- Do **NOT** implement code, install heavy ML dependencies, or build UI stubs for future phases until the current phase is tested, verified, and approved by the user.
  - Phase 1: Offline Player, Upload, SQLite Library, Waveform, A-B Loop.
  - Phase 2: YouTube (`yt-dlp`) & Spotify (`spotdl`) URL Downloader + Job Queue.
  - Phase 3: Real-time Transpose/Speed, `beat_this` Tempo/Time Signature, BTC 170-Class Chord Detection, `faster-whisper` Multilingual Lyrics.
  - Phase 4: Demucs `htdemucs_6s` Selective Stem Separation, Stem Mixer, `basic-pitch` MIDI Export.
  - Phase 5: Complete Playlists, Smart Artist Splitting, Liked Songs, Adaptive Offline AI Auto-Genre (Few-Shot Embedding Learning), Dual-Mode Chord Persistence & Pre-Electron Optimization.
  - Phase 6: Pre-Electron Bundle Optimization, Standalone Electron Desktop Packaging, Portable `STUDIOFLOW_DATA_DIR` Migration & Differential Auto-Updating (GitHub Releases `.blockmap`).

## 3. Repository & Directory Structure
Maintain a clean separation of concerns:
- `/frontend` — Next.js (App Router, TypeScript, Tailwind CSS, static export `frontend/out` for Electron)
- `/backend` — Python FastAPI application (standalone external runtime in Electron; `/backend/.venv` in dev mode)
- `/electron` — Electron desktop shell (`main.js`, `preload.js`, `backendManager.js`, `updater.js`, `electron-builder.yml`)
- `/storage` — Local dev runtime data only (gitignored); in Electron desktop mode, persistent user data lives outside the repo/app in `STUDIOFLOW_DATA_DIR` (default `%APPDATA%\StudioFlow\storage`). Add `/storage`, `.venv`, `out/`, `dist/`, and `release/` to `.gitignore`.

## 4. English-Only Application Standard
- All user-facing UI text, buttons, labels, tooltips, placeholders, toast messages, and API error messages MUST be written in clear, natural **English**.
- All code comments, variable names, and documentation MUST be in **English**.

## 5. System Prerequisites & Hardware Adaptation
- Before integrating `FFmpeg`, `yt-dlp`, `spotdl`, `beat_this`, `BTC`, `faster-whisper`, `demucs`, or `basic-pitch`, check system availability cleanly and provide actionable error messages via `/api/health` if a dependency (like `FFmpeg`) is missing.
- **GPU Auto-Detection:** For all PyTorch / CTranslate2 workloads (`beat_this`, `BTC`, `faster-whisper`, `demucs`), automatically detect NVIDIA CUDA (`torch.cuda.is_available()`). Use GPU (`cuda` / `float16`) when available, and gracefully fall back to CPU (`cpu` / `int8` for faster-whisper) without crashing.
- **Offline Model Caching:** Configure cache environment variables (`HF_HOME`, `TORCH_HOME`, or explicit download paths) to point inside `/storage/models` so downloaded weights persist locally and run 100% offline afterward.

## 6. Non-Blocking Backend Execution
- Audio streaming endpoints MUST support HTTP `Range` headers so waveform seeking works smoothly.
- Every heavy task (URL downloading, chord/beat analysis, lyrics transcription, stem separation, MIDI conversion) MUST run asynchronously in background tasks/threads with status persisted in the SQLite `jobs` table. Never block FastAPI's main event loop.

## 7. Stability & Beginner-Friendly Collaboration
- **No Silent Failures:** Log full tracebacks to the backend console while returning readable JSON error messages to the frontend UI.
- **Dependency Hygiene:** Pin installed Python packages into `/backend/requirements.txt` after adding them. Do not install unapproved or redundant packages.
- **Frontend Verification & Electron Production Build Rule:**
  - During normal dev edits, verify frontend changes quickly using `npx tsc --noEmit` only — never run `npm run build` while a live `next dev` server is running.
  - When packaging the Electron desktop app (`npm run electron:build` / `npm run electron:publish`), stop any running `next dev` server first, verify `npx tsc --noEmit`, run `cd frontend && npm run build` (static export to `frontend/out/`), and then build the Electron installer.
- **Verification Before Reporting Done:** Before concluding any task:
  1. Verify frontend TypeScript with `npx tsc --noEmit` (zero errors); run static production export (`npm run build`) only when building Electron or explicitly requested by the user (after stopping `next dev`).
  2. Verify the FastAPI server starts cleanly with zero import errors.
  3. Test the newly added endpoints/UI flow (using the browser agent when applicable).
  4. Provide exact, copy-pasteable terminal commands to run both `/backend` and `/frontend` (or Electron desktop packaging) locally.
