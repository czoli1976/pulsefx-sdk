# Compatibility

PixelLab's browser workarounds live in pulsefx-core and are covered by the tests next to them. They are not implied by a user-agent check unless the workaround itself is Firefox's completion timer.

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
