# Backend picker

Inference and the compositor are selected separately. Neither choice reads a user agent. Each probe is a capability check: a WebGPU adapter request, `getContext('webgl2')` plus a draw-buffer or float-buffer extension, and `WebAssembly.validate` for WASM SIMD. The CPU compositor probe is the presence of that implementation.

```js
import { createBackendPicker, browserProbe, runtimeForModel } from './pulsefx-core/backend-picker.mjs';

const picker = createBackendPicker(browserProbe(), {
  onEvent(name, backends) {
    // 'backendselected' once, after the first successful select
  },
});

await picker.select({
  inference: { backend: 'auto' },   // 'auto' | 'webgpu' | 'wasm'
  compositor: { backend: 'auto' },  // 'auto' | 'webgpu' | 'webgl2' | 'cpu'
});

picker.getStats().backends;
// {
//   inference: { requested, resolved, fallbackReason },
//   compositor: { requested, resolved, fallbackReason },
// }

runtimeForModel('gtcrn', picker.getStats().backends.inference.resolved); // 'wasm'
```

## Inference chain

`inference.backend: 'auto'` tries tract-wgpu (WebGPU adapter and `requestDevice`), then tract on WASM SIMD. `'webgpu'` or `'wasm'` uses only that path and throws if the probe fails. There is no silent fallback.

Audio models with GRU or LSTM state (DeepFilterNet3, GTCRN, UL-UNAS, DTLN, and DPDFNet except `dpdfnet-baseline`, which has no ONNX GRU) run on WASM SIMD even when the rest of inference resolved to WebGPU. UL-UNAS and DPDFNet's `GruSeq`/`Scan` ops use `reset_every_turn`. In `auto`, every DPDFNet variant runs on wasm simd128. The 8 kHz and 48 kHz DPDFNet graphs fail on tract-wgpu and are forced to wasm. Tract is still the runtime. Rates, tiers, and the resampling stage are in `pulsefx-audio/README.md`. DPDFNet and UL-UNAS are in the wasm-audio name list so `auto` does not send them to tract-wgpu (`fuse_gemv_pair`). FastEnhancer is supported. DeepFilterNet3 (`dfn3-48k`) is the default noise-suppression model.

## Compositor chain

`compositor.backend: 'auto'` tries WebGPU, then WebGL2, then the CPU compositor. `'webgpu'`, `'webgl2'`, and `'cpu'` throw if that probe fails.

WebGL2 stays in that chain as best-effort. `createWebGL2Session` in `demo/gpu-session.js` compiles the mask-mix, blur, crossfade, and present programs once and draws them, and `backend-picker.test.mjs` asserts the auto step. It is not the full PulseFX compositor pass set: motion warp, temporal mask hold, and mask refinement are not in that session, and that gap is deferred. A WebGL2-only browser can still run inference on wasm and this compositor on webgl2. The two fields do not force each other.

## Device loss

`deviceLost()` runs the same request again. `auto` walks the chain with the probes as they are now, so a lost WebGPU device can resolve to WebGL2 or wasm. An explicit backend that no longer probes true throws. `backendselected` is not repeated.
