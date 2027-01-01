<p align="center">
  <img src="web/docs/media/hero.jpg" alt="PulseFX: browser video and audio effects running on Tract" width="100%">
</p>

<h1 align="center">PulseFX SDK</h1>

<p align="center">
  <strong>Browser video and audio effects, running on <a href="https://github.com/sonos/tract">Tract</a>.</strong><br>
  One <code>MediaStream</code> in. One <code>MediaStream</code> out.<br>
  Camera capture, WebRTC, and the call SDK stay on your page.
</p>

<p align="center">
  <a href="https://github.com/sonos/tract"><img src="https://img.shields.io/badge/Tract-v0.23.12-e2a14a?style=for-the-badge&labelColor=101218" alt="Tract v0.23.12"></a>
  <img src="https://img.shields.io/badge/runtime-Tract%20only-101218?style=for-the-badge&labelColor=101218" alt="Tract is the only inference runtime">
  <img src="https://img.shields.io/badge/version-1.0.0--rc.1-3a2a10?style=for-the-badge&labelColor=101218" alt="1.0.0-rc.1">
  <img src="https://img.shields.io/badge/licence-Apache--2.0-1a2c1c?style=for-the-badge&labelColor=101218" alt="Apache-2.0">
</p>

<p align="center">
  <a href="#run-the-playground">Playground</a> ·
  <a href="#props">Props</a> ·
  <a href="#logo-overlay">Logo overlay</a> ·
  <a href="#built-on-tract">Built on Tract</a> ·
  <a href="web/docs/getting-started.md">Getting started</a> ·
  <a href="web/docs/api-reference.md">API</a> ·
  <a href="MODEL-LICENCES.md">Models</a> ·
  <a href="web/CHANGELOG.md">Changelog</a>
</p>

---

