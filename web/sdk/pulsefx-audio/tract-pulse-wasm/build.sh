#!/bin/sh
# Builds sdk/pulsefx-audio/pulsefx_audio.wasm (simd128, like the page's fx_tract_wasm.wasm). Needs rustup stable + wasm32-unknown-unknown.
# Tract is sonos/tract v0.23.12, commit 0a2327ccc9747ff19729e57322647a4ad85d3044. scripts/prepare-tract.sh applies
# vendor/tract/f370faa-symbolic-resize-ceil.patch. Nothing is pushed upstream. On macOS, sha256sum may be `shasum -a 256`.
set -e; cd "$(dirname "$0")"
RUSTFLAGS="-C target-feature=+simd128 --cfg getrandom_backend=\"custom\"" cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/fx_tract_pulse_wasm.wasm ../../../pulsefx-audio/pulsefx_audio.wasm
ls -la ../../../pulsefx-audio/pulsefx_audio.wasm
if command -v sha256sum >/dev/null 2>&1; then sha256sum ../../../pulsefx-audio/pulsefx_audio.wasm; else shasum -a 256 ../../../pulsefx-audio/pulsefx_audio.wasm; fi
