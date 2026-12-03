# PulseFX API reference

Draft for 1.0.0, written from `sdk/pulsefx/index.mjs`, `sdk/pulsefx/index.d.ts`, and the modules those files call. PulseFX is a bench for what an engine like [Sonos Tract](https://github.com/sonos/tract) can run in the browser today: several noise-suppression models, and background blur and replacement, on one `MediaStream` in and one `MediaStream` out. Tract is the inference runtime. ONNX and NNEF files are model formats Tract loads.

This page is the public surface of `PulseFX.create`. It does not add options that the function does not read.

## Module

Served by `./run.sh` as `/pulsefx/index.mjs` (that URL is `sdk/pulsefx/index.mjs`).

```js
import {PulseFX, create, support, resolvePlan, defaultNsModel, PACK_SCHEMA} from '/pulsefx/index.mjs';
```

`PulseFX` is `{create, support, resolvePlan, defaultNsModel, PACK_SCHEMA}`. `PulseFX.create` and `create` are the same function. There is no `addModel`, `removeModel`, or `setVad` (`sdk/pulsefx/pulsefx.test.mjs`).

Models are the entries in `sdk/fx-inference/models.json` (video) and the `"type": "ns"` entries in `sdk/pulsefx-audio/models.json` (audio). Editing those files is how a model is added or removed. `create` does not register models at runtime.

## `PulseFX.create(stream, options)`

```ts
function create(stream: MediaStream, options?: PulseFXOptions): Promise<PulseFXHandle>
```

`stream` must implement `getVideoTracks()` and `getAudioTracks()`. Anything else throws `TypeError: PulseFX.create needs a MediaStream`.

`create` resolves when the output `MediaStream` exists and, if audio denoise was requested, when the audio graph has attached. It does not wait for the first composited video frame. That wait is `ready`.

The input stream is left as the caller passed it. The returned `stream` starts with those same tracks and replaces a track when an effect starts.

### Options

Omitted fields: no background change, no denoise, no prop, video model id `'rvm'` (used only once a video effect starts), cooperative matrices off. `resolvePlan({})` in `sdk/pulsefx/pulsefx.test.mjs` checks the off state.

| Field | Type | Default |
| --- | --- | --- |
| `background` | `'blur' \| 'none' \| object` | omitted, `null`, and `'none'` all mean no video background |
| `audio` | `'denoise' \| false \| {model: string}` | omitted, `null`, and `false` leave audio untouched and do not load `pulsefx_audio.wasm` |
| `model` | `string` | `'rvm'` |
| `props` | `string \| object \| null` | `null` |
| `cooperative` | `boolean` | `false` |
| `subgroupMatrices` | `boolean` | same flag as `cooperative` |
| `logLevel` | `'debug' \| 'info' \| 'warn' \| 'error' \| 'silent'` | omitted leaves the SDK logger at its module default `'warn'` (`sdk/pulsefx-core/logger.mjs`) |
| `audioWasmUrl` | `string` | `'/pulsefx-audio/pulsefx_audio.wasm'` |
| `weightsUrl` | `string` | `'/samples/playground/weights/audio/'` |

`vad` is not an option. `resolvePlan` throws `Error: The voice gate is not in this release.` when `vad` is anything other than `null` or `false`, including `vad: 'earshot-v2'`.

#### `background`

| Value | What `resolvePlan` stores |
| --- | --- |
| omitted, `null`, `'none'` | `null`. `create` does not start the segmenter for background. |
| `'blur'` | `{mode: 'blur', blur: 'high'}` |
| `{blur: true}` or `{blur: {}}` | `{mode: 'blur', blur: 'high'}` |
| `{blur: {strength: number}}` | `{mode: 'blur', blur: 'custom', strength}` |
| `{colour: string}` or `{color: string}` | `{mode: 'colour', colour}` (`colour` wins when both are set) |
| `{image: ImageBitmap}` or `{image: {bitmap}}` | `{mode: 'image', image}` |
| `{video: HTMLVideoElement}` | `{mode: 'video', video}` |

Any other value throws `TypeError` (`background must be "blur", "none", or an object`, or `background object needs blur, colour, image, or video`).

`'blur'` is the high preset. The video compositor (`sdk/pulsefx-video/compositor.js`, `setBlur`) uses an 8× shrink for high and a 4× shrink for low. A custom strength is clamped to 0..100 and scales the high preset's sample spacing by `strength / 50` (50 matches high, 0 is the shrink with no extra spacing, 100 is twice high's spacing). `PulseFX.create` never sends `blur: 'low'`. A string such as `{blur: 'low'}` is read as "blur is set" with no numeric strength, so it becomes the high preset.

