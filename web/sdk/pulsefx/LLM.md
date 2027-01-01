# PulseFX for an LLM

Read this before writing a call site. Then open only the file for the task.

PulseFX 1.0.0-rc.1 is the browser SDK. One `MediaStream` goes in. One processed `MediaStream` comes out. The page keeps `getUserMedia`, WebRTC, and the call SDK. Tract is the only inference runtime. Video segmentation runs on Tract WebGPU. Face tracking runs on Tract wasm. Noise suppression runs on WASM. The wasm build is official Tract v0.23.12, commit `0a2327ccc9747ff19729e57322647a4ad85d3044`. The repository also contains a Native Rust SDK in `native/`; this file does not describe that API.

There is no npm install. There is no voice gate in this release. Passing `vad` throws. There is no `addModel`.

## Files

| File | Read it when |
| --- | --- |
| `sdk/pulsefx/LLM.md` | Starting. What the SDK is, how to run it, and the first calls. |
| `sdk/pulsefx/LLM-api.md` | Writing or changing a call site: handle, video, audio, overlay, stats, teardown. |
| `sdk/pulsefx/LLM-models.md` | Choosing a model id, editing a catalogue, or checking a licence constraint. |
| `sdk/pulsefx/LLM-props.md` | Adding a built-in prop, writing a prop pack, or drawing weather. |

The short index is `llms.txt`.

## Run it

Wasm is not stored in git. The `v1.0.0-rc.1` wasm assets are on the GitHub release. Fetch them with `./scripts/fetch-release-wasm.sh`, or build locally:

```sh
./scripts/build-wasm.sh
./run.sh
```

`./run.sh` serves `127.0.0.1:8735`. Open:

- Playground: http://localhost:8735/samples/playground/
- Audio-only sample: http://localhost:8735/samples/audio/
- Docs: http://localhost:8735/site/

A page must be loaded from that origin. `/pulsefx/index.mjs` does not resolve from `file://`. Converted Tract NNEF models are already in `samples/playground/weights/`.

## Minimal calls

Video and audio:

```js
import {PulseFX} from '/pulsefx/index.mjs';

const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: true});
const fx = await PulseFX.create(stream, {
  background: 'blur',
  audio: 'denoise',
  model: 'rvm',
});
preview.srcObject = fx.stream;
await fx.ready;
```

Audio only. This does not start WebGPU or load the video wasm:

```js
const stream = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
const fx = await PulseFX.create(stream, {audio: {model: 'dfn3-48k'}});
```

`fx.stream` has the processed tracks. The input stream is left as the caller passed it. `PulseFX.create` takes a `MediaStream`, not a `MediaStreamTrack`.

## Do not

- Do not pass `vad`.
- Do not invent a model id, prop id, landmarker name, or blend mode.
- Do not call video methods on the handle before a video effect has started, except those that start video themselves (`setBackground`, `setProp`, `setWeather`, `setOverlay`, `setFaceModel`, `setModel`).
- Do not open the SDK from `file://`.
- Do not treat WebGL 2 as the live video path.
- Do not stop the caller's camera or microphone tracks in `fx.destroy()`.
