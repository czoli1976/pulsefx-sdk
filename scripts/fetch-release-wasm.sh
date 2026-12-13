#!/usr/bin/env bash
# Download the wasm attached to a GitHub Release and check SHA256SUMS.
# Every non-comment line is fetched by file name and written to its path,
# including build/pulsefx-full/pulsefx_full.wasm.
# This script does not create the repository or the release.
#
# Default (owner confirmed 13 Dec 2026): github.com/czoli1976/pulsefx-sdk
# at tag v1.0.0-rc.1. Override the whole URL with PULSEFX_RELEASE_BASE, or
# pass another version as the first argument.
#
#   ./scripts/fetch-release-wasm.sh
#   ./scripts/fetch-release-wasm.sh 1.0.0-rc.1
#   PULSEFX_RELEASE_BASE=https://example.test/wasm/v1.0.0-rc.1 ./scripts/fetch-release-wasm.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VER="${1:-1.0.0-rc.1}"
BASE="${PULSEFX_RELEASE_BASE:-https://github.com/czoli1976/pulsefx-sdk/releases/download/v${VER}}"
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