A colour string is parsed by `parseInt(hex.slice(1), 16)` in that same compositor, so the value that reaches the GPU is a `#RRGGBB` string. **TODO:** this draft does not record what `setColour` does with any other spelling (no `#`, short hex, or a CSS colour name).

`{image}` is applied after the video session starts. The session is opened on `{mode: 'blur', blur: 'high'}` and then switched to `{mode: 'image', bitmap}` (`index.mjs`).

`{video}` must be an `HTMLVideoElement` (`instanceof` check in `sdk/pulsefx-video/video-effects.mjs`). The page plays it. The session waits until `readyState >= 2` (`HAVE_CURRENT_DATA`), or 15000 ms, then copies frames with `requestVideoFrameCallback`. A frame that is still in flight is dropped. The element is not looped or muted by `PulseFX.create`; the video-effects comment says the page does that.

A background or a prop with no video track throws `Error: background and props need a video track`.

#### `audio`

| Value | Result |
| --- | --- |
| omitted, `null`, `false` | `{enabled: false, model: null}` |
| `'denoise'` | `{enabled: true, model: defaultNsModel()}` |
| `{model: '<id>'}` | `{enabled: true, model: '<id>'}` when `<id>` is an enabled `"type": "ns"` entry |

`defaultNsModel()` is the ns entry with `"default": true`, else the first enabled ns entry. In this tree that id is `dfn3-48k` (DeepFilterNet3). `sdk/pulsefx/pulsefx.test.mjs` asserts both.

An unknown id throws `Error` and names `sdk/pulsefx-audio/models.json`. Any other shape throws `TypeError: audio must be "denoise", false, or { model } using an id from pulsefx-audio/models.json`.

Denoise with no audio track throws `Error: audio denoise needs an audio track`.

`create` then calls `createAudioEffects` with `vad: {enabled: false}`, the wasm URL, the weights URL, and the model id. That call constructs an `AudioContext({sampleRate: 48000, latencyHint: 'interactive'})` when the caller did not pass one. `PulseFX.create` has no `audioContext` option, so this is the context it uses. A context whose `sampleRate` is not 48000 throws `RangeError`. The mic is the input track; the comment in `sdk/pulsefx-audio/index.mjs` says Chrome resamples the mic into that context.

`audio: false` after denoise is `setAudio`, below. It does not apply at `create` time beyond leaving audio off.

#### `model`

A video model id or a family name from `sdk/fx-inference/models.json`. The default argument is `'rvm'`. Unknown names throw `Error` and name that file.

`'rvm'` is both an id and a family. `selectModel` (`sdk/fx-inference/model-select.mjs`) treats a name that is both as the family. Family resolution, in order:

1. Keep variants whose frame shape matches the camera. Square is width/height in `(0.9, 1.1)`; otherwise landscape or portrait. RVM matches every shape. A fixed-input model matches only its own shape.
2. When variants differ by an `fp16` substring in the file or URL, prefer fp16 if `shader-f16` is present or if the adapter could not be asked, and the other variant when `shader-f16` is absent. If that filter would drop every variant, it is skipped.
3. Prefer the input size closest to the camera. RVM counts as an exact fit.
4. A remaining tie keeps the earlier manifest entry.

So `model: 'rvm'` is the fp16 graph `rvm` when the adapter has `shader-f16` (or the feature cannot be read), and `rvm-fp32` when the adapter reports that it does not. An exact id such as `'rvm-fp32'` or `'lp-large'` is not remapped. An exact id that does not fit the camera size throws from `selectModel` while `create` is still starting the video session.

Longpipe entries are `precision: "f16-body"` in the manifest. The README says `shader-f16` is required for those models. Their file names do not contain `fp16`, so step 2 above does not drop them. **TODO:** the exact error string when a Longpipe model is started without `shader-f16` is not copied here.

