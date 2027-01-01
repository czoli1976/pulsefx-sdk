# pulsefx-video: the PulseFX compositor and segmenter as the SDK's video effects

Everything here except `video-effects.mjs` is the upstream compositor (see NOTICE) (sonos/tract `examples/pixel-lab/web/site`, MIT OR Apache-2.0),
copied from `vendor/pixellab/`. Nothing was rewritten; every adaptation is listed in [PIXELLAB-CHANGES.md](PIXELLAB-CHANGES.md)
and recorded line by line in `adaptations/*.diff` (`pulsefx-video.test.mjs` fails on any unlisted change).

`video-effects.mjs` is the track-in/track-out wrapper: it follows the upstream `main.js` start()/frame loop (createImageBitmap, `frame-pump`, `GpuClient`
requests) without the page. `createVideoEffects({track, model, background})` returns `{track, setBackground, ...}`.
The worker centre-crops ("cover") any input size to the output canvas, so a camera that changes resolution keeps the same output track.

## API (`video-effects.mjs`)
```js
const preloaded = await preloadVideoEffects({model: 'rvm', width: 1280, height: 720});
const fx = await createVideoEffects({track, preloaded, background: {mode: 'blur', blur: 'high'}, onEvent});
// or, without a preload: createVideoEffects({track, model: 'rvm', ...})
fx.track            // processed MediaStreamTrack (hand this to Twilio / Vonage / LiveKit)
fx.modelId          // id of the resolved variant (e.g. 'lp-large')
fx.family           // its family ('lp')
fx.info             // frozen: {modelId, modelName, family, families, defaults: {refine, hold}, supportsHold, ops, f16, sharedDevice, cooperative, width, height, ratio}
fx.getStats()       // frozen snapshot: {sent, drops, mask, compositeMs, outputFrames, gpuFrames, liveSince, ingest}
fx.setBackground({mode: 'blur'|'colour'|'image'|'video', blur: 'low'|'high'|'custom', strength, colour, bitmap, video, harmonize})
fx.models()         // {camera, recommended, models: [...]} from fx-inference/models.json (see ../fx-inference/MANIFEST.md)
                    // The shipped list is a showcase. An application can edit models.json and keep only the models it uses.
await fx.setOverlay({bitmap|url, anchor, offset, size, opacity, blend}); fx.clearOverlay(); fx.setEnabled('overlay', bool)
fx.buildInfo()      // {sdk, sdkCommit, tract, tractCommit} (pkg/BUILD.json, written by write-build-json.mjs)
await fx.setModel('modnet')                   // live switch, id or family; same fx.track (see below)
fx.switching                                 // id being loaded by setModel, or null
fx.setOptions({refine, hold, view, motion, ingest})   // booleans, view in VIEWS, ingest in auto|videoframe|canvas
// createVideoEffects({ingest: 'auto', tractKnobs, stallTimeoutMs: 3000})
//   ingest auto is the default. tractKnobs overrides declared TRACT_* knobs.
//   stallTimeoutMs defaults to 3000; 0 disables the watchdog.
fx.setHarmonize(bool)  fx.recover()  fx.running  fx.stop()
// createVideoEffects({..., logLevel}) and the pulsefx-core/logger.mjs exports: createLogger, setLogLevel, getLogLevel, addLogSink, LOG_LEVELS (default 'warn')
```
* Entry point: `pulsefx-video/index.mjs` (`createVideoEffects`, `preloadVideoEffects`, `videoEffectsSupport`, `VIEWS`, `selectModel`, `modelsForSize`, `modelFamilies`, `DEFAULT_MODEL_ID`, `MODELS`, `CAPTURES`, `modelInfo`, `formatR`, `rvmNetworkSize`, `cooperativeSupport`, `inspectorView`, `FrameRate`). Everything else here is internal.
* No canvas, model entry or live stats object is exposed. `onEvent` receives `download`, `status`, `mask`, `composite`, `stall`, `recover` and `fatal` events.
* `fx.info.ratio` is the RVM downsample ratio in use (auto keeps the main network's long side at 512). It is `null` for every other model. `formatR(ratio)` prints it; `rvmNetworkSize(width, height)` is the network width and height.

## Preload

`preloadVideoEffects({model, width, height, f16, cooperative, sharedDevice, tractKnobs})` fetches the weights, builds the plan and runs warm-up in a worker before any camera track exists. It resolves to a handle `{modelId, width, height, ratio, ops, f16, cooperative, sharedDevice, dispose}`. `width` and `height` are the output size.

`createVideoEffects({track, preloaded})` reuses that worker. `init` attaches the output canvas and does not download or warm up again when the model matches and, for RVM, the output size matches. A different RVM size builds the plan again. The handle's `f16`, `cooperative`, `sharedDevice` and tract knobs are the ones that run. Passing a `model` that resolves to a different id throws. `dispose()` before `createVideoEffects` frees the worker. A handle can be used once.

## Stall watchdog

After the model is ready, a timer (at most once a second, or the timeout itself when that is shorter) checks two clocks: inference (a mask) and composite (a finished composite, or a frame reply that was not dropped). A held picture the worker deliberately skips redrawing is not a stall. When a stage has been silent for longer than `stallTimeoutMs` (default 3000, `0` disables), `onEvent` receives `{type: 'stall', stage, elapsedMs, stages}`. `stage` is `inference` or `composite`, whichever is further behind. The pipeline keeps the last picture. `await fx.recover()` starts a new worker for the same model on the same output track and arms the clocks again. The tab being hidden does not count as a stall; coming back restarts the clocks. A GPU device-loss rebind posts `{type: 'device', phase: 'lost'}` and then `phase: 'rebound'`. The watchdog is paused across that rebuild, so the gap is not reported as a stall. `fx.recover()` is still the path when inference or composite actually stops.
* When the tab becomes visible again while running, the stats counters restart and `liveSince` moves (the upstream `main.js`: `visibilitychange` -> `resetStats()`); frames resume on their own. `stop()` removes this listener and the input track's `ended` listener; the track ending, a fatal worker error, or a failed init also stop and clean up.

## Live model switching (`fx.setModel(idOrFamily)`)
The upstream example locks the model while the camera is live (its main.js restarts the worker). The SDK adds a live switch without
editing an upstream compositor file:
* The request resolves like `createVideoEffects({model})` (`selectModel` for the current size and shader-f16; exact ids that
  are not offered throw and nothing changes).
* A second, unchanged segmenter worker (`worker.js`) loads the new model while the current one keeps producing frames. The
  loading worker is fed camera frames one at a time; the swap happens once it has produced a mask **and** a composited frame
  after it. The old worker is then terminated, which frees its tract segmenter, GPU device and textures.
* `fx.track` is the same `MediaStreamTrack` object before and after, so a Twilio / Vonage / LiveKit publication is untouched.
* The latest call wins: an earlier pending switch rejects with `AbortError` and its worker is terminated (also mid-init).
* A failure (download, init, worker fatal) rejects, emits `onEvent({type: 'error', phase: 'switch', modelId, message})`, and the
  old model keeps running. Progress events: `{type: 'model', phase: 'switching' | 'switched', modelId, from}`.
* Per-model defaults follow the new model (`info.defaults`): refine unless the caller passed `refine` or called
  `setOptions({refine})`; hold is applied only where `supportsHold`. Background, harmonize and hold-off carry over. Stats reset.
* `f16`, `sharedDevice` and `cooperative` given at creation apply to the new worker too.

How (and the one cost): an `OffscreenCanvas` can be transferred to one worker only, so with `switchable: true` (the default)
each model's worker draws into its own canvas and the output canvas copies the active one with one 2D `drawImage` per
composited frame. `createVideoEffects({switchable: false})` keeps the zero-copy path (the output canvas goes
straight to the worker) and `setModel` throws. The copy cost has not been measured on a real GPU yet (the box has none).

## Per-model option defaults (`optionDefaults(entry)`)
* `hold` (Hold uncertain mask): the upstream rule, `holdsUncertainMask` — every model except RVM; ignored for RVM (`info.supportsHold === false`).
* `refine` (Smooth mask edges): **deliberate departure from the upstream default, by owner decision (28 Nov 2026).** The upstream example starts it on for every model; the SDK starts it **off for RVM** (its matte is already precise) and on for every other model. It applies only when the caller does not pass `refine`; `refine: true` (or `setOptions({refine: true})`) still works for RVM. No upstream compositor file was changed for this (`refinesByDefault` lives in `fx-inference/model-select.mjs`).

## Choosing a model (`fx-inference/model-select.mjs`)
`model` is optional: an exact id (`'lp-large'`, `'rvm-fp32'`) or a family name (`'mediapipe'`, `'lp'`, `'rvm'`, ...). Nothing in `models.mjs` was edited; this builds on the upstream `modelsFor` / `frameShape` and `main.js showModels()`. There is no per-family code.
* **Families come from the table.** `family(entry) = entry.family ?? first dash-separated part of entry.id` (`mediapipe`, `mediapipe-landscape` -> `mediapipe`; `lp-xs`..`lp-xl` -> `lp`; `rvm`, `rvm-fp32` -> `rvm`). A new variant joins a family by naming its id that way (or setting `family`); a new family needs no code.
* **Size** is the track's first frame (or `width`/`height`).
* **No `model`:** keep `previous` while still offered, else `rvm` (resolved as a family, so the precision rule applies), else the first offered (upstream `showModels`).
* **Family request, rules in order, for every family:** (1) shape: only variants `modelsFor(w, h)` offers (RVM fits every shape, the others their own `frameShape`); none left throws. (2) precision: if variants differ (`fp16` in their file/url), prefer those matching the adapter, fp16 with `shader-f16` or when unknown, otherwise the rest (`shaderF16` option; the wrapper asks the adapter); soft, nothing is dropped if none match. (3) size: closest input, `|ln(mw/sw)| + |ln(mh/sh)|`; a variant with no fixed input (RVM) counts as an exact fit. (4) a tie goes to the earlier table entry.
* **Names that are both an id and a family** (`mediapipe`, `rvm`) are read as the family: same variant as the exact id when that is usable, otherwise the right one. Other exact ids are never remapped and throw if not offered for the size; unknown names throw with the ids and families.
* Examples (shaderF16 unknown): 640×360 -> `mediapipe-landscape`, `lp-large`, `rvm`; 1280×720 -> `mediapipe-landscape`, `lp-xl`, `rvm`; 720×720 -> `mediapipe`, `rvm`, and `lp`/`modnet`/`pp` throw (no square variant). Without shader-f16, `rvm` -> `rvm-fp32`.
* Longpipe (`lp-*`) needs `shader-f16`. `selectModel` throws `needs shader-f16, and this adapter does not have it` when `shaderF16` is false and the requested id or family is one of those models. An unknown adapter (`shaderF16` omitted) still selects them.
* Result: `fx.modelId` (variant), `fx.family`, `fx.info.families` (families offered for this size, with their variant ids).

## Needs
* `pkg/` (tract-wgpu `Segmenter`, wasm-bindgen): `cargo build --release -p pixel-lab-web --target wasm32-unknown-unknown` then `wasm-bindgen --target web --out-dir pulsefx-video/pkg` (see tract `examples/pixel-lab/web/build.sh`). Not committed (27 MB).
* WebGPU in workers for Tract video inference. The live compositor uses WebGPU by default. `compositorBackend: 'webgl2'` draws on WebGL2, and still needs WebGPU for Tract. `auto` does not start video without WebGPU. WebGL2 cannot sample Tract's WebGPU mask, so the worker reads the mask back and uploads it. `pulsefx-compositor/` demo sessions stay unused by pulsefx-video.
* Model files: every shipped `url` is a local Tract NNEF archive (`models/*.nnef.tgz`), fetched relative to `pulsefx-video/worker.js` and served from `samples/playground/weights/`. ONNX stays the provenance source. Cache API name `pixel-lab-models`.

## Head-locked props

`fx.setProp(id, opts)` / `fx.clearProp(id)` / `fx.setEnabled('props', on)` / `fx.props` draw stickers (2D, anchored to forehead / eyes / nose / chin) and small GLB meshes (crown, glasses) on the person's head. Built-ins: `PROP_PRESETS` (`party-hat`, `star-glasses`, `moustache`, `crown`, `glasses`). Face tracking runs in a second worker (`face-worker.js`): BlazeFace short-range + a float32 face landmarker (Tract NNEF converted from Google's MediaPipe models; `fast` = 192 px / 468 points, the default, or `accurate` = 256 px / 478 points, see `FACE_LANDMARKERS`) on tract wasm CPU, run on every camera frame while the head moves and every 2nd frame when it is still (adaptive; drop-if-busy), pose by solvePnP against MediaPipe's canonical face mesh, One Euro smoothing. The GPU only draws: one pass (`pulsefx-compositor/prop-pass.mjs`) after the composite and before the logo overlay; none in the mask view. Pass face model URLs with `createVideoEffects(track, {face: {urls: {detectorUrl, landmarkerUrl, canonicalUrl, wasmUrl}}})`; defaults are `FACE_ASSETS`. Landmarker: `createVideoEffects({face: {landmarker: 'fast' | 'accurate'}})`, live `await fx.setFaceModel(kind)` (replaces the face worker, emits `{type: 'facemodel'}`); `face.options` tunes the tracker (`every`, `everyMoving`, `adaptive`, `moveSpeed`, `moveAngular`, `settle`; see `face-tracker.mjs`) and `face.options.session` the session (`landmarkerSize`, `redetectEvery`, `warmup`). Events: `proptracking`, `properror`, `facemodel`. Stats: `getStats().props`. Not built: behind-the-person occlusion, more than one face, GPU timing of the pass.

