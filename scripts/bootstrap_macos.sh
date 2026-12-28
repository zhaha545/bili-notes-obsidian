#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "当前脚本仅支持 Apple Silicon macOS。"
  exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "缺少 ffmpeg。请先执行：brew install ffmpeg"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "缺少 Node.js。桌面启动器需要 Node.js，可从 https://nodejs.org 安装。"
  exit 1
fi

PYTHON_BIN="${PYTHON_BIN:-/usr/bin/python3}"
if [[ ! -x .venv-mlx/bin/python ]]; then
  "$PYTHON_BIN" -m venv .venv-mlx
fi

.venv-mlx/bin/python -m pip install --disable-pip-version-check --upgrade pip
.venv-mlx/bin/python -m pip install --disable-pip-version-check -r requirements.txt

echo "下载 Whisper large-v3-turbo 模型（首次约 1.5 GB）..."
.venv-mlx/bin/python - <<'PY'
from huggingface_hub import snapshot_download
snapshot_download(repo_id="mlx-community/whisper-large-v3-turbo", cache_dir=".cache/hf")
PY

.venv-mlx/bin/python scripts/build_bili_notes_app.py
echo "安装完成。桌面已生成 B站笔记.app，双击即可启动。"
