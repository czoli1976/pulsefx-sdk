# Getting started

Draft for PulseFX **1.0.0-rc.1**. The snippets call `PulseFX.create` as implemented in `sdk/pulsefx/index.mjs`. Types, stats, and errors are in [api-reference.md](api-reference.md).

PulseFX is a bench for what [Sonos Tract](https://github.com/sonos/tract) can run on the web today. Tract is the runtime. CPU wasm is pinned at `f370faa13ba10cf586b66b51e437ff72de4a8388`. The GPU segmenter is local commit `5e7bd47d95a8801ee8980b65453e83b9cc77a936` (`NOTICE`). You can try several models for noise suppression, background blur, and background replacement on a camera `MediaStream`. Ckristian Zoli holds the copyright on this SDK (`NOTICE`) and is a contributor to Tract. This page does not attribute particular Tract pull requests.

`package.json` is `"private": true` and `"version": "1.0.0-rc.1"`. There is no npm install. Stable 1.0.0 is not tagged.

## What the page needs

- A checkout of this repository.
- Python 3 from the standard library, for `./run.sh`.
- Node.js 22 or newer, for `./test.sh`.
- A Rust toolchain only if you rebuild wasm with `scripts/build-wasm.sh`.
- Chrome or Edge with WebGPU, including in workers, for any video effect. WebGL 2 is not a video path in this candidate.
- Camera and microphone permission. Capture needs localhost or HTTPS.

`PulseFX.support()` returns `''` when video can start, or one sentence when it cannot. Audio denoise does not need WebGPU.

What has actually been run is the headless section of `sdk/COMPATIBILITY.md` (13 Dec 2026). Real-GPU runs and Safari are still pending. See [Browser](api-reference.md#browser).

## Fetch the weights

```sh
./fetch-assets.sh
```

That script reads `FETCH.json`, checks size and sha256, then runs `scripts/convert-models.sh`. The local server answers 404 for `weights/local-only/`.

## Fetch or build the wasm

The wasm files are not stored in git. `scripts/fetch-release-wasm.sh` defaults to:

`https://github.com/czoli1976/pulsefx-sdk/releases/download/v1.0.0-rc.1`

That URL is **available once published**. The repository is not created yet (`README.md`, `RELEASE-CHECKLIST.md`). Until then the script exits and tells you to build locally or set `PULSEFX_RELEASE_BASE`.

```sh
./scripts/build-wasm.sh
```

The script clones Tract read-only and checks out `$TRACT_REF`. It does not push. After a build, `scripts/write-build-records.mjs` writes `SHA256SUMS` and `sdk/pulsefx-video/pkg/BUILD.json`.

| File | Bytes | sha256 |
| --- | --- | --- |
| `sdk/pulsefx-audio/pulsefx_audio.wasm` | 12816882 | `568e622b565bd611cb86b401e40d2d19d424e220af1645df562ed60831e0762d` |
| `sdk/pulsefx-video/pulsefx_video_face.wasm` | 12816006 | `e5bb7fdc349efa79ec321db29ea421ebd8d29f36f9f0140dd5df7f48cfd9a1b9` |
| `sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm` | 16762890 | `150ff91a043e2f24b5a11bca59c5571e1c3ef285b6205a1c49f6340262817d73` |
| `build/pulsefx-full/pulsefx_full.wasm` | 18404557 | `4ccf04e12a940784224276243a68b9372ba01e7cf21e20166b04baaef7db7b04` |

Those figures are the rc.1 records. The page loads the first three. `pulsefx_full.wasm` is a release asset and is not what the sample page loads.

## Serve the checkout

```sh
./run.sh
```

The default port is 8735. `./run.sh` sets `FX_SDK_ROOT` to `./sdk` and runs `samples/playground/serve.py` on `127.0.0.1`. Open:

http://localhost:8735/samples/playground/

The server maps `/pulsefx/` into `sdk/pulsefx/`. A page has to be loaded from that origin. The import `/pulsefx/index.mjs` does not resolve from `file://`.

## Playground

The page on this tree is `samples/playground/index.html`. Its title is "PulseFX — Playground". It calls `createVideoEffects` and `createAudioEffects` (`samples/playground/js/app.js`). It does not call `PulseFX.create`.

**TODO:** a shell titled Mission control, with an "I am a nerd" switch, is not in this tree. The notes below are the controls that are.

### View toggles

The bar above the picture is COMPOSITED, SIDE BY SIDE, and MASK (ALPHA) (`#viewSeg`).

- COMPOSITED is the default. The raw `<video id="cam">` stays hidden (`#rawView` is shown only when the stage has class `split`).
- SIDE BY SIDE adds that class and shows the raw source next to the output.
- MASK calls `fx.setOptions({view: 'mask'})`. The other two modes call `setOptions({view: 'composited'})`.
- `?layout=split` selects SIDE BY SIDE on load.

"Effects on" is a separate switch. Turning it off shows the raw track in the processed tile (`#bypass`) and leaves the SDK running.

### Pickers

- Source: a `<select id="source">` of cameras, plus the test clip and the two sample videos. Resolution chips apply on the next Start.
- Segmentation: `<select id="model">`. While the camera is running, a change calls `fx.setModel(id)` on the video-effects object. The new model loads beside the current one and swaps after its first composited frame. The latest call wins. An earlier call rejects with `AbortError`. The output canvas stays the same element. `PulseFX.setModel` calls that same method; this page does not go through `PulseFX`.
- Background: Blur (Low, High, Custom), Solid colour (`<input type="color" id="colour" value="#447a76">`), or Media (still images and two sample videos).
- Props and the audio panel have their own selects. Audio `setModel` is the audio engine, not `PulseFX.setModel`.

### Warm-up

Until the segmenter has drawn a masked frame, the video session's `status` is `'passthrough'` and it copies the camera onto the output canvas (`drawCamera` in `sdk/pulsefx-video/video-effects.mjs`). `status` becomes `'ready'` on that first composite. The worker also calls `segmenter.warm_up` on a blank canvas after prepare, when the export exists, so shader compile can start before a camera frame. That call returns before the compile finishes.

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

`setBackground` waits until `readyState >= 2`, with a 15000 ms timeout. `setBackground('none')` and `setBackground(null)` return without changing the picture.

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

`fx.setAudio(false)` disables the processor and leaves the wasm loaded. Passing `vad` throws. The voice gate is deferred from this candidate.

```js
await fx.setProp('party-hat');
```

That starts the video session if blur had not, and it loads `pulsefx_video_face.wasm`. The default face pair is BlazeFace short-range and the 192 landmarker (`fast`, 468 points). The 256 landmarker (`accurate`) is not a `PulseFX.create` option. `motion` is not either: `createVideoEffects` and `setOptions` take it, default `false`. See [Face models](api-reference.md#face-models).

```js
import {loadPropPack} from '/pulsefx-compositor/prop-pack.mjs';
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

The voice gate is not in this candidate. WebGL 2 for live video is listed in `ROADMAP.md`. Safari, and a real-GPU run of this page, are still pending (`sdk/COMPATIBILITY.md`).
