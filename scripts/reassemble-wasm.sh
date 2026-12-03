#!/usr/bin/env bash
# Rebuild sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm from the 20 MiB parts.
# The two Tract wasms already fit under 20 MiB and are stored whole.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PKG="$ROOT/sdk/pulsefx-video/pkg"
OUT="$PKG/pixel_lab_web_bg.wasm"
PART0="$PKG/pixel_lab_web_bg.wasm.part.00"
PART1="$PKG/pixel_lab_web_bg.wasm.part.01"
EXPECT_HASH="9ab8d46cc7ea28d60057eb6faf64de70129f37acb45ea4b3e7cb042678ff41ed"
EXPECT_SIZE=27747363

if [[ ! -f "$PART0" || ! -f "$PART1" ]]; then
  echo "error: missing wasm parts under $PKG" >&2
  exit 1
fi

if [[ -f "$OUT" ]]; then
  got_size=$(wc -c < "$OUT" | tr -d ' ')
  got_hash=$(sha256sum "$OUT" | awk '{print $1}')
  if [[ "$got_size" == "$EXPECT_SIZE" && "$got_hash" == "$EXPECT_HASH" ]]; then
    echo "pixel_lab_web_bg.wasm already present and hash matches"
    exit 0
  fi
  echo "existing $OUT does not match expected hash; rebuilding"
fi

cat "$PART0" "$PART1" > "$OUT.part"
got_size=$(wc -c < "$OUT.part" | tr -d ' ')
got_hash=$(sha256sum "$OUT.part" | awk '{print $1}')
if [[ "$got_size" != "$EXPECT_SIZE" || "$got_hash" != "$EXPECT_HASH" ]]; then
  echo "error: reassembled wasm does not match expected hash" >&2
  echo "  size $got_size expected $EXPECT_SIZE" >&2
  echo "  sha256 $got_hash" >&2
  echo "  expected $EXPECT_HASH" >&2
  rm -f "$OUT.part"
  exit 1
fi
mv "$OUT.part" "$OUT"
echo "wrote $OUT  ($EXPECT_SIZE bytes, $EXPECT_HASH)"
