#!/usr/bin/env bash
# Build the shipped wasm from a read-only sonos/tract checkout.
# Never pushes. Override the checkout with TRACT_DIR and the git ref with TRACT_REF.
# TRACT_REF=main is for experiments. The default matches the wasm shipped in this tree.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TRACT_DIR="${TRACT_DIR:-$ROOT/third_party/tract}"
TRACT_REF="${TRACT_REF:-b6734741fe97c4277a86a4b9451d8688867dc031}"
WASM_BINDGEN_VERSION="${WASM_BINDGEN_VERSION:-0.2.130}"
RUSTFLAGS_CPU='-C target-feature=+simd128 --cfg getrandom_backend="custom"'
SUMS="$ROOT/SHA256SUMS"

need() { command -v "$1" >/dev/null 2>&1 || { echo "error: missing $1" >&2; exit 1; }; }
need git
need rustc
need cargo
need python3

if ! rustup target list --installed 2>/dev/null | grep -q '^wasm32-unknown-unknown$'; then
  rustup target add wasm32-unknown-unknown
fi

if [[ ! -d "$TRACT_DIR/.git" ]]; then
  mkdir -p "$(dirname "$TRACT_DIR")"
  git clone --filter=blob:none https://github.com/sonos/tract.git "$TRACT_DIR"
fi
git -C "$TRACT_DIR" fetch --tags origin
git -C "$TRACT_DIR" checkout --detach "$TRACT_REF"
TRACT_COMMIT="$(git -C "$TRACT_DIR" rev-parse HEAD)"
echo "tract $TRACT_COMMIT"
echo "rustc $(rustc --version)"

# Point the CPU crates at this checkout without editing the committed git rev,
# by exporting a patch via [patch] in .cargo/config.toml local to the build.
# The crates' Cargo.toml still names the git rev; CARGO_NET and --offline are
# not assumed. When TRACT_REF differs from that rev, pass --manifest and use
# a temporary .cargo config with paths. Implemented as a path override file
# that cargo reads when PULSEFX_TRACT_PATCH=1.
patch_file() {
  local crate="$1"
  local cfg="$crate/.cargo/config.toml"
  mkdir -p "$crate/.cargo"
  cat > "$cfg" <<EOF
[patch.'https://github.com/sonos/tract']
tract-onnx = { path = "$TRACT_DIR/onnx" }
tract-core = { path = "$TRACT_DIR/core" }
tract-pulse = { path = "$TRACT_DIR/pulse" }
EOF
}

build_cpu() {
  local crate="$1" outname="$2" dest="$3"
  patch_file "$crate"
  ( cd "$crate" && RUSTFLAGS="$RUSTFLAGS_CPU" cargo build --release --target wasm32-unknown-unknown --locked || \
      RUSTFLAGS="$RUSTFLAGS_CPU" cargo build --release --target wasm32-unknown-unknown )
  local built="$crate/target/wasm32-unknown-unknown/release/${outname}.wasm"
  if [[ ! -f "$built" ]]; then echo "error: missing $built" >&2; exit 1; fi
  cp "$built" "$dest"
  if command -v wasm-opt >/dev/null 2>&1; then
    wasm-opt -O3 --enable-simd --strip-debug --strip-producers "$dest" -o "$dest.opt"
    mv "$dest.opt" "$dest"
    echo "wasm-opt applied to $dest"
  else
    echo "wasm-opt not installed; left Cargo release output for $dest"
  fi
  rm -rf "$crate/.cargo"
}

build_cpu "$ROOT/sdk/pulsefx-audio/tract-pulse-wasm" fx_tract_pulse_wasm "$ROOT/sdk/pulsefx-audio/pulsefx_audio.wasm"
build_cpu "$ROOT/build/rust/fx-tract-wasm" fx_tract_wasm "$ROOT/sdk/pulsefx-video/fx_tract_wasm.wasm"

( cd "$ROOT/sdk/pulsefx-audio/earshot-wasm" && RUSTFLAGS='-C target-feature=+simd128' cargo build --release --target wasm32-unknown-unknown )
cp "$ROOT/sdk/pulsefx-audio/earshot-wasm/target/wasm32-unknown-unknown/release/fx_earshot_wasm.wasm" \
  "$ROOT/sdk/pulsefx-audio/fx_earshot.wasm"

if ! command -v wasm-bindgen >/dev/null 2>&1 || [[ "$(wasm-bindgen --version | awk '{print $2}')" != "$WASM_BINDGEN_VERSION" ]]; then
  cargo install wasm-bindgen-cli --version "$WASM_BINDGEN_VERSION" --locked
fi
( cd "$TRACT_DIR/examples/pixel-lab/web" && cargo build --release -p pixel-lab-web --lib --target wasm32-unknown-unknown )
rm -rf "$ROOT/sdk/pulsefx-video/pkg/snippets"
wasm-bindgen --target web --out-dir "$ROOT/sdk/pulsefx-video/pkg" \
  "$TRACT_DIR/target/wasm32-unknown-unknown/release/pixel_lab_web.wasm"
# The segmenter stays named pixel_lab_web_*. It is not merged with the face engine.
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -O3 --enable-simd --strip-debug --strip-producers \
    "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm" -o "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm.opt"
  mv "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm.opt" "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm"
fi

{
  echo "# sha256  bytes  path  tract=$TRACT_COMMIT rustc=$(rustc --version)"
  sha256sum \
    "$ROOT/sdk/pulsefx-audio/pulsefx_audio.wasm" \
    "$ROOT/sdk/pulsefx-audio/fx_earshot.wasm" \
    "$ROOT/sdk/pulsefx-video/fx_tract_wasm.wasm" \
    "$ROOT/sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm" \
    | sed "s|$ROOT/||"
} | tee "$SUMS"
echo "wasm-bindgen $(wasm-bindgen --version)"
echo "wrote $SUMS"