The segmenter is opened with `ratio: 'auto'` (`sdk/pulsefx-video/video-effects.mjs`). For RVM, auto is `Math.min(512 / Math.max(width, height), 1)` (`rvmRatio` in `sdk/fx-inference/models.mjs`): the downsampled long side stays at 512, and a smaller frame is used as it is. There is no `create` option for a fixed ratio.

Refine (smooth mask edges) is not a `create` option. The session uses the manifest `features.maskRefinement`. Both RVM entries set that to `"off"`, so refine starts off. `features.holdUncertain` is `"unsupported"` for both RVM entries, so hold is not applied to RVM. Other models set those features to `"on"` and follow that.

#### `props`

| Value | Result |
| --- | --- |
| `null` or omitted | no prop |
| a built-in id string | `{id}` |
| an object with a string `id` | that object, passed through to `setProp` |

Built-in ids (`sdk/pulsefx-compositor/props.mjs`): `party-hat`, `star-glasses`, `moustache`, `crown`, `glasses`, `clown-face`, `clown-nose`, `clown-wig`, `angine-white-face`, `angine-white-hat`, `angine-white-nose`, `angine-white-braids`, `angine-white-braids-back`, `angine-black-hood`, `angine-black-nose`.

Any other string throws `Error` listing those ids and telling the caller to load a `fx-props/1` pack. A pack is not registered on `PulseFX`. Load it with `loadPropPack` from `/pulsefx-compositor/prop-pack.mjs` and pass `pack.spec(id)` (see `sdk/pulsefx/LLM.md`). `PACK_SCHEMA` is `'fx-props/1'`.

A prop starts the same video session as a background. With neither a background nor a prop, `create` does not load the video wasm, even if `model` is set.

#### `cooperative`

`true` asks for workgroup cooperative matrices: WebGPU `subgroups` and `chromium-experimental-subgroup-matrix`, 32-lane subgroups, and an 8×8 matrix whose component type matches its result type (`f32` or `f16`). `subgroupMatrices: true` is the same switch. The default is off.

`create` asks the adapter only when the flag is true. If the adapter cannot do it, or `requestAdapter` throws, the normal kernels run and `create` does not throw. `getStats().cooperative` is `{requested, supported, active}`.

#### `logLevel`

When set, `create` calls `setLogLevel` before starting effects. An unknown string throws `RangeError` and names the five levels. The level is process-wide for SDK loggers. The audio worklet does not log on the per-quantum path (README).

### Errors thrown by `create` (before the promise resolves)

| Condition | Error |
| --- | --- |
| `stream` is missing `getVideoTracks` or `getAudioTracks` | `TypeError: PulseFX.create needs a MediaStream` |
| `vad` set to anything other than `null` or `false` | `Error: The voice gate is not in this release.` |
| `model` is not an id or family in `sdk/fx-inference/models.json` | `Error` naming that file |
| `audio.model` is not an enabled ns id | `Error` naming `sdk/pulsefx-audio/models.json` |
| `audio` shape is wrong | `TypeError` as quoted above |
| `background` shape is wrong | `TypeError` as quoted above |
| `props` shape is wrong, or the string is not a built-in | `TypeError` or `Error` naming `fx-props/1` |
| background or props, and no video track | `Error: background and props need a video track` |
| denoise, and no audio track | `Error: audio denoise needs an audio track` |
| a video effect, and `support()` is non-empty | `Error` whose message is that string |
| `logLevel` is not one of the five levels | `RangeError` |
| audio denoise, and the `AudioContext` sample rate is not 48000 | `RangeError` from `createAudioEffects` |
| the audio worker fails before it reports ready | the worker's `Error`, and `create` rejects |
| `selectModel` cannot serve the requested video model for this camera size | `Error` from `model-select.mjs`, and `create` rejects |

A segmenter that fails after the video session object exists does **not** reject `create`. It rejects `ready` (next section).

## The object `create` returns

```ts
interface PulseFXHandle {
  stream: MediaStream;
  readonly ready: Promise<void>;
  readonly status: 'passthrough' | 'ready' | 'error' | null;
  setBackground(next: PulseFXOptions['background']): Promise<void>;
  setAudio(next: PulseFXOptions['audio']): Promise<void>;
  setProp(next: PulseFXOptions['props']): Promise<void>;
  setModel(model: string): Promise<void>;
  setEnabled(on: boolean): void;
  getStats(): { /* below */ };
  destroy(): Promise<void>;
}
```

