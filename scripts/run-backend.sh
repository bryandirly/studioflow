#!/usr/bin/env bash
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
VENV_DIR="$BACKEND_DIR/.venv"

pause_before_exit() {
  echo ""
  read -rp "Press Enter to close this window..." _
}

echo "=========================================="
echo "  StudioFlow Backend (FastAPI / Uvicorn)"
echo "=========================================="
echo "Project root : $SCRIPT_DIR"
echo "Backend dir  : $BACKEND_DIR"

# Include ~/.local/bin so static ffmpeg/ffprobe and uv binaries are on PATH
export PATH="$HOME/.local/bin:$PATH"

if [ ! -d "$BACKEND_DIR" ]; then
  echo "[ERROR] Backend directory not found: $BACKEND_DIR"
  pause_before_exit
  exit 1
fi

cd "$BACKEND_DIR" || {
  echo "[ERROR] Failed to cd into $BACKEND_DIR"
  pause_before_exit
  exit 1
}

if [ ! -f "$VENV_DIR/bin/activate" ]; then
  echo "[ERROR] Python virtual environment not found at: $VENV_DIR"
  echo "Create it first with: uv venv backend/.venv && uv pip install -r backend/requirements.txt"
  pause_before_exit
  exit 1
fi

# shellcheck disable=SC1091
source "$VENV_DIR/bin/activate"

if ! command -v uvicorn >/dev/null 2>&1; then
  echo "[ERROR] 'uvicorn' was not found inside $VENV_DIR."
  echo "Install backend dependencies with: uv pip install -r backend/requirements.txt"
  pause_before_exit
  exit 1
fi

echo "Python       : $(python --version 2>&1)"
echo "Uvicorn      : $(uvicorn --version 2>&1)"
if command -v ffmpeg >/dev/null 2>&1; then
  echo "FFmpeg       : $(command -v ffmpeg)"
else
  echo "[WARN] FFmpeg not found on PATH; audio conversions may fail."
fi
echo ""
echo "[StudioFlow Backend] Starting server at http://localhost:8000 ..."
echo ""

uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
EXIT_CODE=$?

echo ""
echo "[StudioFlow Backend] Server exited with code $EXIT_CODE."
pause_before_exit
exit "$EXIT_CODE"
