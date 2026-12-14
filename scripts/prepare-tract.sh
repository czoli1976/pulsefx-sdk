#!/usr/bin/env bash
# Check out sonos/tract at f370faa and apply the local patches.
# Read-only toward GitHub: this never pushes, opens a PR, or comments on sonos/tract.
# TRACT_DIR overrides the checkout.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TRACT_DIR="${TRACT_DIR:-$ROOT/third_party/tract}"
TRACT_BASE="${TRACT_BASE:-f370faa13ba10cf586b66b51e437ff72de4a8388}"
REBIND="$ROOT/patches/tract-rebind-3831.patch"
RESIZE="$ROOT/vendor/tract/f370faa-symbolic-resize-ceil.patch"
need() { command -v "$1" >/dev/null 2>&1 || { echo "error: missing $1" >&2; exit 1; }; }
need git
for patch in "$REBIND" "$RESIZE"; do
  if [[ ! -f "$patch" ]]; then
    echo "error: missing $patch" >&2
    exit 1
  fi
done
mkdir -p "$(dirname "$TRACT_DIR")"
if [[ ! -d "$TRACT_DIR/.git" ]]; then
  git clone https://github.com/sonos/tract.git "$TRACT_DIR"
fi
git -C "$TRACT_DIR" fetch origin "$TRACT_BASE"
git -C "$TRACT_DIR" checkout --force --detach FETCH_HEAD
# Drop leftover untracked files (a previous apply's new test) so the patch can add them.
git -C "$TRACT_DIR" clean -fd -e target
git -C "$TRACT_DIR" apply "$REBIND"
git -C "$TRACT_DIR" apply "$RESIZE"
echo "tract $(git -C "$TRACT_DIR" rev-parse HEAD) + patches/tract-rebind-3831.patch + vendor/tract/f370faa-symbolic-resize-ceil.patch"