### Prop packs, animated stickers and the flame (face props batch, 29 Nov 2026)

* **Packs:** `loadPropPack(url)` reads a `props.json` (schema `fx-props/1`) and returns `{name, version, base, props: [{id, label, type, anchor, render, animated, license, licenseFlag, thumbnail}], skipped, spec(id)}`. `await fx.setProp(pack.spec('flame'))` draws it; `listProps(pack)` lists the built-ins and the pack for a picker. Each entry is checked with the same `normaliseProp` as `setProp`; a bad entry goes to `skipped` with its reason. The bundled pack is `public/props/packs/neon-abstract/props.json`, with 7 props: `neon-grid-visor`, `glitch-band`, `particle-aura`, `wire-icosphere`, `flow-ribbon`, `flame` and `tract-logo`. ⚠ `tract-logo` is the official Tract logo (MIT OR Apache-2.0 artwork, Sonos trademark), for internal demos only. `packPropSpec(entry, base)` converts a single entry.
* **Animated stickers:** `setProp({..., src: 'sheet.png', animation: {cols, rows, frames?, fps, loop?}})` draws a sprite sheet. The sheet uploads once, and each frame only the cell index (one float) is written. `scale` is the width of one cell, in face widths. The whole sheet is capped at 1024 px on its longer side (`MAX_STICKER_SIDE`).
* **Flame:** `setProp({..., render: 'flame', animation: {...}, flame: {intensity, heat, embers, loopSeconds, seed, baseAt, height}})` draws the procedural WGSL flame (`pulsefx-compositor/shaders/flame.wgsl` via `flame-pass.mjs`), rising from the sticker's rectangle.
  * The rectangle is placed like any sticker. The flame base sits at `baseAt` of its height, and the flame is `height` × the rectangle tall, so the shader and the sheet fallback line up.
  * The pass copies the rectangle under the flame (for the heat shimmer) and draws one quad. It runs after the props pass and before the logo: `compositor.js` already calls `props.encode()` right before `encodeOverlay`, so no upstream compositor file changed.
  * The pipeline builds on first use. If it fails, the prop's sprite sheet is drawn instead: `getStats().props.flame = {render: 'shader' | 'sheet' | 'building', error, drawn, quadPx}`.
  * Only one shader flame is drawn per frame; any other flame props draw their sheet.
