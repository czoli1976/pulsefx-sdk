#!/usr/bin/env bash
# Check out sonos/tract at the official v0.23.12 release and apply the local patches
# that release does not already contain.
# Read-only toward GitHub: this never pushes, opens a PR, or comments on sonos/tract.
# TRACT_DIR overrides the checkout.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TRACT_DIR="${TRACT_DIR:-$ROOT/third_party/tract}"
# v0.23.12, published 18 Dec 2026. https://github.com/sonos/tract/releases/tag/v0.23.12
TRACT_BASE="${TRACT_BASE:-0a2327ccc9747ff19729e57322647a4ad85d3044}"
REBIND="$ROOT/patches/tract-rebind-3831.patch"
RESIZE="$ROOT/vendor/tract/f370faa-symbolic-resize-ceil.patch"
need() { command -v "$1" >/dev/null 2>&1 || { echo "error: missing $1" >&2; exit 1; }; }
need git
if [[ ! -f "$RESIZE" ]]; then
  echo "error: missing $RESIZE" >&2
  exit 1
fi
mkdir -p "$(dirname "$TRACT_DIR")"
if [[ ! -d "$TRACT_DIR/.git" ]]; then
  git clone https://github.com/sonos/tract.git "$TRACT_DIR"
fi
git -C "$TRACT_DIR" fetch origin "$TRACT_BASE"
git -C "$TRACT_DIR" checkout --force --detach FETCH_HEAD
# Drop leftover untracked files (a previous apply's new test) so the patch can add them.
git -C "$TRACT_DIR" clean -fd -e target
# v0.23.12 already contains the device-loss rebind from sonos/tract#3831.
if grep -q 'pub async fn rebind' "$TRACT_DIR/examples/pixel-lab/web/src/lib.rs"; then
  echo "tract $TRACT_BASE already has Segmenter::rebind; skipping $REBIND"
else
  if [[ ! -f "$REBIND" ]]; then
    echo "error: missing $REBIND" >&2
    exit 1
  fi
  git -C "$TRACT_DIR" apply "$REBIND"
fi
git -C "$TRACT_DIR" apply "$RESIZE"
echo "tract $(git -C "$TRACT_DIR" rev-parse HEAD) + vendor/tract/f370faa-symbolic-resize-ceil.patch"
