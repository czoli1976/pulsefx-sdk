# PulseFX SDK modules

The public entry is `PulseFX.create` in `pulsefx/index.mjs`. One `MediaStream` in, one `MediaStream` out.

- `pulsefx-video/` — `createVideoEffects`, exposed as `fx.video`
- `pulsefx-audio/` — `createAudioEffects`, exposed as `fx.audio`
- `pulsefx-compositor/` — compositor helpers, props, overlay
- `pulsefx-core/` — wasm loading, logging, frame timing
- `fx-inference/` — video model manifest and selection

Tract v0.23.12 is the inference runtime. Video needs WebGPU. The voice gate is not in this release.

See the repository `README.md` and `docs/api-reference.md`.