### `stream`

The `MediaStream` to assign to a `<video>` element or to pass to a call SDK. `getUserMedia`, `RTCPeerConnection`, and the call SDK stay in the page.

### `ready`

A promise.

- No video effect was started: already resolved.
- Video effect started: resolves when the first masked composite is showing (`status` becomes `'ready'`).
- The segmenter fails to start: rejects with that error. The output video track keeps showing the camera, and `status` becomes `'error'`. The video session attaches an empty `catch` on this promise so a caller that never awaits it does not get an unhandled rejection; a caller that does await it still sees the rejection.

### `status`

Reads the video session's status.

| Value | Meaning |
| --- | --- |
| `null` | This handle has no video session (no background and no prop yet). |
| `'passthrough'` | The video session exists and the output track is still the camera. This is the value from the moment the session is created until the first masked composite. |
| `'ready'` | The first masked composite has been drawn. |
| `'error'` | The segmenter failed to start. The camera stays on the output track. |

`status` is a getter. The handle does not emit an event when it changes.

### Events

`PulseFX.create` does not return an event target. There is no `addEventListener` on the handle. The audio engine keeps an internal `EventTarget`, and the video session calls an internal `onEvent`, and neither is forwarded.

Watch `status`, await `ready`, and poll `getStats()`.

### `setBackground(next)`

Same values as the `background` option, including the same `TypeError`s.

`null`, omitted, and `'none'` return immediately and leave the current background in place. They do not restore the camera. To show the camera again, call `setEnabled(false)` or `destroy()`.

A new background starts the video session if it was not started. An image uses the same two-step path as `create` (open on high blur, then set the bitmap).

### `setAudio(next)`

Same values as the `audio` option.

`false` (and the other disabled spellings) calls `setEnabled(false)` on the audio engine if it exists, and records audio as off. It does not unload `pulsefx_audio.wasm`.

`'denoise'` or `{model}` starts the audio engine on the first call, or re-enables it and calls `setModel(id)` if it is already running. `setModel` on the audio engine is a worker message; this method does not wait for the new model to finish loading.

`create` throws when denoise is requested and the input had no audio track. `setAudio('denoise')` later does not repeat that check: with no audio track, the start function returns and the method resolves without a processor.

### `setProp(next)`

Same values as `props`. `null` clears the current prop (`clearProp`) when a video session exists, and does not start one. A built-in id or a pack spec starts the video session if needed and then sets the prop. The face wasm loads when a prop is set (`MODEL-LICENCES.md`: face weights are loaded only when props are on).

### `setModel(model)`

`model` is an id or family, checked with the same rule as `create`. The method starts the video session if needed. With no background stored, that first start uses `{mode: 'blur', blur: 'high'}`.

On an existing session it calls the video session's `setModel`, which loads the new model beside the current one and swaps after the new model's first composited frame. The latest call wins; an earlier call rejects with `AbortError` (`superseded by a newer setModel`). A failure leaves the previous model running and rejects. The timeout string is ``Timed out waiting for the first frame from ${name}`` (15000 ms). `setModel` after `destroy` throws `Error: setModel: effects are stopped`. `setModel` after a failed first start throws `Error: setModel: the first model failed to start`.

### `setEnabled(on)`

`on` is coerced with `Boolean`.

`false` puts the original camera video track back on `stream` and disables the audio engine. The segmenter is not stopped. `true` puts the processed video track back and enables the audio engine. With no video session, only the audio flag changes.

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

`enabled` is the flag from `setEnabled` (it starts `true`). `model` is the running video model id once a video session exists, otherwise the planned model if a video effect was requested, otherwise `null`. `audioModel` is the ns id when audio is enabled, otherwise `null`. `cooperative.active` is the video session's `info.cooperative` flag.

`video` is `null` until a video session exists. Then it is the object from the video session's `getStats()` (`sdk/pulsefx-video/video-effects.mjs`). The public `.d.ts` names a subset. The object returned today is frozen and contains:

