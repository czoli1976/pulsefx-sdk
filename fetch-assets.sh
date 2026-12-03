#!/usr/bin/env bash
# Download publicly identical assets listed in FETCH.json, then verify
# size and sha256. See scripts/fetch-assets.py and ASSETS.md.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
MANIFEST="$ROOT/FETCH.json"
UA="Mozilla/5.0 (compatible; fx-sdk-playground-fetch/1.0)"
if [[ ! -f "$MANIFEST" ]]; then
  echo "error: $MANIFEST not found" >&2
  exit 1
fi
python3 "$ROOT/scripts/fetch-assets.py" "$MANIFEST" "$ROOT" "$UA"
# The page loads the NNEF archives convert-models.sh writes next to those ONNX sources.
exec "$ROOT/scripts/convert-models.sh"
