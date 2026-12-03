#!/usr/bin/env bash
# Download the wasm attached to a GitHub Release and check SHA256SUMS.
# The repository is not created by this script. Set PULSEFX_RELEASE_BASE if the
# account is not ckristian-zoli. Example:
#   PULSEFX_RELEASE_BASE=https://github.com/ckristian-zoli/pulsefx-sdk/releases/download/v1.0.0
#   ./scripts/fetch-release-wasm.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VER="${1:-1.0.0}"
BASE="${PULSEFX_RELEASE_BASE:-https://github.com/ckristian-zoli/pulsefx-sdk/releases/download/v${VER}}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "fetching $BASE/SHA256SUMS"
if ! curl -fsSL "$BASE/SHA256SUMS" -o "$TMP/SHA256SUMS"; then
  echo "error: no release wasm at $BASE" >&2
  echo "The public GitHub repository may not exist yet. Build locally with scripts/build-wasm.sh, or set PULSEFX_RELEASE_BASE." >&2
  exit 1
fi

while read -r hash path; do
  [[ "$hash" == \#* || -z "${hash:-}" ]] && continue
  rel="${path#./}"
  echo "fetching $rel"
  mkdir -p "$ROOT/$(dirname "$rel")"
  curl -fsSL "$BASE/$(basename "$rel")" -o "$ROOT/$rel"
  echo "$hash  $rel" | (cd "$ROOT" && sha256sum -c -)
done < "$TMP/SHA256SUMS"
echo "release wasm verified"