* **Not built:** props on the hand (hand tracking was dropped on 29 Nov 2026; the pack's `palm/HAND-TRACKING.md` is a proposal only). The playground does not show a control for it.

### Audio-reactive flame (audio flame batch, 29 Nov 2026)

```js
await fx.setProp({...pack.spec('flame'), audioReactive: {enabled: true, sensitivity: 1}});
fx.followAudioLevel(audioFx.outTrack, {context: audioCtx});   // the processed pulsefx-audio output (or the call's mic track)
// fx.followAudioLevel(null) stops; fx.setPropLevel(0.7) sets a level by hand
fx.getStats().props.audio;   // {following, source, level, db, sends}
fx.getStats().props.flame;   // {..., audio: true, level}  (level after sensitivity, as drawn)
```

* **Level:** `pulsefx-core/audio-level.mjs` reads the track with an `AnalyserNode` that is not connected to any output (track in, track out: the audio pipeline is unchanged; no new runtime or model). RMS over 1024 samples, −50…−12 dBFS mapped to 0…1, one-pole follower with 40 ms attack and 350 ms release (time based, so independent of the read rate), read every 33 ms on the main thread. Sent to the video worker only while a prop has `audioReactive.enabled`, at most every 33 ms and only when it moves by 0.01 or more (or lands on 0). It rides the existing `props` `set` message (`{level}` with no id), so `worker.js` is unchanged.
* **Response** (`audioReactive` on a `render: 'flame'` prop; `AUDIO_REACTIVE_DEFAULTS`): L = clamp(level × `sensitivity`, 0, 1).
  * Shader: height × (1 + `height`·L), width × (1 + 0.4·`height`·L), brightness × (1 + `brightness`·L), glow × (1 + 2·`brightness`·L), core brightness × (1 + `core`·L) and core width × (1 + 0.5·`core`·L), embers × (1 + `embers`·L), at most 48.
  * Sprite-sheet fallback: size × (1 + `sheetScale`·L) about the flame base, playback rate × (1 + `sheetRate`·L).
  * At L = 0 every factor is 1, so the flame plays its normal idle loop. The gains are design choices, not measurements.
* The flame uniform grows from 80 to 112 bytes (level plus 4 gains). The SDK's `shaders/flame.wgsl` is now a superset of the pack's `palm/flame.wgsl`.
* Pack `neon-abstract` v1.3.0 carries the defaults in the flame entry's `audioReactive` block (off by default; the app turns it on).

### Weather (mood cloud and seasonal particles)

Not props: they do not take a `MAX_PROPS` slot and they add no model. `await fx.setWeather({cloud, season, density, preview})`.

* **Mood cloud.** A procedural cloud above the forehead (`weather.mjs` `cloudPlacement`), following the head's position and roll. Idle is a light cloud. A frown darkens it and rains around the head; a wide smile stops the rain and draws a rainbow with a few sparkles. The frown needs both a mouth-corner drop (landmarks 61 and 291 versus the lip opening 13 and 14) and lowered brows (105 and 334 versus the upper lids 159 and 386), with hysteresis. Neutrals are measured on the canonical face mesh; the enter and hold deltas are design settings (`MOOD_THRESHOLDS`). The points come from the face landmarker already in use (fast 192 px by default). `preview` `idle` | `rain` | `rainbow` forces the picture; `live` uses the landmarks. Rain that crosses the face is drawn at a lower alpha.
* **Seasonal background.** `season` is `off`, `snow`, `autumn-leaves`, `cherry-blossom`, `summer`, or `auto`. `auto` uses `Date#getMonth()` on this machine (local time, not UTC). December–February are snow, March–May cherry blossom, June–August summer (pollen, glints and a few warm flares), September–November autumn leaves. Particles drift, tumble and wrap inside a pad of 8% of the frame, in three depth layers (far is smaller and sharper, near is a little larger and softer). `density` from 0 to 1 sets how many of the 400 slots are live. They are drawn only where the person mask is below the silhouette, so they stay behind the person. With no mask yet, that pass draws nothing.
* Both ride the existing `props` `set` message (`{weather}` and no id), so `worker.js` is unchanged. The GPU pass is `pulsefx-compositor/weather-pass.mjs`.

Anchors (`PROP_ANCHORS`): `forehead` (landmark 10), `eyes` (mean of the four eye corners), `nose` (tip), `lip` (mean of nose base and upper-lip top), `chin`. A built-in prop's default is "this part of the art on that part of the face" (see the comment above `BUILTIN_PROPS` in `pulsefx-compositor/props.mjs`). Sticker size and offset are in face widths (cheek-to-cheek distance, corrected for head yaw). `fx.setFaceDebug(true)` starts the tracker without a prop and emits `{type: 'facedebug', face: {landmarks, box, crop, width, height}}` (output pixels) for every face run; `null` when off or when the face is lost.
