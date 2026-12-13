# Compatibility

Browser workarounds live in pulsefx-core and are covered by the tests next to them. They are not implied by a user-agent check unless the workaround itself is Firefox's completion timer.

## Firefox completion poll

`pulsefx-core/firefox-poll.mjs`

Firefox completes `mapAsync` and `queue.onSubmittedWorkDone` from a 100 ms timer (`WebGPUParent::POLL_TIME_MS`). An empty `queue.submit([])` while a completion is outstanding flushes that timer. Measured on Firefox 155: without the kick, idle completion stays on the 100 ms tick.

- One kicker per GPU device. Several outstanding completions on that device share it.
- The first kick waits 0.5 ms. The gap doubles up to 8 ms.
- The timer stops when nothing is outstanding.
- Chrome and Safari already complete without this, so the kicker does not run there.
- `auto` does not read the user agent. It awaits one unsolicited `onSubmittedWorkDone`. If that takes 50 ms or more, the completion is sitting on a timer and the kick is enabled. A few milliseconds means the kick stays off. `on` and `off` still force it. `isFirefox` remains exported and unused by `auto`.
- `attachDevicePolls` is applied to every device pulsefx-core creates: the compositor device and the tract device. A shared device is one object, so one kicker. Two devices get two kickers.

Tests: `pulsefx-core/firefox-poll.test.mjs`, `pulsefx-core/firefox-poll-switch.test.mjs`.

## Worker startup

`pulsefx-core/worker.js`

Chrome drops the first `postMessage` if it arrives before `onmessage` is set. A top-level `await` yields during evaluation, so the canvas transfer is lost and nothing is drawn.

- `self.onmessage` is assigned while the script evaluates.
- Module imports run inside that handler. There is no top-level `await`.

Test: `pulsefx-core/worker-shape.test.mjs`.

## Restarting a video source

`pulsefx-core/video-source.mjs`

On stop, Chrome keeps the old `currentSrc` with `readyState` 0 if the element only has `src` overwritten. The next `play()` then waits forever. `releaseVideoSource` pauses, clears `srcObject`, and, when a `src` attribute is set, removes it and calls `load()`. `assignVideoSource` always assigns the new URL. It does not skip the assignment because `currentSrc` still names the previous file.

This applies to the camera preview and to a background video. Swapping or disabling a `backgroundReplace` video releases the element the decoder created.

Tests: `pulsefx-core/video-source.test.mjs`.

## Subgroup matrices (opt-in, off by default)

`pulsefx-core/cooperative.mjs`, `fx-inference/subgroup-matrices.mjs`

Tract's matrix kernels need `subgroups` and Chromium's `chromium-experimental-subgroup-matrix` (Unsafe WebGPU / experimental flags). f16 kernels also need `shader-f16` on the adapter. Detection reads `adapter.features` and `adapter.info` only. It does not read a user agent. Safari does not expose the feature, so `supported` stays false there with no error.

The default is `inference: { subgroupMatrices: false }`. Device creation does not request the feature until that flag is true and `cooperativeSupport` passes. Otherwise the standard kernels are used. `getStats()` and `capabilities` report `{ subgroupMatrices: { requested, supported, active } }`.

This stays opt-in until the feature ships without a flag. Revisit the default then.

Tests: `pulsefx-core/cooperative.test.mjs`, `fx-inference/subgroup-matrices.test.mjs`.

## Matrix

| Workaround | Chrome | Firefox | Safari |
| --- | --- | --- | --- |
| Completion poll | Off in `auto`. Completions are prompt. `on` forces the empty submits. | On in `auto`. Required for `mapAsync` / `onSubmittedWorkDone`. | Off in `auto`. Same as Chrome. |
| Worker `onmessage` before any await | Required. The first message is dropped otherwise. | The same pattern is safe. | The same pattern is safe. |
| `removeAttribute('src')` + `load()` | Required when restarting a file or background video. | Harmless. | Harmless. |
| Subgroup matrices | Off unless `inference.subgroupMatrices` is true and the adapter reports them. A Chrome UA does not turn them on. | Off unless the adapter reports the features. | No support. The missing features are a silent fallback, not an error. |

WebGL2 and the CPU wasm path do not create a WebGPU device, so they do not start a completion poll. The worker and video rules still apply.

## 1.0.0-rc.1 headless run

Run on this Linux machine on 13 Dec 2026 with the wasm from `scripts/build-wasm.sh` (rustc 1.100.1, wasm-opt 108, wasm-bindgen 0.2.130). The page was `samples/playground/?source=sample720`. NNEF archives were not in the tree (`scripts/convert-models.sh` was not run). Repeat with `node scripts/browser-rc-check.mjs chrome` or `firefox`.

### Chrome

Google Chrome 157.0.8103.50, headless, SwiftShader (`--use-angle=swiftshader --enable-unsafe-webgpu`). `navigator.gpu.requestAdapter()` returned an adapter. `shader-f16` was not in `adapter.features`.

- Segmentation: the page resolved `rvm` to `rvm-fp32` (no `shader-f16`). After 25 seconds the status was `passthrough`, capture 1280×720, `sent` 0, masks 0. After 90 seconds there was still no output frame. No composited frame was measured.
- Face: party hat was on. Face tracking stopped with `HTTP 404` for `blaze_face_short_range.nnef.tgz` and `face_landmark_192.nnef.tgz`. The face was not tracked.
- Noise suppression: DeepFilterNet3 did not load (`dfn3_enc.nnef.tgz: not in the archive`). FastEnhancer failed to fetch. GTCRN failed a sha256 check (`b4718df6228e` against the manifest `cfb386177bf5`). No suppressor became active.

### Firefox

Mozilla Firefox 162.0, headless, `dom.webgpu.enabled` set. `navigator.gpu` exists. `requestAdapter()` returned no adapter. Segmentation, face tracking, and noise suppression were not started, because video effects require a WebGPU adapter.

### Safari

Not tested. This machine is Linux and has no Safari.

Manual checklist, on macOS or iOS Safari with WebGPU, over localhost or HTTPS, after `./scripts/fetch-release-wasm.sh` and `./fetch-assets.sh`:

1. Open `/samples/playground/?source=sample720`. Confirm the picture is 1280×720 and the model is `rvm` when `shader-f16` is present, or `rvm-fp32` when it is not. Confirm a masked frame replaces the passthrough picture.
2. Turn on the party hat. Confirm the face line says tracked, not an HTTP or NNEF error.
3. Start audio. Confirm the active model is `dfn3-48k` and the execution line says the worker.
4. Switch the video model once and confirm the output track element does not change.
