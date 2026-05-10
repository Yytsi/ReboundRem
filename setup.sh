#!/usr/bin/env bash
# One-time bootstrap: creates Python venvs, installs deps, scaffolds .env.
# Run this once after cloning. Use ./start.sh to launch.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

bold()  { printf '\033[1m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
yellow(){ printf '\033[33m%s\033[0m\n' "$*"; }
red()   { printf '\033[31m%s\033[0m\n' "$*"; }

require() {
  if ! command -v "$1" >/dev/null 2>&1; then
    red "Missing prerequisite: $1"
    echo "  Install with: $2"
    exit 1
  fi
}

bold "Checking prerequisites..."
require python3 "https://www.python.org/downloads/  (or: brew install python@3.13)"
require node    "https://nodejs.org/  (or: brew install node)"
require npm     "ships with node"
require ffmpeg  "brew install ffmpeg"
green "  ✓ python3, node, npm, ffmpeg all present"

bold "Backend venv (FastAPI proxy + LLM)..."
if [[ ! -d backend/.venv ]]; then
  python3 -m venv backend/.venv
fi
backend/.venv/bin/pip install --quiet --upgrade pip
backend/.venv/bin/pip install --quiet -r backend/requirements.txt
green "  ✓ backend dependencies installed"

bold "Local SD server venv (PyTorch + diffusers — large download, may take several minutes)..."
if [[ ! -d local_server/.venv ]]; then
  python3 -m venv local_server/.venv
fi
local_server/.venv/bin/pip install --quiet --upgrade pip
local_server/.venv/bin/pip install --quiet -r local_server/requirements.txt
green "  ✓ local_server dependencies installed"

bold "Frontend npm install..."
(cd frontend && npm install --silent)
green "  ✓ frontend dependencies installed"

echo
green "Setup complete. Next:"
echo "  1. Create your .env files from the templates:"
echo "       cp .env.example .env"
echo "       cp backend/env.example backend/.env"
echo "       cp frontend/.env.example frontend/.env"
echo "  2. Edit backend/.env and set LLM_API_KEY"
echo "       (free Gemini key: https://aistudio.google.com/apikey)"
echo "  3. Run ./start.sh"
echo
echo "First run of the SD server downloads the Stable Diffusion 1.5 model (~4GB)"
echo "to ~/.cache/huggingface/. Subsequent starts are fast."
