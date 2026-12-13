#!/usr/bin/env bash
# Build the shipped wasm from a local sonos/tract checkout.
# Never pushes. TRACT_DIR overrides the checkout.
# TRACT_BASE is fetched from github.com/sonos/tract (main f370faa).
# patches/tract-rebind-3831.patch is then committed locally as TRACT_REBIND
# (f370faa + sonos/tract#3831). That commit is not on GitHub.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TRACT_DIR="${TRACT_DIR:-$ROOT/third_party/tract}"
TRACT_BASE="${TRACT_BASE:-f370faa13ba10cf586b66b51e437ff72de4a8388}"
TRACT_REBIND="${TRACT_REBIND:-5e7bd47d95a8801ee8980b65453e83b9cc77a936}"
WASM_BINDGEN_VERSION="${WASM_BINDGEN_VERSION:-0.2.130}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
SUMS="$ROOT/SHA256SUMS"
SIZELOG="$ROOT/build/wasm-sizes.txt"
CPU_FEATURES=(--enable-simd --enable-bulk-memory --enable-multivalue --enable-nontrapping-float-to-int --enable-sign-ext --enable-reference-types --enable-mutable-globals)

need() { command -v "$1" >/dev/null 2>&1 || { echo "error: missing $1" >&2; exit 1; }; }
need git
need rustc
need cargo
need python3
need wasm-opt
need wasm-bindgen

rustc_ver=$(rustc --version | awk '{print $2}')
echo "rustc $rustc_ver"
# The tract checkout's rust-toolchain.toml selects "stable", which may not be
# this rustc and may lack the wasm32 target. Keep one compiler for every module.
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-$rustc_ver}"
python3 - << PY
import sys
parts = [int(x) for x in "${rustc_ver}".split(".")[:2]]
if parts < [1, 91]:
    sys.exit("error: rustc >= 1.91 required (Tract MSRV), found ${rustc_ver}")
PY

if ! rustup target list --installed | grep -q '^wasm32-unknown-unknown$'; then
  rustup target add wasm32-unknown-unknown
fi
if [[ "$(wasm-bindgen --version | awk '{print $2}')" != "$WASM_BINDGEN_VERSION" ]]; then
  cargo install wasm-bindgen-cli --version "$WASM_BINDGEN_VERSION" --locked
fi

if [[ ! -d "$TRACT_DIR/.git" ]]; then
  mkdir -p "$(dirname "$TRACT_DIR")"
  git clone https://github.com/sonos/tract.git "$TRACT_DIR"
fi
git -C "$TRACT_DIR" fetch origin "$TRACT_BASE"
git -C "$TRACT_DIR" checkout --force --detach FETCH_HEAD
git -C "$TRACT_DIR" apply --index "$ROOT/patches/tract-rebind-3831.patch"
GIT_AUTHOR_NAME='PulseFX' GIT_AUTHOR_EMAIL='pulsefx@local' GIT_AUTHOR_DATE='2026-12-13T17:20:00Z' \
GIT_COMMITTER_NAME='PulseFX' GIT_COMMITTER_EMAIL='pulsefx@local' GIT_COMMITTER_DATE='2026-12-13T17:20:00Z' \
  git -C "$TRACT_DIR" -c user.name='PulseFX' -c user.email='pulsefx@local' \
  commit -F "$ROOT/patches/tract-rebind-3831.msg"
got="$(git -C "$TRACT_DIR" rev-parse HEAD)"
if [[ "$got" != "$TRACT_REBIND" ]]; then
  echo "error: local tract commit $got != $TRACT_REBIND" >&2
  exit 1
fi
python3 "$ROOT/scripts/patch-pixel-lab-nnef.py" "$TRACT_DIR"
TRACT_COMMIT="$(git -C "$TRACT_DIR" rev-parse HEAD)"
echo "tract $TRACT_COMMIT"
for cargo in "$ROOT/build/rust/fx-tract-wasm/Cargo.toml" "$ROOT/sdk/pulsefx-audio/tract-pulse-wasm/Cargo.toml"; do
  if ! grep -q "$TRACT_COMMIT" "$cargo"; then
    echo "error: $cargo does not pin $TRACT_COMMIT" >&2
    echo "The cargo file must mention $TRACT_COMMIT (the local rebind revision)." >&2
    exit 1
  fi
done

bytes() { wc -c < "$1" | tr -d ' '; }
record() { echo "$1" | tee -a "$SIZELOG"; }

mkdir -p "$ROOT/build"
: > "$SIZELOG"
record "# wasm sizes, tract $TRACT_COMMIT, rustc $(rustc --version), wasm-opt $(wasm-opt --version | head -1)"

# Copy Cargo output aside, then pick the smaller of wasm-opt -O3 and -Oz that still validates.
optimise() {
  local src="$1" dest="$2" label="$3"
  shift 3
  local extra=("$@")
  local before after3 afterz choice
  before=$(bytes "$src")
  record "cargo  $label  $before"
  wasm-opt -O3 "${CPU_FEATURES[@]}" "${extra[@]}" --strip-debug --strip-producers "$src" -o "$dest.o3" || return 1
  wasm-opt -Oz "${CPU_FEATURES[@]}" "${extra[@]}" --strip-debug --strip-producers "$src" -o "$dest.oz" || return 1
  after3=$(bytes "$dest.o3")
  afterz=$(bytes "$dest.oz")
  record "opt-O3 $label  $after3"
  record "opt-Oz $label  $afterz"
  if [[ "$afterz" -le "$after3" ]]; then choice="$dest.oz"; else choice="$dest.o3"; fi
  mv "$choice" "$dest"
  rm -f "$dest.o3" "$dest.oz"
  record "kept   $label  $(bytes "$dest")"
}