| Field | Meaning in that file |
| --- | --- |
| `sent` | frames handed to the segmenter |
| `drops` | segmenter replies marked dropped |
| `mask` | last mask time in milliseconds reported by the worker, or `null` |
| `compositeMs` | last composite time in milliseconds, or `null` |
| `outputFrames` | composited frames since the last stats reset |
| `gpuFrames` | `gpuFrames` from the last segmenter reply |
| `liveSince` | `performance.now()` when the counters were reset |
| `backgroundFrames` | background-video frames sent |
| `backgroundDrops` | background-video frames skipped because one was in flight |
| `dbg` | present, initialised to `null`; this file does not assign it again |
| `overlay` | `{enabled, blend, width, height, encodeMs, gpuMs}` |
| `props` | prop counters, including `enabled`, `count`, `faceModel`, `faceLandmarker`, `face`, and `audio` level fields. The face landmarker `PulseFX.create` starts is `'fast'` (192 px). |
| `delay` | `{n, last, mean, min, max, basis}` from `DelayStat`. `basis` is `'captureTime'` when the browser provided it, otherwise `'frame-callback'`. Milliseconds from the camera timestamp to the composite landing on the output canvas. Excludes `captureStream`-to-consumer delay, and excludes camera delay when the basis is `'frame-callback'`. |
| `status` | `'passthrough' \| 'ready' \| 'error'` |
| `modelId` | active model id, or the id selected at start |
| `fps` | output samples still inside a 1000 ms window (`WINDOW_MS`) |
| `modelFps` | mask samples still inside that window |
| `modelMs` | mean of those mask times, or `null` when the window is empty |
| `compositeMsMean` | mean of composite times still in the window, or `null` |
| `inputFps` | camera `presentedFrames` delta over the samples in the window, divided by elapsed seconds. When that cannot be computed, `track.getSettings().frameRate` if it is a number greater than 0, otherwise `null` |

Nothing in `getStats()` switches a model.

`audio` is `null` until the audio engine exists. The public `.d.ts` types it as `unknown`. The value today is `createAudioEffects(...).getStats().audio` (`sdk/pulsefx-audio/index.mjs`), which spreads the worker stats and then sets:

| Field | Set by the wrapper |
| --- | --- |
| `execution` | `{requested, effective, phase, reason, fallbacks, ...}` with `inlineStats` removed, plus `worklet` |
| `worklet` | last worklet port message, or `{}` |
| `latency.algorithmicMs` | model samples at 48 kHz, divided by 48 |
| `latency.bufferMs` | jitter-buffer samples in force, divided by 48 (0 while the model runs in the worklet) |
| `latency.bufferTargetMs` | target buffer samples, divided by 48 |
| `latency.extraMs` | extra A/V delay samples, divided by 48. `PulseFX.create` does not set an extra delay, so this starts at 0 |
| `latency.totalMs` | `(algorithmic + buffer + extra)` samples, divided by 48 |
| `latency.buffer` | worklet buffer object, or `null` |
| `latency.underrunSamples` | number, 0 until the worklet reports one |
| `latency.underrunQuanta` | number, 0 until the worklet reports one |
| `latency.note` | `'algorithmic = this model\'s own frame + resampler; buffer = adaptive worklet jitter buffer (0 while the model runs in the worklet); extra = A/V match delay; excludes the browser/device I/O latency'` |

The worker object underneath (`sdk/pulsefx-audio/pipeline.mjs` `stats()`, plus `memoryBytes`, `modelError`, and `workerModel` added in the worker) also has `sampleRate`, `samples`, `model`, `vad`, `levels`, `blockMs`, `missingWet`, and `settings`. `PulseFX.create` always passes `vad: {enabled: false}`. The `vad` object is still present because the pipeline always returns one. It is not a control on this handle.

`latency` from the pipeline is overwritten by the wrapper fields above. **TODO:** this draft does not list every nested key inside `audio.model` or `audio.vad`. Read `pipeline.mjs` `stats()` before treating a nested field as stable.

### `destroy()`

Stops the video session (`stop`), disposes the audio engine (`dispose`), and calls `stop()` on output tracks that are not the original input tracks. It does not stop the camera or microphone tracks on the input stream. The caller still owns those.

After `destroy`, `setModel` throws, as above. The other methods are not given a second life cycle in `index.mjs`.

## WASM modules

Three modules. They are not one binary. The README records why: the segmenter is wasm-bindgen and links Tract with wgpu; the face and audio builds are a C ABI, and the audio build also links tract-pulse.

