#!/bin/sh
# Builds sdk/pulsefx-audio/pulsefx_audio.wasm (simd128, like the page's fx_tract_wasm.wasm). Needs rustup stable + wasm32-unknown-unknown.
# Tract is sonos/tract main b6734741f, a git dependency in Cargo.toml (#3576 Istft, #3584 OpState export/import), no local
# patch (patches/ is kept only for history). Nothing is pushed upstream. On macOS, sha256sum may be `shasum -a 256`.
set -e; cd "$(dirname "$0")"
RUSTFLAGS="-C target-feature=+simd128 --cfg getrandom_backend=\"custom\"" cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/fx_tract_pulse_wasm.wasm ../../../pulsefx-audio/pulsefx_audio.wasm
ls -la ../../../pulsefx-audio/pulsefx_audio.wasm
if command -v sha256sum >/dev/null 2>&1; then sha256sum ../../../pulsefx-audio/pulsefx_audio.wasm; else shasum -a 256 ../../../pulsefx-audio/pulsefx_audio.wasm; fi
