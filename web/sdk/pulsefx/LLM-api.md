# PulseFX API for an LLM

Read `sdk/pulsefx/LLM.md` first. This file is the call-site reference. Types are in `sdk/pulsefx/index.d.ts` and `sdk/pulsefx-video/index.d.ts`. The longer notes are in `docs/api-reference.md`.

## When video starts

Video starts only when one of these is set: `background`, `props`, `canvas`, `view`, `refine`, `hold`, `motion`, or `face`. A background, prop, or face option needs a video track.

`fx.status` is `'passthrough'` until the first masked composite, then `'ready'`. During passthrough the output track still carries the live camera. `fx.ready` resolves on that first composite. If the segmenter fails, `ready` rejects and the output track keeps the camera.

`PulseFX.support()` returns `''` when video can start, or one sentence when it cannot. Video needs WebGPU, OffscreenCanvas in a worker, and `requestVideoFrameCallback`. WebGL 2 is not a video path. Audio-only and passthrough calls do not need WebGPU.

## Backends

Audio and video each have their own list, default and choice.

```js
await PulseFX.videoBackends();
// [{backend: 'webgpu', available: true, isDefault: true, device: 'apple metal-3', unavailableReason: null}]
await PulseFX.audioBackends();        // [{backend: 'wasm', ...}]
await PulseFX.defaultVideoBackend();  // 'webgpu', or rejects with the reason
const fx = await PulseFX.create(stream, {background: 'blur', backends: {video: 'webgpu', audio: 'auto'}});
fx.getStats().backends;               // {video: 'webgpu', audio: null}
```

A browser has one backend per effect today: WebGPU for video, WebAssembly on the CPU for audio. An unknown backend throws, and there is no silent fallback. WebGL is not listed because the SDK does not run on it.

## Handle

| Call | What it does |
| --- | --- |
| `fx.stream` | Processed stream to preview or publish. |
| `fx.video` | Live video session, or `null` until a video effect starts. |
| `fx.audio` | Live audio session, or `null` until denoise starts. |
| `fx.setBackground(next)` | `'blur'`, `'none'`, `null`, `{blur: {strength}}`, `{colour: '#1d3b34'}`, `{image}`, or `{video}`. |
| `fx.setAudio(next)` | `'denoise'`, `false`, or `{model}`. `false` disables processing and leaves the wasm loaded. A model switch resolves when that model is active, and rejects if the load fails. |
| `fx.setModel(id)` | Switches the video model. The output track stays the same. The latest call wins. |
| `fx.setProp(idOrSpec)` | Built-in prop id, or `pack.spec(id)`. |
| `fx.setWeather({cloud, season, density, preview})` | Mood cloud and seasonal particles. Not a prop. See `LLM-props.md`. |
| `fx.setEnabled(false)` | Puts the original camera and microphone tracks back on `fx.stream`. |
| `fx.getStats()` | `{enabled, model, audioModel, cooperative, backends, video, audio}`. |
| `fx.destroy()` | Stops the SDK sessions. It does not stop the caller's camera or microphone tracks. |

These are on the PulseFX handle: `setOverlay`, `clearOverlay`, `setHarmonize`, `setHold`, `setOptions`, `setFaceModel`, `setFaceDebug`, `warmProps`, `followAudioLevel`, `setPassEnabled('overlay'|'props', on)`, `clearProp`, and the audio controls `setAudioExecution`, `setAudioModelParams`, `setAudioControl`, `setAudioAdaptiveBuffer`, `setAudioBypass`, `setAudioAttenuation`, `setAudioExtraDelayMs`, `setAudioModel`, `replaceAudioInput`.

## Video

Default model is `rvm`. `model` is an id or a family: `rvm`, `lp`, `mediapipe`. The ids are in `LLM-models.md`. Longpipe ids and the `lp` family need `shader-f16`.

Backgrounds: blur, a flat colour, a still image, or a looping video. `'blur'` is the high preset. `{blur: {strength}}` is 0 to 100. Colour strings are `#rrggbb`.

Colour correction is `harmonize`. It is off unless requested. It applies to a colour or image background and shifts the person's colours toward that background.

```js
const fx = await PulseFX.create(stream, {
  background: {colour: '#1d3b34'},
  harmonize: true,
});
await fx.setHarmonize(true);
```

Other video options:

- `refine`: smooth mask edges. Omitted uses the model default. Off for RVM, on for every other model.
- `hold`: hold an uncertain mask. Unsupported for RVM.
- `motion`: move the mask with the camera. Off unless set.
- `view`: `'final'`, `'composited'`, or `'mask'`.
- `face: {landmarker: 'fast' | 'accurate'}`. Omitted landmarker is `fast` (192 px, 468 points). `accurate` is 256 px. Live switch: `fx.setFaceModel('accurate')`.
- `cooperative` or `subgroupMatrices`: off unless set. Missing GPU support falls back to the normal kernels and does not throw.

Logo overlay, after video has started:

```js
await fx.setOverlay({
  url: '/logo.png',
  anchor: 'bottom-left',
  offset: {x: 16, y: 16},
  size: {heightPx: 48},
  opacity: 1,
  blend: 'alpha',
});
await fx.setPassEnabled('overlay', false);
await fx.clearOverlay();
```

The first `setOverlay` call needs `bitmap`, `url`, or `src`. Anchors: `top-left`, `top-right`, `bottom-left`, `bottom-right`, `top`, `bottom`, `left`, `right`, `center`. Blends: `alpha`, `multiply`, `soft-light`.

## Audio

`audio: 'denoise'` loads DeepFilterNet3, id `dfn3-48k`, at 48 kHz. `audio: {model}` must be an enabled `"type": "ns"` id from `LLM-models.md`. The AudioContext must be 48000 Hz.

```js
await fx.setAudio({model: 'gtcrn-16k'});
await fx.setAudio(false);
```

Useful stats are on `fx.getStats().audio`: `latency.totalMs`, `model.frameMs`, `model.inferenceMs`, `memoryBytes`, and input/output levels. Live audio controls are the `setAudio*` methods on the handle.

## Stats

`fx.getStats()` returns `{enabled, model, audioModel, cooperative, backends, video, audio}`.

`video`, once a session exists, includes `fps`, `modelFps`, `mask`, `compositeMs`, `outputFrames`, `status`, `modelId`, and `overlay`.

`audio` is `null` until denoise has started. Do not treat a `vad` object inside audio stats as a control. The voice gate is not in this release.
