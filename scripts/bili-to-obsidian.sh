#!/bin/zsh
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec "$ROOT/.venv-mlx/bin/python" "$ROOT/scripts/bili_to_transcript.py" "$@"
