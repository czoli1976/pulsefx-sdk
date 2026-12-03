#!/usr/bin/env bash
# Build the shipped wasm from a read-only sonos/tract checkout.
# Never pushes. TRACT_DIR overrides the checkout. TRACT_REF overrides the pin
# (default is sonos/tract main b8b67bf1). TRACT_REF=main checks out the branch tip.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TRACT_DIR="${TRACT_DIR:-$ROOT/third_party/tract}"
TRACT_REF="${TRACT_REF:-b8b67bf1da22ae92dbdd20b3faf3ad8a81717305}"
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
git -C "$TRACT_DIR" fetch origin "$TRACT_REF"
git -C "$TRACT_DIR" checkout --detach FETCH_HEAD
TRACT_COMMIT="$(git -C "$TRACT_DIR" rev-parse HEAD)"
echo "tract $TRACT_COMMIT"
for cargo in "$ROOT/build/rust/fx-tract-wasm/Cargo.toml" "$ROOT/sdk/pulsefx-audio/tract-pulse-wasm/Cargo.toml"; do
  if ! grep -q "$TRACT_COMMIT" "$cargo"; then
    echo "error: $cargo does not pin $TRACT_COMMIT" >&2
    echo "Set TRACT_REF to the rev in Cargo.toml, or update the rev first." >&2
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
  wasm-opt -O3 "${CPU_FEATURES[@]}" "${extra[@]}" --strip-debug --strip-producers "$src" -o "$dest.o3"
  wasm-opt -Oz "${CPU_FEATURES[@]}" "${extra[@]}" --strip-debug --strip-producers "$src" -o "$dest.oz"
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
optimise "$RELAXED_DIR/target/wasm32-unknown-unknown/release/fx_tract_pulse_wasm.wasm" \
  "$RELAXED_DIR/pulsefx_audio.wasm" "pulsefx_audio+relaxed-simd" --enable-relaxed-simd

( cd "$ROOT/sdk/pulsefx-audio/earshot-wasm" && RUSTFLAGS='-C target-feature=+simd128' cargo build --release --target wasm32-unknown-unknown )
optimise "$ROOT/sdk/pulsefx-audio/earshot-wasm/target/wasm32-unknown-unknown/release/fx_earshot_wasm.wasm" \
  "$ROOT/sdk/pulsefx-audio/fx_earshot.wasm" "fx_earshot"

echo "building pixel-lab-web (segmenter)"
( cd "$TRACT_DIR" && cargo build --release -p pixel-lab-web --lib --target wasm32-unknown-unknown )
SEG_CARGO="$TRACT_DIR/target/wasm32-unknown-unknown/release/pixel_lab_web.wasm"
record "cargo  pixel_lab_web  $(bytes "$SEG_CARGO")"
rm -rf "$ROOT/sdk/pulsefx-video/pkg/snippets"
wasm-bindgen --target web --remove-name-section --remove-producers-section \
  --out-dir "$ROOT/sdk/pulsefx-video/pkg" "$SEG_CARGO"
# wasm-bindgen names the glue after the crate. Publish it as pulsefx_video.
mv "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm" "$ROOT/sdk/pulsefx-video/pkg/pulsefx_video_bg.unopt.wasm"
python3 - << PY
from pathlib import Path
pkg = Path("$ROOT/sdk/pulsefx-video/pkg")
js = (pkg / "pixel_lab_web.js").read_text()
js = js.replace("pixel_lab_web_bg.wasm", "pulsefx_video_bg.wasm")
js = js.replace("pixel_lab_web_bg.js", "pulsefx_video_bg.js")
(pkg / "pulsefx_video.js").write_text(js)
dts = pkg / "pixel_lab_web.d.ts"
if dts.exists():
    (pkg / "pulsefx_video.d.ts").write_text(dts.read_text().replace("pixel_lab_web_bg.wasm", "pulsefx_video_bg.wasm"))
PY
rm -f "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web.js" \
      "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web.d.ts" \
      "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm.d.ts"
optimise "$ROOT/sdk/pulsefx-video/pkg/pulsefx_video_bg.unopt.wasm" \
  "$ROOT/sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm" "pulsefx_video_bg"
rm -f "$ROOT/sdk/pulsefx-video/pkg/pulsefx_video_bg.unopt.wasm"

{
  echo "# sha256  bytes  path  tract=$TRACT_COMMIT rustc=$(rustc --version)"
  sha256sum \
    "$ROOT/sdk/pulsefx-audio/pulsefx_audio.wasm" \
    "$ROOT/sdk/pulsefx-audio/fx_earshot.wasm" \
    "$ROOT/sdk/pulsefx-video/pulsefx_video_face.wasm" \
    "$ROOT/sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm" \
    "$RELAXED_DIR/pulsefx_audio.wasm" \
    | sed "s|$ROOT/||"
} | tee "$SUMS"
echo "wasm-bindgen $(wasm-bindgen --version)"
echo "wrote $SUMS"
echo "sizes in $SIZELOG"
