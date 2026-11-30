#!/usr/bin/env bash
# Download the public upstreams in MISSING-ASSETS-LINKS.md and reproduce the
# derived ONNX weights. Outputs stay untracked (*.onnx is gitignored).
# A sha256 mismatch is printed and fails the script; it is not rewritten away.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENV="${VENV:-/tmp/fx-derived-venv}"
PY="$VENV/bin/python"
if [[ ! -x "$PY" ]]; then
  python3 -m venv "$VENV"
fi
"$VENV/bin/pip" install -r "$ROOT/scripts/requirements-derived.txt"
exec "$PY" "$ROOT/scripts/derive_assets.py"
