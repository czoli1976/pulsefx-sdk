# Getting started

Draft for PulseFX 1.0.0. The snippets call `PulseFX.create` as implemented in `sdk/pulsefx/index.mjs`. Types and errors are in [api-reference.md](api-reference.md).

PulseFX is a bench for what an engine like [Sonos Tract](https://github.com/sonos/tract) can run on the web today. Tract is the runtime. You can try several models for noise suppression, background blur, and background replacement on a camera `MediaStream`. Ckristian Zoli holds the copyright on this SDK (`NOTICE`) and is a contributor to Tract. This page does not attribute particular Tract pull requests.

The package is a source release. `package.json` is `"private": true` and `"version": "1.0.0"`, so `npm publish` is refused. There is no npm install step.

## What the page needs

- A checkout of this repository.
- Python 3 from the standard library, for `./run.sh`.
- Node.js 22 or newer, for `./test.sh` (README).
- A Rust toolchain only if you rebuild wasm with `scripts/build-wasm.sh`.
- Chrome or Edge with WebGPU, including in workers, for any video effect. WebGL 2 is not a video path in 1.0.0.
- Camera and microphone permission. Capture needs localhost or HTTPS.

`PulseFX.support()` returns `''` when video can start, or one sentence when it cannot (`sdk/pulsefx/index.mjs`). Audio denoise does not need WebGPU.

Firefox and Safari are described in `sdk/COMPATIBILITY.md`. The README says they have not been walked end to end for this release.

## Fetch the weights

From the repository root:

```sh
./fetch-assets.sh
```

That script reads `FETCH.json`, checks size and sha256 (`scripts/fetch-assets.py`), and then runs `scripts/convert-models.sh`, which writes the NNEF archives the page loads next to the ONNX sources. The local server answers 404 for any path containing `mezon` and for `weights/local-only/` (`samples/playground/serve.py`).

## Fetch or build the wasm

The three wasm files are not stored in git (`NOTICE`).

```sh
./scripts/fetch-release-wasm.sh
```

The script downloads `SHA256SUMS` and the files it names from `PULSEFX_RELEASE_BASE`, or from `https://github.com/ckristian-zoli/pulsefx-sdk/releases/download/v1.0.0` when that variable is unset. If the URL is missing, the script exits and tells you to build locally or set `PULSEFX_RELEASE_BASE`. The README says to confirm that GitHub account name before relying on the URL.

**TODO:** whether that public release URL exists is not confirmed in this tree. The script's own error text says the public repository may not exist yet.

To build instead:

```sh
./scripts/build-wasm.sh
```

The script clones [sonos/tract](https://github.com/sonos/tract) read-only into `third_party/tract` (or `$TRACT_DIR`) and checks out `$TRACT_REF`. The README's default ref is `b8b67bf1da22ae92dbdd20b3faf3ad8a81717305`. The script does not push. The README says this tree was built with rustc 1.100.1 and wasm-bindgen 0.2.130.

The modules are:

| File | Where the build writes it |
| --- | --- |
| `pulsefx_audio.wasm` | `sdk/pulsefx-audio/pulsefx_audio.wasm` |
| `pulsefx_video_face.wasm` | `sdk/pulsefx-video/pulsefx_video_face.wasm` |
| `pulsefx_video_bg.wasm` | `sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm` |

**TODO:** byte sizes of the final NNEF-only build are not filled in. Do not copy the README's current byte table forward as those sizes. That table describes a segmenter build that still keeps ONNX for RVM.

## Serve the checkout

```sh
./run.sh
```

The default port is 8735. Pass another port if it is busy: `./run.sh 8745`. The script sets `FX_SDK_ROOT` to `./sdk` and runs `samples/playground/serve.py` on `127.0.0.1`. Open:

http://localhost:8735/samples/playground/

The server maps `/pulsefx/`, `/pulsefx-video/`, `/pulsefx-audio/`, `/pulsefx-core/`, `/pulsefx-compositor/`, `/fx-inference/`, and `/public/` into `sdk/`, and `/samples/playground/` onto the sample page. It sends COOP, COEP, and CORP on every response. These markdown files are not served: a path ending in `.md` is refused.

A page has to be loaded from that origin. The import URL `/pulsefx/index.mjs` is the mapping above, not a path that works from `file://`.

## Playground demo

The demo spec for the sample page at http://localhost:8735/samples/playground/ (`samples/playground/`). A line is a TODO when this tree does not implement that part of the spec yet.

### Mission control

The spec names this demo Mission control.

**TODO:** no file in this tree uses that name. The page title in `samples/playground/index.html` is "PulseFX — Playground".

### Simple view and "I am a nerd"

The spec's default is a simple view. A control labelled "I am a nerd" opens the detailed controls.

**TODO:** the page has no control with that label and no second layout. The sidebar (source, segmentation model, background, and the rest of that file) is in the document on load. The header buttons STATS, VIDEO, and AUDIO start selected, so the Video budget float is on the stage from the start.

### Live model switching

The spec puts live model pickers in the nerd view. A change calls `setModel` on the running session.

What this tree does: while the camera is running, changing `<select id="model">` calls `fx.setModel(id)` (`samples/playground/js/app.js`, `switchModel`). The video session loads the new model beside the current one and swaps after the new model's first composited frame. The latest call wins. An earlier call rejects with `AbortError`. The output track stays the same. That `fx` is the object from `createVideoEffects`. `PulseFX.setModel` calls the same method.

**TODO:** those pickers are not behind an "I am a nerd" toggle. **TODO:** the spec does not say whether the audio model list is one of those pickers. The audio panel's `<select id="fxaModel">` calls `setModel` on the audio engine (`samples/playground/js/audio-panel.js`), which is a different object from `PulseFX.setModel`.

### Warm-up

The spec: the raw camera feed shows until the pipeline is ready.

The video session paints the camera onto the output canvas while `status` is `'passthrough'`, and sets `'ready'` on the first masked composite (`drawCamera` and `markReady` in `sdk/pulsefx-video/video-effects.mjs`). `PulseFX.status` reads that value. `PulseFX.ready` resolves on the same transition.

**TODO:** the page does not reveal the element captioned "raw source" (`#rawView`, `<video id="cam">`) during that wait. Its CSS stays hidden unless the view is SIDE BY SIDE. The "Effects on" switch can show the raw track in the processed tile; that switch is manual.

### Frame budget detail view

The spec includes a frame-budget detail view.

`frameBudget` in `sdk/pulsefx-core/inspector.mjs` adds mask-inference time and composite time and compares the sum with one camera frame. The frame interval is `1000 / cameraFps` when `cameraFps > 0`. The text is the used time and that interval, in milliseconds. `over` is true when the sum is greater than the interval. With no samples the text is `— / — ms`, or `— / <interval> ms` when the camera rate is known. The test in `sdk/pulsefx-core/inspector.test.mjs` is named "the frame budget is inference plus compositing against one captured frame".

The page copies `budget.text` into `#budgetText` and drives `#budgetBar` from `fill` and `over`. That row sits in the float titled "Video budget", with cards for Ingest, Mask inference, Compositing, and Output (`samples/playground/index.html`, `samples/playground/js/app.js`).

**TODO:** a detail view that the simple view opens. The float is present from load. **TODO:** the spec does not list those four cards. They are the current float, not an extra requirement read from the spec.

## First effect: background blur

`getUserMedia` stays in the page. `PulseFX.create` takes the stream and returns a new one.

```html
<video id="preview" autoplay playsinline muted></video>
<script type="module">
import {PulseFX} from '/pulsefx/index.mjs';

const preview = document.querySelector('#preview');
const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: false});
const fx = await PulseFX.create(stream, {background: 'blur'});
preview.srcObject = fx.stream;

// 'passthrough' until the first masked frame, then 'ready'.
await fx.ready;
</script>
```

`'blur'` is the high preset (8× shrink in `sdk/pulsefx-video/compositor.js`). `create` resolves when `fx.stream` exists. `fx.ready` resolves when the composited picture is showing. If the segmenter fails to start, the camera stays on `fx.stream`, `fx.status` is `'error'`, and `fx.ready` rejects.

The default video model is the `rvm` family. The session picks the fp16 graph `rvm` when the adapter has `shader-f16` or when that feature cannot be read, and `rvm-fp32` when the adapter reports that `shader-f16` is absent. Refine starts off for RVM. The downsample ratio is `'auto'` (`Math.min(512 / Math.max(width, height), 1)`). None of those are arguments on this call. Details: [api-reference.md](api-reference.md).

To ask for a different segmenter, pass an id or a family from `sdk/fx-inference/models.json`:

```js
const fx = await PulseFX.create(stream, {background: 'blur', model: 'rvm-fp32'});
```

## Replace the background

Colour. The compositor reads a `#RRGGBB` string (`parseInt(hex.slice(1), 16)` in `compositor.js`).

```js
await fx.setBackground({colour: '#1b3a4b'});
```

`{color: '#1b3a4b'}` is the same field. **TODO:** other colour spellings are not specified in this draft.

A still image. `{image}` accepts an `ImageBitmap`. `library.jpg` is in this checkout at `samples/playground/backgrounds/`.

```js
const bitmap = await createImageBitmap(
  await (await fetch('/samples/playground/backgrounds/library.jpg')).blob(),
);
await fx.setBackground({image: bitmap});
```

For a looping video, put `<video id="bg" playsinline></video>` on the page and play it there. `14380224_1280_720_24fps.mp4` is in this checkout at `samples/playground/backgrounds/video/`. `MODEL-LICENCES.md` records the Pexels licence for background videos named with Pexels ids. The author is not recorded in this tree.

```js
const bg = document.querySelector('#bg');
bg.src = '/samples/playground/backgrounds/video/14380224_1280_720_24fps.mp4';
bg.muted = true;
bg.loop = true;
await bg.play();
await fx.setBackground({video: bg});
```

`setBackground` waits until that element reaches `readyState >= 2`, with a 15000 ms timeout (`sdk/pulsefx-video/video-effects.mjs`).

`setBackground('none')` and `setBackground(null)` return without changing the picture. They do not turn the effect off.

## Camera and microphone together

```js
const stream = await navigator.mediaDevices.getUserMedia({
  video: true,
  audio: true,
});
const fx = await PulseFX.create(stream, {
  background: 'blur',
  audio: 'denoise',
});
preview.srcObject = fx.stream;
```

`audio: 'denoise'` selects the default noise-suppression entry, `dfn3-48k` (DeepFilterNet3), and loads `pulsefx_audio.wasm`. The audio graph runs at 48000 Hz. `create` rejects if the stream has no audio track.

Another ns id from `sdk/pulsefx-audio/models.json`:

```js
await fx.setAudio({model: 'gtcrn-16k'});
```

`fx.setAudio(false)` disables the processor and leaves the wasm loaded.

Passing `vad` throws `Error: The voice gate is not in this release.` The voice gate and Earshot are not selectable.

## Props

A built-in id needs no pack:

```js
await fx.setProp('party-hat');
```

That starts the video session if blur or replacement had not started it yet, and it loads `pulsefx_video_face.wasm`. `fx.setProp(null)` clears the prop.

A pack is a `props.json` with `"schema": "fx-props/1"`. The neon-abstract pack is in this tree:

```js
import {loadPropPack} from '/pulsefx-compositor/prop-pack.mjs';

const pack = await loadPropPack('/public/props/packs/neon-abstract/props.json');
await fx.setProp(pack.spec('tract-logo'));
```

`pack.spec` returns a fresh object. How to write a pack is `sdk/pulsefx/LLM.md`. Unknown strings throw and list the built-in ids.

## Read stats

`getStats()` is a snapshot. The handle does not emit events.

```js
const stats = fx.getStats();
console.log(stats.video?.status, stats.video?.modelId, stats.video?.fps);
console.log(stats.audioModel, stats.audio?.latency?.totalMs);
console.log(stats.cooperative);
```

`stats.video` is `null` until a video effect exists. `stats.video.fps` is the number of output samples still inside a 1000 ms window. `stats.audio` is `null` until denoise has started. The latency fields are milliseconds at 48000 Hz and exclude browser and device I/O latency. The field list is in [api-reference.md](api-reference.md).

`stats.video.status` follows `fx.status`: `'passthrough'`, then `'ready'`, or `'error'`.

## Turn the picture off, then tear down

`setEnabled(false)` puts the original camera track back on `fx.stream` and disables denoise. The segmenter keeps running. `setEnabled(true)` puts the processed track back.

```js
fx.setEnabled(false);
fx.setEnabled(true);

await fx.destroy();
stream.getTracks().forEach(track => track.stop());
```

`destroy` stops the video session, disposes the audio engine, and stops output tracks that `create` added. It does not stop the tracks from `getUserMedia`. The page stops those.

## Tests

```sh
./test.sh
```

`sdk/pulsefx/pulsefx.test.mjs` covers the default plan, `dfn3-48k`, the voice-gate throw, unknown model ids, prop packs, and the WebGPU requirement for a video effect.
