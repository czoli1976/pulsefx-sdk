# PulseFX future improvements

Documentation only. None of these items are implemented by this file.

Status values: `not started`, `in progress`, `done`.

## Error handling and graceful fallback

- [ ] **Status: not started.** If a model fails to load mid-session, swap to a safe default model or fall back to a clean bypass. Surface a diagnostic the app can act on: which model failed, why, and whether the session is running the default model or bypass.

## Session lifecycle recovery

- [ ] **Status: not started.** Define mid-session behavior for camera device changes, LiveKit track network drops, and app backgrounding. Pause cleanly, flush buffers, and resume without a visible glitch.

## Motion-mask quality

From the Native motion-warp analysis of `shared/shaders/mask_warp.wgsl` and `native/pulsefx-video/src/motion.rs`. The warp uses linear sampling and clamp-to-edge. `flow.z` is one similarity confidence for the whole field. On Native, `set_mask_frame` is updated after every composite, so a mask inferred on the current frame can still be warped by the previous frame's flow.

- [ ] **Status: not started.** Re-anchor the mask frame id to the inference frame, and skip the warp when that id equals the current camera frame. This matches web `shouldWarp`. Validate with a frame-pairing test: a mask inferred on frame N must be unchanged when frame N is composited with motion on.
- [ ] **Status: not started.** Blend the warped mask toward the latest inferred mask where local flow confidence is low, instead of using one global `flow.z` gate.
- [ ] **Status: not started.** After the bilinear warp, restore the matte edge with a threshold or a short morphological open/close. This cleans softness; it does not correct a wrong shift.

## Benchmark harness

Design: [`benchmark-harness-design.md`](benchmark-harness-design.md).

- [ ] **Status: not started.** Build the harness. Use 2–3 curated Microsoft Video Conferencing Dataset samples covering different resolutions, lighting, and motion. Filenames are still placeholders: `<VCD_SAMPLE_1_FILENAME>`, `<VCD_SAMPLE_2_FILENAME>`, and optional `<VCD_SAMPLE_3_FILENAME>`.

## Web SDK tree shaking

The web SDK is source-only ESM. There is no bundler and no `sideEffects` flag. Importing `pulsefx/index.mjs` statically pulls audio modules even for a video-only page. Model weights are fetched at runtime; that is lazy loading, not tree shaking.

- [ ] **Status: not started.** Stop static audio re-exports from `web/sdk/pulsefx/index.mjs`. Load `listAudioModels` and `minLatencySamples` only from the audio entry, or behind `import()`.
- [ ] **Status: not started.** Give `pulsefx-video/index.mjs` a smaller runtime entry. Props, weather, face tracking, and overlay helpers should load when those APIs are used.
- [ ] **Status: not started.** If a bundler is added, set `"sideEffects": false` on the packages and keep worker, worklet, wasm, and weight URLs as separate assets.
- [ ] **Status: not started.** Mark the three eager noise-suppression models (`fastenhancer-t-48k`, `fastenhancer-b-48k`, `gtcrn-16k`) lazy so start-up fetches only the requested model.
- [ ] **Status: not started.** Fetch `overlay.wgsl` only when overlay is used, matching the prop and weather shaders.

## WebGL2 compositor fallback

The live web compositor in `web/sdk/pulsefx-video/compositor.js` is WebGPU only. `Compositor.create` calls `canvas.getContext('webgpu')`, and `videoEffectsSupport` refuses a browser with no `navigator.gpu`. Many browsers and devices still lack WebGPU, so a WebGL2 backend would broaden compatibility.

`pulsefx-video` has no WebGL2 references and no compositor backend abstraction to extend. Nearby code that is not on the live path: `pulsefx-core/backend-picker.mjs` can resolve compositor `webgl2`; `web/sdk/demo/gpu-session.js` has `createWebGL2Session`; `pulsefx-compositor/glsl/` holds mask-mix, blur, crossfade, downsample, and overlay shaders; `gpu-plan.mjs` notes a WebGL2 `texImage2D` upload. That demo session is not the full pass set: motion warp, temporal mask hold, and mask refinement are missing.

- [ ] **Status: not started.** Add a WebGL2 backend for the live `pulsefx-video` compositor, covering the current pass set, so video effects can run without WebGPU.

## Hero landing page

The hero page at `web/site/index.html` currently describes only the web SDK. It does not mention the Native SDK.

- [ ] **Status: not started.** Update the hero landing page at `web/site/index.html` to mention the Native SDK (Rust, iOS, Android) alongside the web SDK. This is the last remaining documentation item.

## Compatibility matrix

Native coverage for Linux, Windows, and Mac is already provided by the LiveKit Rust SDK CI matrix and does not need to be added again.

The web SDK compatibility matrix should target three browsers: Chrome, Firefox, and Safari, if Safari can run in CI. Safari should use WebGPU as the default path when WebGPU is supported, and fall back to WebGL2 only when WebGPU is unavailable. Chrome and Firefox should exercise both WebGPU and WebGL2.

- [ ] **Status: not started.** Add a web compatibility matrix CI job for Chrome, Firefox, and Safari. Run WebGPU and WebGL2 on Chrome and Firefox. On Safari, use WebGPU when it is supported, and fall back to WebGL2 only when WebGPU is unavailable.