| File | Path in the tree | When `create` loads it |
| --- | --- | --- |
| `pulsefx_audio.wasm` | `sdk/pulsefx-audio/pulsefx_audio.wasm` | Audio denoise. Default URL `/pulsefx-audio/pulsefx_audio.wasm`. Tract CPU runtime, including pulsed DeepFilterNet3. |
| `pulsefx_video_bg.wasm` | `sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm` | Every video session (background or prop). Loaded by `sdk/pulsefx-video/worker.js` through `pulsefx_video.js`. Tract wgpu person segmenter. The mask stays on the GPU. |
| `pulsefx_video_face.wasm` | `sdk/pulsefx-video/pulsefx_video_face.wasm` | A prop is set. Tract CPU runtime for BlazeFace and the face landmarker. URL resolved next to `video-effects.mjs`. |

**TODO:** byte sizes and sha256 of the final NNEF-only wasm build are not filled in here. The README table is a measurement of the current tree, and that segmenter build still keeps ONNX for RVM. Do not copy those figures forward as the 1.0.0 NNEF-only sizes.

`load-wasm.mjs` keys a Cache Storage entry by the sha256 stored on the manifest and refuses a mismatch. A rebuilt wasm needs its hash updated in `sdk/fx-inference/models.json` (`wasm`) and `sdk/pulsefx-audio/models.json` (`wasmSha256`).

## Models

### Video (`sdk/fx-inference/models.json`)

`performance.msPerFrame` is `null` on every entry. No frame time is stated here.

| id | name in the manifest | precision | `features.maskRefinement` | `features.holdUncertain` | `features.scale` |
| --- | --- | --- | --- | --- | --- |
| `mediapipe` | MediaPipe 256 × 256 | fp32+f16-option | on | on | unsupported |
| `mediapipe-landscape` | MediaPipe 256 × 144 | fp32+f16-option | on | on | unsupported |
| `pp-humanseg-v2` | PP-HumanSegV2 256 × 144 | fp32 | on | on | unsupported |
| `modnet` | MODNet 512 × 288 | fp32+f16-option | on | on | unsupported |
| `lp-xs` | Longpipe xs 384 × 240 | f16-body | on | on | unsupported |
| `lp-small` | Longpipe small 384 × 224 | f16-body | on | on | unsupported |
| `lp-medium` | Longpipe medium 512 × 320 | f16-body | on | on | unsupported |
| `lp-large` | Longpipe large 640 × 400 | f16-body | on | on | unsupported |
| `lp-xl` | Longpipe xl 1280 × 768 | f16-body | on | on | unsupported |
| `rvm` | RVM MobileNetV3 fp16 | fp16 | off | unsupported | auto |
| `rvm-fp32` | RVM MobileNetV3 fp32 | fp32 | off | unsupported | auto |

`"default": true` is `rvm`. Family names a caller can pass: `rvm`, `mediapipe`, `lp`, `modnet`, and `pp` (the first dash-separated piece of `pp-humanseg-v2`). Licences: `MODEL-LICENCES.md`.

**TODO:** exact-match status of an RVM NNEF export against the ONNX graph is pending the overnight check. In this tree the `rvm` and `rvm-fp32` entries still name `.onnx` files.

### Face (props only)

Loaded with `pulsefx_video_face.wasm` when a prop is set. Files and licences: `MODEL-LICENCES.md` and `samples/playground/weights/face/PROVENANCE.md`. The default landmarker for a `PulseFX.create` session is the fast 192 px graph (`face_landmark_192`, 468 points). `PulseFX.create` has no option to switch it to the 256 px graph.

### Audio ns (`sdk/pulsefx-audio/models.json`)

`execution` is the manifest default. Light models are `"auto"`. Heavy models are `"worker"`. `PulseFX.create` does not take an execution option; the audio engine's `setExecution` is not on the handle.

