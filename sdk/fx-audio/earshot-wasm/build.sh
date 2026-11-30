#!/bin/sh
# Builds prototype/wasm/fx_earshot.wasm (wasm32 + simd128, as in the earlier dsp-bench). Needs `rustup default stable` + `rustup target add wasm32-unknown-unknown`.
set -e; cd "$(dirname "$0")"
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown --target-dir "${TMPDIR:-/tmp}/fx-earshot-target" --locked 2>/dev/null || RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown --target-dir "${TMPDIR:-/tmp}/fx-earshot-target"
cp "${TMPDIR:-/tmp}/fx-earshot-target/wasm32-unknown-unknown/release/fx_earshot_wasm.wasm" ../../../prototype/wasm/fx_earshot.wasm
sha256sum ../../../prototype/wasm/fx_earshot.wasm; ls -l ../../../prototype/wasm/fx_earshot.wasm