build_cpu() {
  local crate="$1" outname="$2" dest="$3" extra_rustflags="${4:-}"
  local flags="-C target-feature=+simd128${extra_rustflags} --cfg getrandom_backend=\"custom\""
  echo "building $outname"
  ( cd "$crate" && RUSTFLAGS="$flags" cargo build --release --target wasm32-unknown-unknown )
  local built="$crate/target/wasm32-unknown-unknown/release/${outname}.wasm"
  if [[ ! -f "$built" ]]; then echo "error: missing $built" >&2; exit 1; fi
  optimise "$built" "$dest" "$outname"
}

build_cpu "$ROOT/sdk/pulsefx-audio/tract-pulse-wasm" fx_tract_pulse_wasm "$ROOT/sdk/pulsefx-audio/pulsefx_audio.wasm"
build_cpu "$ROOT/build/rust/fx-tract-wasm" fx_tract_wasm "$ROOT/sdk/pulsefx-video/pulsefx_video_face.wasm"

# Relaxed-simd audio build is measured, not installed, unless PULSEFX_INSTALL_RELAXED=1.
RELAXED_DIR="${RELAXED_DIR:-$ROOT/build/relaxed}"
mkdir -p "$RELAXED_DIR"
(
  cd "$ROOT/sdk/pulsefx-audio/tract-pulse-wasm"
  CARGO_TARGET_DIR="$RELAXED_DIR/target" \
    RUSTFLAGS='-C target-feature=+simd128,+relaxed-simd --cfg getrandom_backend="custom"' \
    cargo build --release --target wasm32-unknown-unknown
)
if ! optimise "$RELAXED_DIR/target/wasm32-unknown-unknown/release/fx_tract_pulse_wasm.wasm" \
  "$RELAXED_DIR/pulsefx_audio.wasm" "pulsefx_audio+relaxed-simd" --enable-relaxed-simd; then
  record "relaxed wasm-opt failed; not installed (binaryen cannot parse this module)"
  rm -f "$RELAXED_DIR/pulsefx_audio.wasm"
fi

echo "building pixel-lab-web (segmenter)"
( cd "$TRACT_DIR" && cargo build --release -p pixel-lab-web --lib --target wasm32-unknown-unknown )
SEG_CARGO="$TRACT_DIR/target/wasm32-unknown-unknown/release/pixel_lab_web.wasm"
record "cargo  pixel_lab_web  $(bytes "$SEG_CARGO")"
# wasm-opt before wasm-bindgen. binaryen 108, run after bindgen, exports the funcref
# table as __wbindgen_externrefs and the glue's table.set(undefined) throws.
optimise "$SEG_CARGO" "$ROOT/build/pulsefx_video_bg.pre.wasm" "pulsefx_video_bg-prebindgen"
rm -rf "$ROOT/sdk/pulsefx-video/pkg/snippets"
wasm-bindgen --target web --out-name pulsefx_video --remove-name-section --remove-producers-section \
  --out-dir "$ROOT/sdk/pulsefx-video/pkg" "$ROOT/build/pulsefx_video_bg.pre.wasm"
record "bindgen pulsefx_video_bg  $(bytes "$ROOT/sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm")"
rm -f "$ROOT/build/pulsefx_video_bg.pre.wasm"

# One module: segmenter + audio/face ABI, Tract core linked once, wasm-bindgen, getrandom wasm_js.
# The face rlib is not linked; its C symbols match the audio crate and would collide.
echo "building pulsefx_full (segmenter + audio ABI)"
FULL_DIR="$ROOT/build/pulsefx-full"
mkdir -p "$FULL_DIR"
( cd "$TRACT_DIR" && RUSTFLAGS='-C target-feature=+simd128' cargo build --release -p pixel-lab-web --lib --target wasm32-unknown-unknown --features full )
optimise "$TRACT_DIR/target/wasm32-unknown-unknown/release/pixel_lab_web.wasm" \
  "$FULL_DIR/pulsefx_full.pre.wasm" "pulsefx_full-prebindgen"
wasm-bindgen --target web --out-name pulsefx_full --remove-name-section --remove-producers-section \
  --out-dir "$FULL_DIR" "$FULL_DIR/pulsefx_full.pre.wasm"
mv "$FULL_DIR/pulsefx_full_bg.wasm" "$FULL_DIR/pulsefx_full.wasm"
python3 - << PY
from pathlib import Path
p = Path("$FULL_DIR/pulsefx_full.js")
p.write_text(p.read_text().replace("new URL('pulsefx_full_bg.wasm'", "new URL('pulsefx_full.wasm'"))
PY
record "bindgen pulsefx_full  $(bytes "$FULL_DIR/pulsefx_full.wasm")"
rm -f "$FULL_DIR/pulsefx_full.pre.wasm" "$FULL_DIR/pulsefx_full.d.ts" "$FULL_DIR/pulsefx_full_bg.wasm.d.ts"

# Checksums, manifest hashes and pkg/BUILD.json. Rerun this alone after a later
# Tract rebuild: node scripts/write-build-records.mjs
TRACT_COMMIT="$TRACT_COMMIT" TRACT_DIR="$TRACT_DIR" node "$ROOT/scripts/write-build-records.mjs" | tee -a "$SIZELOG"
echo "wasm-bindgen $(wasm-bindgen --version)"
echo "wrote $SUMS"
echo "sizes in $SIZELOG"
