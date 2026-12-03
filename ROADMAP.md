# Roadmap

## Future releases

### WebGL 2 support

Current state: partial.

The backend picker (`pulsefx-core/backend-picker.mjs`) falls back WebGPU → WebGL2 → CPU, and `sdk/demo/gpu-session.js` `createWebGL2Session` draws mask-mix, blur, crossfade and present. `pulsefx-video`'s PixelLab compositor is WebGPU-only (no WebGL2 path), and the props pass and flame shader are WGSL.

Scope: a parallel WebGL2 compositor adapter behind `compositor.js`'s interface (PixelLab not rewritten; changes listed in `PIXELLAB-CHANGES.md`), with GLSL ports of motion warp, mask hold, refine, overlay and props, fed by Tract's CPU wasm mask.

Blockers: per-frame mask upload, the shader ports, and performance not yet measured.
