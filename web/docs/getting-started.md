# Getting started

Draft for PulseFX **1.0.0-rc.1**. The snippets call `PulseFX.create` as implemented in `sdk/pulsefx/index.mjs`. Types, stats, and errors are in [api-reference.md](api-reference.md).

This page is the browser SDK. PulseFX is a bench for what [Sonos Tract](https://github.com/sonos/tract) can run on the web today. Tract is the runtime. The wasm build is official Tract [v0.23.12](https://github.com/sonos/tract/releases/tag/v0.23.12), commit `0a2327ccc9747ff19729e57322647a4ad85d3044`. You can try several models for noise suppression, background blur, and background replacement on a camera `MediaStream`. Native Rust crates live in [`native/`](../../native/README.md). [Ckristian Zoli](https://www.linkedin.com/in/ckristianzoli) holds the copyright on this SDK (`NOTICE`) and is a contributor to Tract. This page does not attribute particular Tract pull requests.

`package.json` is `"private": true` and `"version": "1.0.0-rc.1"`. There is no npm install. Stable 1.0.0 is not tagged.

## What the page needs

- A checkout of this repository.
- Python 3 from the standard library, for `./run.sh`.
- Node.js 22 or newer, for `./test.sh`.
- A Rust toolchain only if you rebuild wasm with `scripts/build-wasm.sh`.
- A browser with WebGPU, including in workers, for any video effect. WebGL 2 is not a video path in this candidate. On this Mac, Chrome, Firefox, and Safari ran the playground.
- Camera and microphone permission. Capture needs localhost or HTTPS.

`PulseFX.support()` returns `''` when video can start, or one sentence when it cannot. Audio denoise does not need WebGPU.

Video needs WebGPU. Browser requirements and the Mac records are listed in [Browser](api-reference.md#browser).

## Models

The converted Tract NNEF archives are already in `samples/playground/weights/`. A normal checkout does not download ONNX and does not convert models. `./fetch-assets.sh` regenerates those archives from the upstream ONNX sources when you need to rebuild them. The local server answers 404 for `weights/local-only/`.

The catalogues `sdk/fx-inference/models.json` and `sdk/pulsefx-audio/models.json` list every model this release ships. That set is a showcase of the SDK, and of Tract inference on WebGPU and wasm. An application can edit those files and keep only the models it uses. The modules import the JSON, so a reload picks up the edit. Keep the wasm hash fields. Video needs exactly one `"default": true`. `PulseFX.create` asks for `rvm` when `model` is omitted, so keep `rvm` and `rvm-fp32` when callers omit `model`, or pass the remaining id. `audio: 'denoise'` loads the noise-suppression entry marked default. Face archives for props live under `samples/playground/weights/face/` and are outside these two files. The playground keeps the full catalogues. See [the model catalogue](../site/docs/models.html#trim).

## Fetch or build the wasm

The wasm files are not stored in git. `scripts/fetch-release-wasm.sh` defaults to:

`https://github.com/czoli1976/pulsefx-sdk/releases/download/v1.0.0-rc.1`

That URL is the published `v1.0.0-rc.1` release. The script checks `SHA256SUMS`. You can also build the wasm locally.

```sh
./scripts/build-wasm.sh
```

The script clones Tract read-only and checks out `$TRACT_REF`. It does not push. After a build, `scripts/write-build-records.mjs` writes `SHA256SUMS` and `sdk/pulsefx-video/pkg/BUILD.json`.

| File | Bytes | sha256 |
| --- | --- | --- |
| `sdk/pulsefx-audio/pulsefx_audio.wasm` | 12894118 | `9361f87b8a9b121056fce612a588ece9c273d350834a448a2d28acb443f0e068` |
| `sdk/pulsefx-video/pulsefx_video_face.wasm` | 12893242 | `4ba8a703dde3cd6c8e8fc5a9f39570a1f13d2eefcf96bd24d2e117632691f694` |
| `sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm` | 17080346 | `aaa351c3b6c00be0e1e356952c6cda265432c892c633bf1469b6d0e3f8c1d6d1` |
| `build/pulsefx-full/pulsefx_full.wasm` | 18715682 | `a90f6d4d0c1ef76591ff49521fef7530352dccb4907bc319c7a8440918ffe57f` |

Those figures are the rc.1 records. The page loads the first three. `pulsefx_full.wasm` is a release asset and is not what the sample page loads.

## Serve the checkout

```sh
./run.sh
```

The default port is 8735. `./run.sh` sets `FX_SDK_ROOT` to `./sdk` and runs `samples/playground/serve.py` on `127.0.0.1`. Open:

http://localhost:8735/samples/playground/

The audio-only sample is http://localhost:8735/samples/audio/ . It lists every noise-suppression model and calls `PulseFX.create` with that model and no video option. It can clean a sample file or an upload, show the Playground before-and-after spectrograms, and run the microphone live with recording.

The server maps `/pulsefx/` into `sdk/pulsefx/`. A page has to be loaded from that origin. The import `/pulsefx/index.mjs` does not resolve from `file://`.

## Playground

The page on this tree is `samples/playground/index.html`. Its title is "PulseFX — Playground". It calls `PulseFX.create` and uses only the PulseFX module: logging, stats, overlay, props, model switch, and audio controls all go through that handle.

**TODO:** a shell titled Mission control, with an "I am a nerd" switch, is not in this tree. The notes below are the controls that are.

### View toggles

The bar above the picture is COMPOSITED, SIDE BY SIDE, and MASK (ALPHA) (`#viewSeg`).

- COMPOSITED is the default. The raw `<video id="cam">` stays hidden (`#rawView` is shown only when the stage has class `split`).
- SIDE BY SIDE adds that class and shows the raw source next to the output.
- MASK calls `fx.setOptions({view: 'mask'})`. The other two modes call `setOptions({view: 'composited'})`.
- `?layout=split` selects SIDE BY SIDE on load.

"Effects on" is a separate switch. Turning it off shows the raw track in the processed tile (`#bypass`) and leaves the SDK running.

### Pickers

- Source: a `<select id="source">` of cameras, plus the test clip. Resolution chips apply on the next Start.
- Segmentation: `<select id="model">`. While the camera is running, a change calls `fx.setModel(id)`. The previous model's picture stays visible while the new model loads, then the picture switches on the new model's first composited frame. The latest call wins. An earlier call rejects with `AbortError`. The output canvas stays the same element.
- Background: Blur (Low, High, Custom), Solid colour (`<input type="color" id="colour" value="#447a76">`), or Media (still images and two sample videos).
- Props and the audio panel have their own selects. Audio `setModel` is the audio engine, not `PulseFX.setModel`.

### Warm-up

Until the segmenter has drawn a masked frame, the video session's `status` is `'passthrough'` and the live camera passes through unprocessed on the output canvas and `fx.stream`. `status` becomes `'ready'` on that first composite. The worker calls `segmenter.compile_pipelines` on a blank canvas after prepare, so the browser compiles the model's shaders concurrently and the call resolves when they are ready.

The raw-source tile is not shown during that wait unless the view is SIDE BY SIDE.

### Detail view

The float titled "Video budget" is the detail readout. It is on the stage when the header buttons STATS and VIDEO are selected. Both start selected.

The "frame budget" line is `frameBudget` from `sdk/pulsefx-core/inspector.mjs`: median mask time plus median composite time, against one camera frame (`1000 / cameraFps` when that rate is known). The text is `used / limit` in milliseconds. The bar uses `fill` and turns to the over style when the sum exceeds the interval. With no samples the text is `— / — ms`, or `— / <interval> ms` when the camera rate is known.

Four cards sit under that line: Ingest, Mask inference, Compositing, and Output. Each has a value, a detail line, and a sparkline. A "gpu busy (compositor)" row is the share of the last second in which a submitted composite had not finished.

## First effect

```html
<video id="preview" autoplay playsinline muted></video>
<script type="module">
import {PulseFX} from '/pulsefx/index.mjs';

const preview = document.querySelector('#preview');
const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: false});
const fx = await PulseFX.create(stream, {background: 'blur'});
preview.srcObject = fx.stream;
await fx.ready;
</script>
```

`'blur'` is the high preset. The default model is the `rvm` family: fp16 `rvm` when `shader-f16` is present or cannot be read, and `rvm-fp32` when the adapter reports that it is absent. Refine starts off for RVM. The downsample ratio is `'auto'`. `fx.status` is `'passthrough'` until `fx.ready` resolves. If the segmenter fails to start, the camera stays on `fx.stream`, `fx.status` is `'error'`, and `fx.ready` rejects.

Another segmenter, including the multiclass model:

```js
const fx = await PulseFX.create(stream, {background: 'blur', model: 'selfie-multiclass'});
```

## Replace the background

```js
await fx.setBackground({colour: '#1b3a4b'});
```

`setColour` parses `parseInt(string.slice(1), 16)` into three 8-bit channels. Use a `#rrggbb` string, which is what `<input type="color">` produces.

A still image already in this checkout:

```js
const bitmap = await createImageBitmap(
  await (await fetch('/samples/playground/backgrounds/library.jpg')).blob(),
);
await fx.setBackground({image: bitmap});
```

A looping video. `14380224_1280_720_24fps.mp4` is in `samples/playground/backgrounds/video/`. `MODEL-LICENCES.md` records the Pexels licence for background videos named with Pexels ids. The author is not recorded in this tree.

```html
<video id="bg" playsinline></video>
<script type="module">
const bg = document.querySelector('#bg');
bg.src = '/samples/playground/backgrounds/video/14380224_1280_720_24fps.mp4';
bg.muted = true;
bg.loop = true;
await bg.play();
await fx.setBackground({video: bg});
</script>
```

`setBackground` waits until `readyState >= 2`, with a 15000 ms timeout. `setBackground('none')` and `setBackground(null)` clear the background. If no prop is active, the original camera track returns to `fx.stream`.

Colour correction is `harmonize`. `PulseFX.create(stream, {background: {colour: '#1d3b34'}, harmonize: true})` starts it. After the video session is running, `fx.setHarmonize(true)` turns it on. It applies to a colour or image background and shifts the person's colours toward that background.

## Denoise, props, stats, teardown

```js
const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: true});
const fx = await PulseFX.create(stream, {background: 'blur', audio: 'denoise'});
preview.srcObject = fx.stream;
```

`audio: 'denoise'` is DeepFilterNet3, id `dfn3-48k`, at 48 kHz, and it loads `pulsefx_audio.wasm`. Another ns id:

```js
await fx.setAudio({model: 'gtcrn-16k'});
```

`await fx.setAudio({model})` resolves when that model is active. `fx.setAudio(false)` disables the processor and leaves the wasm loaded. Passing `vad` throws. The voice gate is deferred from this candidate.

```js
await fx.setProp('party-hat');
```

That starts the video session if blur had not, and it loads `pulsefx_video_face.wasm`. The default face pair is BlazeFace short-range and the 192 landmarker (`fast`, 468 points). `PulseFX.create` accepts `face: {landmarker: 'accurate'}` for the 256 landmarker, and `motion: true` to move the mask with the camera. When those fields are omitted, the landmarker stays `fast` and motion stays off. `fx.setFaceModel` and `fx.setOptions({motion})` change them after start. See [Face models](api-reference.md#face-models).

```js
import {loadPropPack} from '/pulsefx/index.mjs';
const pack = await loadPropPack('/public/props/packs/neon-abstract/props.json');
await fx.setProp(pack.spec('tract-logo'));
```

```js
const stats = fx.getStats();
console.log(stats.video?.status, stats.video?.ingest, stats.video?.fps);
console.log(stats.audioModel, stats.audio?.latency?.totalMs);
```

`stats.video` is `null` until a video effect exists. `stats.video.ingest` is `{requested, effective, reason}`. `stats.audio` is `null` until denoise has started. Latency fields are milliseconds at 48000 Hz and exclude browser and device I/O latency.

```js
fx.setEnabled(false);
await fx.destroy();
stream.getTracks().forEach(track => track.stop());
```

`destroy` does not stop the `getUserMedia` tracks.

## Tests

```sh
./test.sh
```

## Coming later

WebGL 2 is not a live video path.
