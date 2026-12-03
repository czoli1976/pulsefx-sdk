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

Mission control is the playground shell on `feat/playground-mission-control` at `8255a03a` and `feat/playground-nerd-toggle` at `fe1680de` (stacked on that branch). Those commits are not in this docs branch. On those branches `./run.sh` serves http://localhost:8735/prototype/ (`prototype/index.html`, title "PulseFX Playground — Mission control"). `./run.sh` on this docs branch still opens http://localhost:8735/samples/playground/.

The page still calls `createVideoEffects` and `createAudioEffects`. Both branches leave a TODO that `PulseFX.create` is not what the page calls.

### Mission control

The header subtitle is "Mission control". The layout is the dark HUD in `prototype/css/mission-control.css`. The side column has Source (Camera, Video file, Sample video, and Start), Audio (Off or Noise suppression), Background (Off, Blur, Replace), a logo block, and a prop strip. The header shows the PulseFX name and a Tract badge ("Powered by Tract", plus the build line in `#ver` when the page can read it). With the nerd switch off, the Video file button and the logo block are hidden; Camera, Sample video, Start, audio, background, and props stay.

### Simple view and "I am a nerd"

The default is the simple view. The header switch is labelled "I am a nerd" (`#nerdToggle`). It is off unless something below turns it on. `<html>` starts as `data-nerd="off"`.

`prototype/js/mission.js` reads the flag in this order:

1. `?nerd=1` or `?nerd=0` wins.
2. Otherwise `localStorage` key `pulsefx-nerd`, when the stored value is `1` or `0`.
3. Otherwise off.

An inline script in `prototype/index.html` applies the same choice before first paint. Turning the switch writes `pulsefx-nerd` as `1` or `0`. If the URL already has a `nerd` parameter, the switch rewrites that parameter with `history.replaceState`. It does not add the parameter when the URL has none. The switch sets `document.documentElement.dataset.nerd` to `on` or `off`. It does not start, stop, or change the running effect (`sdk/fx-core/playground-mission.test.mjs` checks that `applyNerd` does not call `startStop`, `setModel`, `fxaStart`, `createVideoEffects`, or `createAudioEffects`).

Off hides the detail layer. While `data-nerd` is `off`, the CSS hides status chips, the logo block, source hints (`#srcHint`, `#negotiated`), the camera device and size pickers (`#camBox`), the Video file source button, the corner labels, the HUD chips, the Activity button, Advanced settings, Activity Monitor, the log, and the video stats overlay (`.float-stats`). Source, noise suppression, background, props, and the Tract badge stay.

On shows that layer. Advanced settings still start collapsed (`data-view="simple"`, `#advToggle` `aria-expanded="false"`). The collapse control is the "Advanced settings" button (`#advToggle`). It sits inside `.adv`, which is part of the detail layer, so it is on screen only while the nerd switch is on. Clicking it sets `data-view` to `advanced` or back to `simple` and shows or hides `#advBody`. `?view=advanced` opens that body on load. The body holds Models & backends, Audio scope, Tract runtime, Prop detail, Performance & stats, and Developer: custom model. The custom-model drop is labelled "not built". Threads are labelled "not wired".

### Live model switching

**TODO:** nerd-mode model pickers, including whether a change calls `PulseFX.setModel` and whether the audio list is one of those pickers. Other branches are building this. The Mission control commits above are not that work.

### Warm-up

**TODO:** the raw camera feed until the pipeline is ready. Another branch is building this. It is not specified on `8255a03a` or `fe1680de`.

### Frame budget detail view

**TODO:** the frame-budget detail view. Another branch is building this. It is not specified on `8255a03a` or `fe1680de`.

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