**Tract is the inference runtime.** PulseFX does not ship a second engine. Video segmentation runs on Tract’s WebGPU path. Face tracking runs on Tract wasm. Noise suppression runs on WASM. The wasm build is pinned to official [Tract v0.23.12](https://github.com/sonos/tract/releases/tag/v0.23.12).

PulseFX is a bench for what Tract can run in the browser today: person matting, virtual backgrounds, colour correction, head-locked props, and microphone denoise. Video frames go through an advanced WebGPU compositor.

<p align="center">
  <img src="web/docs/media/effects.jpg" alt="PulseFX background blur, virtual library background, and a head-locked party hat" width="100%">
</p>

## Repository layout

- [`web/`](web/) contains the browser SDK, playground, documentation and WASM build scripts.
- [`native/`](native/) contains the Rust video/audio crates and LiveKit adapters. See [native backends](native/BACKENDS.md) for Metal, wgpu and CPU selection.
- [`shared/`](shared/) contains the model manifests and native compositor shaders.

## What it does

| | |
| --- | --- |
| **Video on Tract WebGPU** | Person segmentation and matting. Default model: RVM. An advanced WebGPU compositor draws blur, a flat colour, a still image, or a looping video behind the person. Colour correction shifts the person's colours toward a colour or image background. |
| **Props on Tract wasm** | Head-locked stickers, sprite sheets, a flame, and small 3D meshes. Face tracking stays on Tract CPU wasm. See [Props](#props). |
| **Logo overlay** | A logo drawn on the GPU as the last pass of every output frame. Anchor, size, opacity, and blend are live. See [Logo overlay](#logo-overlay). |
| **Audio on Tract wasm** | Microphone noise suppression at 48 kHz. Default model: DeepFilterNet3. |
| **One public entry** | `PulseFX.create(stream, options)` returns a processed stream. Overlay, props, colour correction, and audio controls are methods on that handle. |

Video needs WebGPU, OffscreenCanvas in a worker, and `requestVideoFrameCallback`.

## Use it from a page

Serve this checkout, then:

```js
import {PulseFX} from '/pulsefx/index.mjs';

const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: true});
const fx = await PulseFX.create(stream, {background: 'blur', audio: 'denoise', model: 'rvm'});
preview.srcObject = fx.stream;
await fx.ready;
```

`fx.setEnabled(false)` puts the original camera and microphone tracks back on `fx.stream`. `fx.setBackground('none')` clears the background.

## Props

Head-locked props follow the face. Built-ins include stickers, 3D meshes, the clown look, and the Angine looks. The neon-abstract pack adds more stickers and meshes. A new prop is a folder with `props.json` (`fx-props/1`) loaded by `loadPropPack`. Details: [prop packs](web/site/docs/prop-packs.html) and [getting started](web/docs/getting-started.md).

<p align="center">
  <img src="web/docs/media/props.jpg" alt="PulseFX props gallery: party hat, star glasses, moustache, crown, glasses, neon visor, particle aura, wire icosphere, clown, and Angine white" width="100%">
</p>

```js
import {loadPropPack} from '/pulsefx/index.mjs';

await fx.setProp('party-hat');
await fx.setProp('crown');

const pack = await loadPropPack('/public/props/packs/neon-abstract/props.json');
await fx.setProp(pack.spec('neon-grid-visor'));
```

## Logo overlay

The logo is a GPU pass after the background composite and the props, on every output frame. It stays on the same handle across `setModel`. `setOverlay` starts video when it is not already running.

<p align="center">
  <img src="web/docs/media/overlay.jpg" alt="PulseFX logo overlay on the bottom-left of a composited frame" width="100%">
</p>

```js
await fx.setOverlay({
  url: '/logo.png',
  anchor: 'bottom-left',
  offset: {x: 16, y: 16},
  size: {heightPx: 48},
  opacity: 1,
  blend: 'alpha',
});

await fx.setOverlay({opacity: 0.7, blend: 'soft-light'});
await fx.setPassEnabled('overlay', false);
await fx.clearOverlay();
```

| Option | Values |
| --- | --- |
| Source | `bitmap`, `url`, or `src`. The first call needs one of them. A later call can change placement only. |
| `anchor` | `top-left`, `top-right`, `bottom-left`, `bottom-right`, `top`, `bottom`, `left`, `right`, `center`. Default `bottom-left`. |
| `offset` | `{x, y}` in pixels, or fractions below 1. Default `{x: 16, y: 16}`. |
| `size` | One of `{heightPx}`, `{widthPx}`, or `{width}` as a fraction of the frame. `width` may set `relativeTo`: `width`, `height`, or `shorter`. Default height 48 px. Aspect ratio is kept. |
| `opacity` | `0` to `1`. Default `1`. |
| `blend` | `alpha`, `multiply`, or `soft-light`. Default `alpha`. |

The longer side of the decoded logo is capped at 2048 px. A failed load emits `overlayerror` and the video keeps running. `fx.getStats().video.overlay` reports whether the logo is on, its blend, and its drawn size.

## Built on Tract

PulseFX is built on [Sonos Tract](https://github.com/sonos/tract), the Rust neural-network runtime.

- **Tract is the only runtime.** There is no ONNX Runtime, TFLite, or second inference backend in this SDK.
- **Video** uses Tract’s WebGPU segmenter (`tract-wgpu`) for the person mask, then the advanced PulseFX WebGPU compositor, including colour correction.
- **Face and audio** use Tract wasm on the CPU.
- **Weights** ship as Tract NNEF archives in `web/samples/playground/weights/`.
- **Pin:** official Tract **v0.23.12**, commit `0a2327ccc9747ff19729e57322647a4ad85d3044`.

[Ckristian Zoli](https://www.linkedin.com/in/ckristianzoli) holds the copyright on this SDK and is a contributor to Tract. This page does not attribute particular Tract pull requests.

## Run the playground

```sh
cd web
./scripts/build-wasm.sh
./run.sh
```

Open [http://localhost:8735/samples/playground/](http://localhost:8735/samples/playground/) in a browser with WebGPU. On this Mac, Chrome, Firefox, and Safari ran that page.

<p align="center">
  <img src="web/docs/media/playground.jpg" alt="PulseFX playground running RVM on Tract, with a party hat on the sample clip" width="100%">
</p>

The playground calls `PulseFX.create`. Converted Tract NNEF models are already in the tree. Wasm files are not stored in git. `web/scripts/build-wasm.sh` checks out Tract v0.23.12 and writes the release records.

The public repository is [github.com/czoli1976/pulsefx-sdk](https://github.com/czoli1976/pulsefx-sdk). The `v1.0.0-rc.1` wasm assets are on that release. `./web/scripts/fetch-release-wasm.sh` downloads them and checks `SHA256SUMS`. You can also build the wasm locally.

## Models and licences

Video models: [`sdk/fx-inference/models.json`](web/sdk/fx-inference/models.json). Audio models: [`sdk/pulsefx-audio/models.json`](web/sdk/pulsefx-audio/models.json).

Those catalogues list every model in this release. The set is a showcase of the SDK, and of Tract inference on WebGPU and wasm. An application can edit either `models.json` and keep only the models it uses. Keep the wasm hashes, leave one video default, and pass `model` when the remaining video id is not `rvm`. Details: [model catalogue](web/site/docs/models.html#trim).

SDK code is Apache-2.0 ([`LICENSE`](LICENSE)). Third-party notices: [`NOTICE`](NOTICE). Model licences: [`MODEL-LICENCES.md`](MODEL-LICENCES.md). **RVM weights are GPL-3.0.**

## Tests

From the repository root:

```sh
./web/test.sh
cargo test --manifest-path native/Cargo.toml --workspace --all-features --lib -- --test-threads=1
```

Native integration fixtures require a supported GPU; Apple Vision and CVPixelBuffer coverage require macOS.

## Browsers

Video needs WebGPU, including in workers. On this Mac, Chrome, Firefox, and Safari ran the playground. The recorded results are in [`sdk/COMPATIBILITY.md`](web/sdk/COMPATIBILITY.md). Edge was not re-run in the 22 Dec 2026 walk. WebGL 2 is not a live video path.
