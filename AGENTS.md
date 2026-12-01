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

## 3. Repository & Directory Structure
Maintain a clean separation of concerns:
- `/frontend` — Next.js (App Router, TypeScript, Tailwind CSS)
- `/backend` — Python FastAPI application using an isolated virtual environment (`/backend/.venv`)
- `/storage` — Local runtime data (`/storage/audio`, `/storage/stems`, `/storage/midi`, `/storage/models`, `/storage/studioflow.db`). Add `/storage` and `.venv` to `.gitignore`.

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
- **Frontend Verification Rule (No Automatic Production Builds):** Never run `npm run build` automatically after frontend edits. Verify frontend changes using `npx tsc --noEmit` only, and only run `npm run build` when the user explicitly asks for a production build.
- **Verification Before Reporting Done:** Before concluding any task:
  1. Verify frontend TypeScript with `npx tsc --noEmit` (zero errors) and/or confirm `next dev` runs cleanly — never run `npm run build` unless explicitly requested by the user.
  2. Verify the FastAPI server starts cleanly with zero import errors.
  3. Test the newly added endpoints/UI flow (using the browser agent when applicable).
  4. Provide exact, copy-pasteable terminal commands to run both `/backend` and `/frontend` locally (assuming Windows PowerShell / standard shell compatibility).
