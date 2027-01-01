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

## 1.0.0-rc.1 Mac run, 19 Dec 2026

Apple M4, Chrome 159.0.8154.110, headless, `--enable-unsafe-webgpu`. The adapter was Apple Metal 3, and `shader-f16` was present. The page was `samples/playground/?source=sample720`. Wasm was the 19 Dec 2026 build from Tract v0.23.12. The converted NNEF archives were in the tree. The playground fp16 switch was off, so the session reported `f16` false.

- Load: status stayed `passthrough` and the raw camera was shown while RVM loaded. The first ready sample had `sent` 9 and `outputFrames` 7, about 1.0 s after Start. RVM reported 208 GPU ops.
- Model switch: `mediapipe-landscape` replaced RVM. During the switch the processed canvas stayed visible and the raw bypass stayed hidden. After the switch, status was `ready`, `sent` 49, `outputFrames` 48, 104 GPU ops, same output track.
- Device rebind: in the same Chrome, `Segmenter.create` on `pp_humanseg_v2`, then `device.destroy()` and `segmenter.rebind()`. `compile_pipelines` ran before and after. The mask matched: `maxAbs` 0 over 36864 pixels. The device object changed. A live playground `device.destroy()` was not forced in this run.

## 1.0.0-rc.1 Mac run, 20 Dec 2026

Same Mac, same Tract v0.23.12 wasm. The playground Source list no longer offers `sample720`. These walks used `samples/playground/?autostart=0`.

### Chrome

Headless Chrome 159.0.8154.110, `--enable-unsafe-webgpu`, fake camera. `navigator.gpu` was true. The Source list showed the fake camera and the test clip marked not included.

- Video: Start reached `ready` on `rvm`. Capture negotiated 1280 × 720 at 20 fps. The ready sample had `sent` 7, `outputFrames` 8, and 208 GPU ops.
- Face: party hat loaded `blazeface-short+landmarker-192-f32`. The face wasm load took about 295 ms. The fake camera has no face, so `tracked` stayed false after 259 detector runs. `lastMs` was about 4.6. The earlier 19 Dec `sample720` walk did track a face.
- Audio: monitor was off. DeepFilterNet3 ran `active dfn3-48k` at 48 kHz with a 10 ms hop, stage `erbdf`. Frame time was 0.83 / 1.48 / 7.45 ms. Tract time was 0.65 / 1.14 / 5.59 ms. After Stop, the controls read Start audio and Start camera, and the audio stats read `audio: stopped`.

### Firefox

Firefox 162.0.1 from `~/Applications/Firefox.app`, headed WebDriver. Headless Firefox on this Mac exits with `Could not find profile folder`. `navigator.gpu` was true, and the adapter reported `shader-f16`.

- Video: 1280 × 720 failed with `This camera cannot capture at that size` on the fake camera. At 640 × 360 the page reached `ready` on `rvm`, negotiated 640 × 360 at 30 fps, `sent` 12, `outputFrames` 14, 208 GPU ops.
- Face: party hat loaded the same 192 landmarker. Load took about 300 ms. The fake camera has no face, so `tracked` stayed false after 82 detector runs. `lastMs` was about 5.3.
- Audio: monitor was off. DeepFilterNet3 ran `active dfn3-48k` at 48 kHz with a 10 ms hop. Frame time was 0.92 / 1.24 / 2.32 ms. After Stop, audio and camera were idle.

### Safari

Safari 27.3 opened the playground. The tab title was `PulseFX — Playground`. The page showed Tract v0.23.12 and the `GPU WebGPU` badge.

- Video: `samples/playground/` autostarted the MacBook Air Camera. The page reached LIVE on RVM MobileNetV3 fp16. Capture negotiated 1280 × 720 at 30 fps. One live sample showed FPS 31.1, frame 6.6 ms, mask 23.3 ms, `sent` 40, `outputs` 42, and 208 tract-wgpu ops. `f16` was false.
- Face: `samples/playground/?props=party-hat` drew the party hat on the tracked head. One live sample showed FPS 30.0, frame 6.6 ms, mask 23.4 ms, `sent` 117, `outputs` 118, and 208 ops.
- Audio: Start audio was not clicked. Allow remote automation is off, Allow JavaScript from Apple Events is off, and this session has no assistive access, so the DeepFilterNet3 control could not be pressed from here.

After the walk, the page was reopened at `?autostart=0` so the camera stopped.

## Mac run, 22 Dec 2026

Same Mac, same Tract v0.23.12 wasm, `main` at `4eb793e`. These walks used the playground on `PulseFX.create` and the MacBook Air Camera. Wasm hashes matched `SHA256SUMS`.

### Chrome

Headed Chrome 159.0.8154.113, `--enable-unsafe-webgpu`. The adapter was Apple Metal 3, and `shader-f16` was present. `navigator.gpu` was true.

- Video: Start reached `ready` on `rvm`. Capture negotiated 1280 × 720 at 30 fps. The ready sample had `sent` 11 and `outputFrames` 13. One live frame budget read 19.5 / 32.8 ms. A later live sample showed FPS 30.0, mask 22.6 ms, and composite 1.1 ms.
- Audio: DeepFilterNet3 ran `active dfn3-48k` at 48 kHz with a 10 ms hop, on the worker. Frame time was 0.97 / 1.39 / 10.42 ms. After Stop, the controls read Start audio and Start camera.

### Firefox

Firefox 162.0.1 from `~/Applications/Firefox.app`, headed WebDriver, real camera. `navigator.gpu` was true, and the adapter reported `shader-f16`.

- Video: Start reached `ready` on `rvm`. Capture negotiated 1280 × 720 at 30 fps. The ready sample had `sent` 14 and `outputFrames` 15. One live sample showed FPS 32.9, mask 25.9 ms, composite 3.2 ms, and a frame budget of 29.1 / 33.3 ms.
- Audio: DeepFilterNet3 ran `active dfn3-48k` at 48 kHz with a 10 ms hop, on the worker. Frame time was 1.14 / 2.70 / 2.70 ms. After Stop, audio and camera were idle.

### Safari

Safari 27.3 opened the playground. The tab title was `PulseFX — Playground`. The page showed Tract v0.23.12 and the `GPU WebGPU` badge.

- Video: `samples/playground/` autostarted the MacBook Air Camera. The page reached LIVE on RVM MobileNetV3 fp16. Capture negotiated 1280 × 720 at 30 fps. One live sample showed FPS 30.2, frame 4.0 ms, mask 23.5 ms, `sent` 223, `outputs` 224, and 208 tract-wgpu ops. `f16` was false.
- Face: the fast 192 landmarker reported `face tracked`. The party hat and the mood cloud both drew on the tracked head.
- Audio: Start audio ran the sample clip. DeepFilterNet3 became `active dfn3-48k`, the model line said Live, and execution was `requested worker · running in worker`. The model loaded in 135.7 ms. The header read `audio dfn3-48k` while video stayed LIVE.

After the walk, the page was reopened at `?autostart=0` so the camera stopped.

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

Manual checklist, on macOS or iOS Safari with WebGPU, over localhost or HTTPS, after the wasm is built or fetched. The converted NNEF archives are already in the tree:

1. Open `/samples/playground/`. Confirm the camera picture and the model is `rvm` when `shader-f16` is present, or `rvm-fp32` when it is not. Confirm a masked frame replaces the passthrough picture.
2. Turn on the party hat. Confirm the face line says tracked, not an HTTP or NNEF error.
3. Start audio. Confirm the active model is `dfn3-48k` and the execution line says the worker.
4. Switch the video model once and confirm the output track element does not change.
