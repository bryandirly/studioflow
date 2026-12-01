#!/usr/bin/env bash
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
FRONTEND_DIR="$SCRIPT_DIR/frontend"

pause_before_exit() {
  echo ""
  read -rp "Press Enter to close this window..." _
}

echo "=========================================="
echo "  StudioFlow Frontend (Next.js Turbopack)"
echo "=========================================="
echo "Project root : $SCRIPT_DIR"
echo "Frontend dir : $FRONTEND_DIR"

export PATH="$HOME/.local/bin:$PATH"

# Reliably load Node.js and npm in non-interactive WSL shells
if ! command -v npm >/dev/null 2>&1; then
  export NVM_DIR="$HOME/.nvm"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    # shellcheck disable=SC1091
    source "$NVM_DIR/nvm.sh"
  fi
fi

# Fallback: prepend newest installed nvm node bin directory if npm is still missing
if ! command -v npm >/dev/null 2>&1 && [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NODE_BIN="$(ls -d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -V | tail -n 1)"
  if [ -n "$LATEST_NODE_BIN" ] && [ -d "$LATEST_NODE_BIN" ]; then
    export PATH="$LATEST_NODE_BIN:$PATH"
  fi
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "[ERROR] Node.js or npm could not be found in WSL PATH."
  echo "Ensure nvm / Node.js is installed inside WSL (e.g. ~/.nvm/versions/node/...)."
  pause_before_exit
  exit 1
fi

if [ ! -d "$FRONTEND_DIR" ]; then
  echo "[ERROR] Frontend directory not found: $FRONTEND_DIR"
  pause_before_exit
  exit 1
fi

cd "$FRONTEND_DIR" || {
  echo "[ERROR] Failed to cd into $FRONTEND_DIR"
  pause_before_exit
  exit 1
}

export NODE_OPTIONS="--dns-result-order=ipv4first"
export NEXT_TELEMETRY_DISABLED=1

echo "Node.js      : $(node -v)"
echo "npm          : v$(npm -v)"
echo ""
echo "[StudioFlow Frontend] Starting dev server at http://localhost:3000 ..."
echo "(Note: Cold startup on /mnt/c may take 1-3 minutes on WSL2.)"
echo ""

npm run dev
EXIT_CODE=$?

echo ""
echo "[StudioFlow Frontend] Dev server exited with code $EXIT_CODE."
pause_before_exit
exit "$EXIT_CODE"
