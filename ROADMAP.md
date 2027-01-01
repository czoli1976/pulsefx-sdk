# Roadmap

## Native SDK

Native is the post-RC.1 Rust workspace in `native/`. Current scope is the call path: I420, NV12, Apple `CVPixelBuffer`, Metal or wgpu inference, DeepFilterNet3 audio, and LiveKit adapters.

Web-only for now: head-locked props, face tracking, logo overlay, weather, looping video backgrounds, uncertain-mask hold, motion warp, and the rest of the browser audio catalogue.

Do not treat Native as a port of the whole web handle. Add a Native feature when a native caller needs it.

## Future releases

### WebGL 2 support

Current state: partial.

The backend picker (`web/sdk/pulsefx-core/backend-picker.mjs`) falls back WebGPU → WebGL2 → CPU, and `web/sdk/demo/gpu-session.js` `createWebGL2Session` draws mask-mix, blur, crossfade and present. The PulseFX compositor is WebGPU-only (no WebGL2 path), and the props pass and flame shader are WGSL.

Scope: a parallel WebGL2 compositor adapter behind `compositor.js`'s interface (the compositor is not rewritten; changes listed in `PIXELLAB-CHANGES.md`), with GLSL ports of motion warp, mask hold, refine, overlay and props, fed by Tract's CPU wasm mask.

Blockers: per-frame mask upload, the shader ports, and performance not yet measured.