| id | label | rate | execution | heavy |
| --- | --- | --- | --- | --- |
| `fastenhancer-t-48k` | FastEnhancer Tiny 48 kHz | 48000 | auto | |
| `fastenhancer-b-48k` | FastEnhancer Base 48 kHz | 48000 | auto | |
| `gtcrn-16k` | GTCRN 16 kHz | 16000 | worker | yes |
| `dtln-16k` | DTLN 16 kHz | 16000 | auto | |
| `dpdfnet-baseline-16k` | DPDFNet baseline 16 kHz (no DPRNN) | 16000 | auto | |
| `dpdfnet2-16k` | DPDFNet-2 16 kHz | 16000 | auto | |
| `dpdfnet4-16k` | DPDFNet-4 16 kHz | 16000 | auto | |
| `dpdfnet8-16k` | DPDFNet-8 16 kHz | 16000 | worker | yes |
| `dpdfnet2-48k-hr` | DPDFNet-2 48 kHz HR | 48000 | worker | yes |
| `dpdfnet8-48k-hr` | DPDFNet-8 48 kHz HR | 48000 | worker | yes |
| `dpdfnet2-8k` | DPDFNet-2 8 kHz | 8000 | auto | |
| `dpdfnet8-8k` | DPDFNet-8 8 kHz | 8000 | worker | yes |
| `ulunas-16k` | UL-UNAS 16 kHz | 16000 | auto | |
| `dfn3-48k` | DeepFilterNet3 48 kHz | 48000 | worker | yes |

`"default": true` is `dfn3-48k`. It runs on `pulsefx_audio.wasm` (`runtime: "tract-pulse"`). There is no `"type": "vad"` entry. Licences, including the FastEnhancer weights note and the DPDFNet training-data note: `MODEL-LICENCES.md`.

Per-model hop, lag, and the manifest's own parity notes stay in that JSON. They are not restated here.

## Browser requirements

Video in 1.0.0 requires WebGPU. WebGL 2 is not a video path for `PulseFX.create`. `support()` returns one of:

| Return value | Check that failed |
| --- | --- |
| `''` | video can start |
| `'This browser has no WebGPU, which the compositor and tract-wgpu need.'` | no `navigator.gpu` |
| `'This browser lacks OffscreenCanvas in workers.'` | no `Worker`, or no `HTMLCanvasElement.prototype.transferControlToOffscreen` |
| `'This browser lacks requestVideoFrameCallback.'` | no `HTMLVideoElement.prototype.requestVideoFrameCallback` |

`support()` does not start a model. A video effect (`background` or `props`) throws that string from `create`. An audio-only call, or a call with no effect, does not call `support()` and does not need WebGPU (`sdk/pulsefx/pulsefx.test.mjs`).

Audio denoise needs an `AudioContext` at 48000 Hz and `AudioWorklet` (`sdk/pulsefx-audio/index.mjs` loads `pulsefx-audio-worklet.js`).

Camera and microphone capture need localhost or HTTPS (README). The bundled server sends COOP, COEP, and CORP on every response.

The README names Chrome or Edge with WebGPU, including in workers, for video, and says Firefox and Safari are described in `sdk/COMPATIBILITY.md` and have not been walked end to end for this release. This draft does not add a support matrix beyond that.

`sdk/pulsefx-core/backend-picker.mjs` can probe WebGL 2 for a different compositor. `PulseFX.create` does not call it. `ROADMAP.md` lists WebGL 2 as future work. The video path in this release is the Tract wgpu segmenter.

## Other exports

### `support(win?)`

The check above. `win` defaults to `globalThis`.

### `defaultNsModel()`

The default ns id string, or `null` if the manifest has no enabled ns entry. In this tree, `'dfn3-48k'`.

### `resolvePlan(options?)`

Pure read of `create` options. Same throws as `create` for `vad`, unknown models, and bad `background` / `audio` / `props`. Does not touch the network or the GPU. The returned plan includes `model`, `background`, `audio`, `prop`, `cooperative`, `logLevel`, `audioWasmUrl`, `weightsUrl`, and `video` (`true` when there is a background or a prop). The `.d.ts` `PulseFXPlan` lists the fields callers assert in tests; `logLevel`, `audioWasmUrl`, and `weightsUrl` are also present on the object.

### `PACK_SCHEMA`

`'fx-props/1'`.

## TODOs in this draft

1. Final NNEF-only wasm byte sizes and sha256.
2. Exact-match status of the RVM NNEF export (overnight check). The manifest still names ONNX files for `rvm` and `rvm-fp32`.
3. Colour strings other than `#RRGGBB`.
4. The error string when a Longpipe model starts without `shader-f16`.
5. Full nested shape of `getStats().audio.model` and `getStats().audio.vad`, beyond the keys named above.
