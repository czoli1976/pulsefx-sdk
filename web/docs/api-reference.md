# PulseFX API reference

Draft for **1.0.0-rc.1**, read from `sdk/pulsefx/index.mjs`, `sdk/pulsefx/index.d.ts`, and the modules they call. This is a release candidate. Stable 1.0.0 is not tagged.

PulseFX is a bench for what [Sonos Tract](https://github.com/sonos/tract) can run in the browser: several noise-suppression models, and background blur and replacement, on one `MediaStream` in and one `MediaStream` out. Tract is the inference runtime. The wasm build is official Tract [v0.23.12](https://github.com/sonos/tract/releases/tag/v0.23.12), commit `0a2327ccc9747ff19729e57322647a4ad85d3044`. Device-loss rebind is in that release. `scripts/prepare-tract.sh` still applies the local symbolic Resize / pool-ceil patch. Nothing in this repository is pushed to `sonos/tract`. [Ckristian Zoli](https://www.linkedin.com/in/ckristianzoli) holds the copyright on this SDK (`NOTICE`) and is a contributor to Tract. These notes do not name particular Tract pull requests.

The audio, face, and video modules load Tract NNEF archives. `sdk/fx-inference/models.json` names a `.nnef.tgz` file for every video model, including MediaPipe, MODNet, Longpipe, and RVM. The ONNX or TFLite URL on each entry is provenance. The page loads the committed archive from `samples/playground/weights/`, served as `/pulsefx-video/models/`.

## Module

Served by `./run.sh` as `/pulsefx/index.mjs` (`sdk/pulsefx/index.mjs`).

```js
import {PulseFX, create, support, resolvePlan, defaultNsModel, PACK_SCHEMA} from '/pulsefx/index.mjs';
```

`PulseFX` is `{create, support, resolvePlan, defaultNsModel, PACK_SCHEMA}`. There is no `addModel`, `removeModel`, or `setVad`.

## `PulseFX.create(stream, options)`

```ts
function create(stream: MediaStream, options?: PulseFXOptions): Promise<PulseFXHandle>
```

`stream` must implement `getVideoTracks()` and `getAudioTracks()`. Anything else throws `TypeError: PulseFX.create needs a MediaStream`.

`create` resolves when the output stream exists and, if denoise was requested, when the audio graph has attached. Until the first composited frame, that video track carries the live camera unprocessed. The first composited video frame is `ready`, not the resolution of `create`.

Omitted fields: no background, no denoise, no prop, video model `'rvm'` (used once a video effect starts), cooperative matrices off, ingest left to the video session default `'auto'`.

| Field | Type | Default |
| --- | --- | --- |
| `background` | `'blur' \| 'none' \| object` | omitted, `null`, and `'none'` mean no video background |
| `audio` | `'denoise' \| false \| {model: string}` | omitted, `null`, and `false` leave audio untouched |
| `model` | `string` | `'rvm'` |
| `props` | `string \| object \| null` | `null` |
| `cooperative` | `boolean` | `false` |
| `subgroupMatrices` | `boolean` | same flag as `cooperative` |
| `ingest` | `'auto' \| 'videoframe' \| 'canvas'` | omitted becomes `'auto'` inside `createVideoEffects` |
| `tractKnobs` | object of `TRACT_*` names to `boolean \| number \| null` | declared defaults in `sdk/pulsefx-video/tract-knobs.mjs` |
| `logLevel` | `'debug' \| 'info' \| 'warn' \| 'error' \| 'silent'` | omitted leaves the SDK logger at `'warn'` |
| `audioWasmUrl` | `string` | resolved from the PulseFX module: `new URL('../pulsefx-audio/pulsefx_audio.wasm', import.meta.url)`. On the local server that is `/pulsefx-audio/pulsefx_audio.wasm`. |
| `weightsUrl` | `string` | resolved from the PulseFX module: `new URL('../../samples/playground/weights/audio/', import.meta.url)`. On the local server that is `/samples/playground/weights/audio/`. |
| `canvas` | `HTMLCanvasElement` | omitted. A canvas starts the video session. |
| `onEvent` | function | omitted |
| `face` | `{landmarker?: 'fast' \| 'accurate', urls?: object}` | omitted. A face option starts the video session. Omitted landmarker is `fast`. |
| `refine` | `boolean` | omitted. The video session then uses the model default. Refine starts off for RVM and on for every other model. |
| `hold` | `boolean` | omitted. The video session then uses the model default. Hold is unsupported for RVM. |
| `view` | `'final' \| 'composited' \| 'mask'` | omitted |
| `motion` | `boolean` | omitted, which leaves motion off. `true` starts the video session. |
| `harmonize` | `boolean` | omitted, which leaves colour correction off. `true` starts it. It applies to a colour or image background: the compositor shifts the person's chroma toward that background and keeps the original brightness. Live control is `fx.setHarmonize(enabled)`. |
| `f16` | `boolean` | omitted |
| `sharedDevice` | `boolean` | omitted |
| `stallTimeoutMs` | `number` | omitted |
| `switchable` | `boolean` | omitted |

`motion` is a `PulseFX.create` field. `create` copies it into the plan and passes it to `createVideoEffects`. `createVideoEffects` also takes `motion` (default `false`), and `fx.setOptions({motion})` changes it. `sdk/pulsefx/index.d.ts` and `sdk/pulsefx-video/index.d.ts` both list `motion`.

`vad` is not an option. Any value other than `null` or `false` throws `Error: The voice gate is not in this release.` The voice gate is deferred. See [Coming later](#coming-later).

### `background`

| Value | Stored plan |
| --- | --- |
| omitted, `null`, `'none'` | `null` |
| `'blur'` | `{mode: 'blur', blur: 'high'}` |
| `{blur: true}` or `{blur: {}}` | high blur |
| `{blur: {strength: number}}` | `{mode: 'blur', blur: 'custom', strength}` |
| `{colour}` or `{color}` | `{mode: 'colour', colour}` (`colour` wins when both are set) |
| `{image}` | image bitmap, applied after the session opens on high blur |
| `{video: HTMLVideoElement}` | the page plays the element |

`'blur'` is the high preset: an 8× shrink (radius 12, sigma 6). Low, which `PulseFX.create` does not send, is a 4× shrink (radius 10, sigma 5). A custom strength is clamped to 0..100 and scales the high preset's sample spacing by `strength / 50` (`setBlur` in `sdk/pulsefx-video/compositor.js`). `{blur: 'low'}` has no numeric strength, so it becomes high.

The blur downsample weights each source pixel by `1 - mask` (background coverage). The vertical pass divides colour by that weight, so the average is background pixels (`compositor.js`). A soft mask is nudged toward the person by `0.035` (`FOREGROUND_BIAS`). A hard 0 or 1 is left as it is. The 11×11 bilateral resample runs only when refine is on. `PulseFX.create` accepts `refine`. When it is omitted, RVM's manifest sets `maskRefinement` to `"off"`, so refine starts off. `refine: true` turns it on. The bilateral resample softens the jagged hair edge the raw matte leaves at the auto downsample.

`PulseFX.create` accepts `hold`. When it is omitted, models other than RVM start with hold on and shape a held mask with the smooth step in `sdk/pulsefx-compositor/mask-hold.mjs` (`BLEND_KEEP` 0.7, `CURVE_START` 0.26, `CURVE_END` 0.72, `CURVE_BIAS` 0.035). RVM sets `holdUncertain` to `"unsupported"`, and `holdsUncertainMask` is false for `kind === 'rvm'`, so hold is not applied to RVM.

Colour strings: `setColour` does `parseInt(hex.slice(1), 16)` and splits that integer into three 8-bit channels (`>> 16`, `>> 8`, and the low byte), each divided by 255. The playground's control is `<input type="color">`, which supplies a `#rrggbb` string. There is no second parser for a CSS colour name, `rgb()`, or a short `#rgb` form.

A background or a prop with no video track throws `Error: background and props need a video track`. `setBackground('none')` and `setBackground(null)` clear the background. If no prop is active, the original camera track returns to `fx.stream`.

### `audio`

`'denoise'` selects `defaultNsModel()`, which is `dfn3-48k` (DeepFilterNet3, 48 kHz) in `sdk/pulsefx-audio/models.json`. `audio: {model}` must be an enabled `"type": "ns"` id. Denoise with no audio track throws `Error: audio denoise needs an audio track`.

`create` builds an `AudioContext` at 48000 Hz. A context at another rate throws `RangeError`. The call passes `vad: {enabled: false}`.

### `model`

An id or a family from `sdk/fx-inference/models.json`. `'rvm'` is both, and `selectModel` treats that as the family. With `shader-f16` present or unreadable, the family resolves to the fp16 id `rvm`. When the adapter reports that `shader-f16` is absent, it resolves to `rvm-fp32`. An exact id such as `'rvm-fp32'` or `'selfie-multiclass'` is not remapped.

The segmenter is opened with `ratio: 'auto'`. For RVM, auto is `Math.min(512 / Math.max(width, height), 1)`. There is no `create` option for a fixed ratio.

`selfie-multiclass` is selectable. `anyShape: true` means `modelsFor` offers it at every camera shape. Its manifest name is "MediaPipe multiclass 256 × 256". The person mask is one minus the background class (`MODEL-LICENCES.md`). It is not the default.

Longpipe ids (`lp-xs`, `lp-small`, `lp-medium`, `lp-large`, `lp-xl`) are `precision: "f16-body"` and `features.fp16` is `"always"`. When the caller passes `model` as one of those ids or the `lp` family, `selectModel` throws `<id> needs shader-f16, and this adapter does not have it` if `shaderF16` is `false` (`rejectWithoutShaderF16` in `sdk/fx-inference/model-select.mjs`). `<id>` is the resolved variant. An unknown adapter (`shaderF16` omitted) still selects the id. Keeping a previous id (`previous`, with no `model`) does not run this check. The `rvm` family does not throw on that check: with `shaderF16` false it resolves to `rvm-fp32`.

`PulseFX.create` does not take `shaderF16`. `createVideoEffects` asks the adapter (`adapterHasF16` in `sdk/pulsefx-video/video-effects.mjs`) when the option is omitted. A present adapter without `shader-f16` is `false`, so a Longpipe request rejects `create`. No adapter, or a throw from `requestAdapter`, leaves `shaderF16` unset and the id is still selected.

### `ingest`

Passed to `createVideoEffects`, then `resolveIngest` (`sdk/pulsefx-video/ingest.mjs`).

| Request | Effective path |
| --- | --- |
| `'canvas'` | ImageBitmap. `reason` is `'forced'`. |
| `'auto'` or `'videoframe'` when both GPU devices can import a video frame and the segmenter exports `run_frame` | `VideoFrame`. `reason` is `'both devices import a video frame'` for auto, and `'forced'` for `'videoframe'`. |
| otherwise | ImageBitmap. `reason` is `'segmenter has no video-frame ingest'` when `run_frame` is missing, otherwise `'this browser cannot import a video frame on both devices'`. |

A value outside those three strings throws `RangeError` naming `auto, videoframe, canvas`. `'videoframe'` still falls back to a bitmap when import fails. `new VideoFrame(video)` is tried on the video-frame path; a throw uses the bitmap grab.

`getStats().video.ingest` is that frozen `{requested, effective, reason}` object once a video session exists. `PulseFX.getStats()` has no top-level `ingest` field. `sdk/pulsefx/index.d.ts` names `ingest` on the video stats object: `{requested: 'auto' | 'videoframe' | 'canvas'; effective: 'videoframe' | 'canvas'; reason: string}`. The comment there says `effective` is `videoframe` only when both devices can import one and the segmenter exports `run_frame`.

### `tractKnobs`

Names and defaults are `TRACT_KNOBS` in `sdk/pulsefx-video/tract-knobs.mjs`, taken from Tract v0.23.12 `0a2327ccc9747ff19729e57322647a4ad85d3044`. An unknown name throws `TypeError`. A non-object throws `TypeError: tractKnobs must be an object`.

`TRACT_DISABLE_WGPU_SUBGROUPS` (bool, default `false`) skips subgroup GEMV and subgroup-matrix GEMM when set true. Off means those paths run when the adapter supports them. The file says this knob replaces `TRACT_WGPU_SUBGROUPS`, which is no longer declared.

`TRACT_DISABLE_WGPU_PARALLEL_COMPILE` is `runtime: 'native'` and is omitted from the map sent to wasm.

The other wasm knobs, each defaulting so the optimised path stays on unless the description says otherwise:

| Name | Type | Default |
| --- | --- | --- |
| `TRACT_DISABLE_WGPU_GEMV_N_V4_K` | bool | `false` |
| `TRACT_DISABLE_WGPU_COPY_VEC4` | bool | `false` |
| `TRACT_DISABLE_WGPU_GLOBAL_MAX_POOL` | bool | `false` |
| `TRACT_DISABLE_WGPU_POOL_VEC4` | bool | `false` |
| `TRACT_DISABLE_WGPU_CONV_1X1_GEMM` | bool | `false` |
| `TRACT_DISABLE_WGPU_SOFTMAX_STRIDED` | bool | `false` |
| `TRACT_DISABLE_WGPU_CONV_VEC4` | bool | `false` |
| `TRACT_DISABLE_WGPU_MEAN_F32` | bool | `false` |
| `TRACT_DISABLE_WGPU_FLASH` | bool | `false` |
| `TRACT_DISABLE_WGPU_LN_FUSE` | bool | `false` |
| `TRACT_WGPU_ALLOW_F16_ACCUMULATION` | bool | `false` |
| `TRACT_DISABLE_WGPU_GUIDED_UPSAMPLE` | bool | `false` |
| `TRACT_WGPU_FRAME_BUDGET_MB` | usize | `256` |
| `TRACT_MAX_SEATS` | usize | `256` |
| `TRACT_TURN_LINGER_US` | usize | `0` |
| `TRACT_POOL_WORKERS` | option | `null` (omitted when unset) |
| `TRACT_POOL_QUEUE` | usize | `64` |
| `TRACT_EAGER_WEIGHT_MAX_BYTES` | usize | `65536` |

Bool knobs are rendered `'true'` or `'false'`. `set_tract_knob` runs before the segmenter device is created, when that export exists. The glue in `pulsefx_video.d.ts` does export `set_tract_knob`.

### `props` and `cooperative`

Built-in ids are the keys of `BUILTIN_PROPS` in `sdk/pulsefx-compositor/props.mjs`: `party-hat`, `star-glasses`, `moustache`, `crown`, `glasses`, `clown-face`, `clown-nose`, `clown-wig`, and the `angine-white-*` and `angine-black-*` ids. Any other string throws and names `fx-props/1`. Load a pack with `loadPropPack` from `/pulsefx-compositor/prop-pack.mjs`. `PACK_SCHEMA` is `'fx-props/1'`.

`cooperative: true` asks for WebGPU `subgroups` and `chromium-experimental-subgroup-matrix`. If the adapter cannot do it, the normal kernels run and `create` does not throw. `getStats().cooperative` is `{requested, supported, active}`.

### Errors thrown by `create`

| Condition | Error |
| --- | --- |
| stream lacks `getVideoTracks` or `getAudioTracks` | `TypeError: PulseFX.create needs a MediaStream` |
| `vad` set | `Error: The voice gate is not in this release.` |
| unknown video model | `Error` naming `sdk/fx-inference/models.json` |
| unknown ns model | `Error` naming `sdk/pulsefx-audio/models.json` |
| bad `audio`, `background`, or `props` | `TypeError` from the resolver |
| video effect, no video track | `Error: background and props need a video track` |
| denoise, no audio track | `Error: audio denoise needs an audio track` |
| video effect and `support()` is non-empty | `Error` with that string |
| bad `logLevel` | `RangeError` |
| unknown `backends.video` or `backends.audio` | `RangeError` naming the accepted ones |
| bad `ingest` | `RangeError` naming `auto, videoframe, canvas` |
| bad `tractKnobs` | `TypeError` |
| audio context not 48000 Hz, or the audio worker fails before ready | `create` rejects |
| `selectModel` cannot serve the model for this camera size | `create` rejects |
| Longpipe id or the `lp` family, and the adapter reports no `shader-f16` | `Error: <id> needs shader-f16, and this adapter does not have it` |
| segmenter fails after the session object exists | `create` has already resolved; `ready` rejects |

## Returned handle

`stream` is the `MediaStream` to preview or publish. `ready` resolves on the first masked composite, or rejects if the segmenter fails to start. The output track keeps the camera in that failure, and `status` becomes `'error'`.

`status` is `'passthrough'` from session start until that first composite, then `'ready'`. During `'passthrough'`, `stream` shows the live camera unprocessed. It is `null` when no video session exists. `addEventListener` and `removeEventListener` receive audio events after denoise has started.

The handle is the public control surface. Overlay, props, colour correction, face model, and audio controls are methods on that handle: `setOverlay`, `clearOverlay`, `setPassEnabled`, `setHarmonize`, `setHold`, `setOptions`, `setFaceModel`, `setFaceDebug`, `warmProps`, `followAudioLevel`, `setAudioExecution`, `setAudioModelParams`, `setAudioControl`, `setAudioAdaptiveBuffer`, `setAudioBypass`, `setAudioAttenuation`, `setAudioExtraDelayMs`, `setAudioModel`, and `replaceAudioInput`. `setHarmonize(true)` turns colour correction on for a colour or image background. `fx.video` and `fx.audio` remain the live session objects for callers that already hold them.

`setBackground`, `setAudio`, `setProp`, `setWeather`, `setModel`, `setEnabled`, and `destroy` behave as in `index.mjs`. `setAudio({model})` resolves when that noise-suppression model is active, and rejects if the model fails to load. A newer `setAudio` call rejects the previous one with `AbortError`. `destroy` rejects a model switch that is still loading. `setWeather({cloud, season, density, preview})` starts the video session when needed and draws a mood cloud and seasonal particles. It is not a prop. `season` is `off`, `snow`, `autumn-leaves`, `cherry-blossom`, `summer`, or `auto`. `preview` is `live`, `idle`, `rain`, or `rainbow`. `density` is a number from 0 to 1. `setEnabled(false)` puts the original camera and microphone tracks back on `fx.stream`. `destroy` stops the video session and disposes audio. It does not stop the caller's camera or microphone tracks.

`setModel` loads the next model beside the current one. The previous model's picture stays on the output until the new model has composited its first masked frame, then the picture switches. The latest call wins. An earlier call rejects with `AbortError`.

### `getStats()`

```ts
{
  enabled: boolean;
  model: string | null;
  audioModel: string | null;
  cooperative: {requested: boolean; supported: boolean; active: boolean};
  video: object | null;
  audio: unknown;
}
```

`video`, once a session exists, is the frozen object from `sdk/pulsefx-video/video-effects.mjs`. Fields include `sent`, `drops`, `mask` (last mask time in ms), `compositeMs`, `outputFrames`, `gpuFrames`, `liveSince`, `backgroundFrames`, `backgroundDrops`, `dbg` (initialised `null` and not assigned again in that file), `overlay`, `props`, `status`, `modelId`, `delay` (`{n, last, mean, min, max, basis}`), `fps`, `modelFps`, `modelMs`, `compositeMsMean`, `inputFps`, and `ingest` as above. `fps` and `modelFps` are counts still inside a 1000 ms window. `inputFps` uses camera `presentedFrames` over that window, or `track.getSettings().frameRate` when that delta is missing.

`audio` is `null` until denoise has started. The `.d.ts` types it as `unknown`. The value is `createAudioEffects(...).getStats().audio`.

Top-level keys from `pipeline.mjs` `stats()`, plus fields the worker adds (`memoryBytes`, `modelError`, `workerModel`) and fields the wrapper overwrites:

| Key | Contents |
| --- | --- |
| `sampleRate` | `48000` (`SR` in `pipeline.mjs`) |
| `samples` | samples processed |
| `latency` | wrapper overwrites this. `algorithmicMs`, `bufferMs`, `bufferTargetMs`, `extraMs`, and `totalMs` are sample counts at 48 kHz divided by 48. Also `buffer`, `underrunSamples`, `underrunQuanta`, and `note`. The pipeline's own `latency` before that overwrite has `samples`, `mode` (`'model'` or `'constant'`), `switching`, `switches`, `lastSwitch`. |
| `model` | `null` until a path exists, then `{id, rate, hopMs, running, framesRun, framesSkipped, skipReason, replays, replayFrames, frameMs, inferenceMs, replayMs, errors, lastError, report, nativeAttenLim}` |
| `model.frameMs`, `inferenceMs`, `replayMs` | `RollingStat.summary()`: `{last, median, p95, max, n}`, or `null` when empty |
| `levels` | `{input, output}` in dB from `levelDb` |
| `blockMs` | the same summary shape for the process block |
| `missingWet` | count from the pipeline |
| `settings` | pipeline settings, including a nested `vad` copy of the gate options |
| `execution` | worker execution summary with `inlineStats` removed, plus `worklet` |
| `worklet` | last worklet port message, or `{}` |

The pipeline also returns a `vad` object (`engine`, `detector`, `chunkMs`, `enabled`, `mode`, `gateMode`, `adaptive`, `state`, `probability`, `onsets`, `errors`, `speechRatio`, `suppressionDuty`, `shadow`, `msPerChunk`, `lastTransition`, `history`). `PulseFX.create` passes `vad: {enabled: false}`. That object is not a 1.0 control. See [Coming later](#coming-later).

## WASM

Sizes and sha256 are from `SHA256SUMS` and `sdk/pulsefx-video/pkg/BUILD.json` (version `1.0.0-rc.1`, Tract v0.23.12 `0a2327ccc9747ff19729e57322647a4ad85d3044`, rustc 1.100.1, wasm-opt 108, built `2026-12-19T21:44:20.372Z`). The bytes are not stored in git.

| File | Bytes | sha256 |
| --- | --- | --- |
| `sdk/pulsefx-audio/pulsefx_audio.wasm` | 12894118 | `9361f87b8a9b121056fce612a588ece9c273d350834a448a2d28acb443f0e068` |
| `sdk/pulsefx-video/pulsefx_video_face.wasm` | 12893242 | `4ba8a703dde3cd6c8e8fc5a9f39570a1f13d2eefcf96bd24d2e117632691f694` |
| `sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm` | 17080346 | `aaa351c3b6c00be0e1e356952c6cda265432c892c633bf1469b6d0e3f8c1d6d1` |
| `build/pulsefx-full/pulsefx_full.wasm` | 18715682 | `a90f6d4d0c1ef76591ff49521fef7530352dccb4907bc319c7a8440918ffe57f` |

The page loads the first three. `pulsefx_audio.wasm` loads for denoise, `pulsefx_video_bg.wasm` for every video session, `pulsefx_video_face.wasm` when a prop starts face tracking. `pulsefx_full.wasm` is a release asset (segmenter plus the audio ABI). The page still loads the three separate modules.

`BUILD.json` sets `"dirty": true`. Its note says the checkout matches the pin, then a build-tree patch edits the upstream segmenter example. That patch is not committed upstream. The compositor in this repository is the PulseFX compositor.

## Warm-up and device loss

After the segmenter is prepared, `worker.js` calls `segmenter.compile_pipelines(modelCanvas)` when that export exists, and otherwise `warm_up`. `compile_pipelines` records the model's shaders and resolves when the browser has compiled them concurrently. The same compile runs again after a device rebind and after a new RVM ratio. `PulseFX.create` has no `warmup` option. The face session's own `FACE_DEFAULTS.warmup` is a separate blank-input run and is not a `create` option.

Device loss on the background path is recovered, not fatal, when `segmenter.rebind` exists. In `sdk/pulsefx-video/worker.js`, `GPUDevice.lost` with reason `'destroyed'` returns without a message. Any other reason runs recovery.

`pulsefx_video_bg.wasm` and `pulsefx_full.wasm` export `segmenter_rebind`, `segmenter_on_device_lost`, and `segmenter_compile_pipelines`. `sdk/pulsefx-video/pkg/pulsefx_video.d.ts` exposes `Segmenter.rebind` and `Segmenter.compile_pipelines`. The worker watches `GPUDevice.lost` and `segmenter.on_device_lost`. It calls `segmenter.rebind()` when the lost device is the tract device. That replaces the tract device and the mask texture. The glue comment says pipelines, buffers, and the mask are rebuilt on a new device, and recurrent RVM state is cleared. After rebind the worker compiles pipelines again.

The worker then rebuilds the mask path. When the lost device is the one the PulseFX compositor uses (a shared device, or the compositor's own device), it creates the compositor again on the new device and applies the background already in use (blur, colour, or image). It posts `{device: 'rebound', message}`. If only the tract device was lost and the compositor has a separate device, the mask relay is pointed at the new mask texture and that compositor stays. A throw during recovery, or a missing `rebind`, posts `{fatal: 'WebGPU device lost: ' + message}`.

`sharesDeviceByDefault` is true for `mediapipe` and `mediapipe-landscape` only (`sdk/fx-inference/models.test.mjs`). RVM and the other models keep a second device.

The face worker (`sdk/pulsefx-video/face-worker.js`) runs Tract on CPU wasm. It has no `device.lost` listener and does not call `rebind`. The audio worker (`sdk/pulsefx-audio/pulsefx-audio-worker.mjs`) is also Tract on CPU wasm and has no WebGPU device-loss path.

If the WebGPU device is lost, the worker rebuilds the segmenter and the compositor on a new device and keeps the current background.

## Models

Video ids in `sdk/fx-inference/models.json`: `mediapipe`, `mediapipe-landscape`, `selfie-multiclass`, `pp-humanseg-v2`, `modnet`, `lp-xs`, `lp-small`, `lp-medium`, `lp-large`, `lp-xl`, `rvm` (`"default": true`), `rvm-fp32`. `performance.msPerFrame` is `null` on every entry. No frame time is stated here.

Those ids, and the noise-suppression ids in `sdk/pulsefx-audio/models.json`, are the full set this release ships. The set is a showcase of the SDK and of Tract inference on WebGPU and wasm. An application can edit either catalogue and keep only the models it uses. Video validation requires exactly one `"default": true`. `PulseFX.create` asks for `rvm` when `model` is omitted. `audio: 'denoise'` uses the audio entry marked default. Keep the wasm hash fields. There is no `addModel`.

### Face models

Head-locked props use BlazeFace short-range plus a face landmarker, both float32, on `pulsefx_video_face.wasm` (tract wasm CPU). `FACE_LANDMARKERS` in `sdk/pulsefx-video/video-effects.mjs`:

| Kind | Role | Input | Points | File the session loads |
| --- | --- | --- | --- | --- |
| `fast` | default | 192 | 468 | `face_landmark_192.nnef.tgz` |
| `accurate` | optional | 256 | 478 | `face_landmarks.nnef.tgz` |

The detector file is `blaze_face_short_range.nnef.tgz` (128×128, `DETECTOR_SIZE` in `sdk/fx-inference/face-track.mjs`).

`PulseFX.create` accepts `face`. `face: {landmarker: 'accurate'}` selects the 256 landmarker. When `face` is omitted, a prop uses `fast` (192). `createVideoEffects({face: {landmarker}})` and `fx.setFaceModel` accept `'fast'` or `'accurate'`. Anything else throws. `setFaceModel` replaces the face worker and keeps the last head until the new tracker reports. `sdk/pulsefx/index.d.ts` declares `setFaceModel` on the PulseFX handle.

Caveats:

- The 256 model adds 10 iris points (indices 468 through 477). Pose and face paint use the 468-point mesh. `PAINT_VERTICES` is 468 in `sdk/pulsefx-compositor/props.mjs`, so those iris points are not painted. `samples/playground/weights/face/PROVENANCE.md` says nothing in this tree reads them.
- The 256 landmarker, the 192 landmarker, and the BlazeFace short-range detector are NNEF archives.
- `createFaceSession` defaults `landmarkerSize` to 256 (`LANDMARKER_SIZE` in `sdk/fx-inference/face-track.mjs`). The video session overrides that with the chosen variant, and the default variant is `fast` (192).
- `sdk/fx-inference/face-session.mjs` marks its camera assumptions as not tuned on a real camera: focal length equals the image width, and the detector is refreshed every 90 landmark runs while tracking.

Audio ns ids: `fastenhancer-t-48k`, `fastenhancer-b-48k`, `gtcrn-16k`, `dtln-16k`, `dpdfnet-baseline-16k`, `dpdfnet2-16k`, `dpdfnet4-16k`, `dpdfnet8-16k`, `dpdfnet2-48k-hr`, `dpdfnet8-48k-hr`, `dpdfnet2-8k`, `dpdfnet8-8k`, `ulunas-16k`, `dfn3-48k` (default, `execution: "worker"`, `heavy: true`). Light entries use `"auto"`. There is no `"type": "vad"` entry. Licences: `MODEL-LICENCES.md`. RVM weights are GPL-3.0 and are disclosed. The SDK code is Apache-2.0.

## Browser

`support()` returns `''` or one of:

- `'This browser has no WebGPU, which the compositor and tract-wgpu need.'`
- `'This browser lacks OffscreenCanvas in workers.'`
- `'This browser lacks requestVideoFrameCallback.'`

A video effect throws that string. Audio-only and passthrough calls do not. WebGL 2 is not a video path for `PulseFX.create`.

Video needs WebGPU in workers, `requestVideoFrameCallback`, and OffscreenCanvas. On this Mac, Chrome, Firefox, and Safari ran the playground. The records are in [`sdk/COMPATIBILITY.md`](../sdk/COMPATIBILITY.md).

## Coming later

- The voice gate. `PulseFX.create` rejects `vad`. It is not part of 1.0.0-rc.1.
- WebGL 2 for the video path. `ROADMAP.md` lists it as future work.
