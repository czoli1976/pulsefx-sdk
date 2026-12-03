# PulseFX SDK

Browser track-in / track-out video and audio effects. You pass a `MediaStreamTrack` and publish the track the SDK returns. `getUserMedia`, WebRTC, and the call SDK (Twilio, Vonage, LiveKit, or another) stay in your page.

**Tract** ([sonos/tract](https://github.com/sonos/tract)) is the only inference runtime. ONNX files are a model format Tract loads. They are not a second engine. The one exception is Earshot v2, a small Rust voice detector compiled to its own wasm and used only as an optional gate.

This repository is a **source release**. It is not published to npm (`package.json` is `"private": true`, so `npm publish` is refused). Version **1.0.0**.

## What you need

- Chrome or Edge with **WebGPU** (including in workers) for video. `shader-f16` is required for the Longpipe models and for fp16 RVM; without it, `rvm` resolves to `rvm-fp32`.
- An `AudioContext` at **48000 Hz** and AudioWorklet for audio. The playground creates that context.
- Camera and microphone need localhost or HTTPS.
- Python 3 from the standard library, for `./run.sh`. Node.js 22 or newer for `./test.sh`. A Rust toolchain is only needed if you rebuild wasm.

Firefox and Safari are described in `sdk/COMPATIBILITY.md`. They have not been walked end to end for this release.

## Install

```sh
git clone https://github.com/ckristian-zoli/pulsefx-sdk.git
cd pulsefx-sdk
./fetch-assets.sh
./run.sh
```

Open http://localhost:8735/samples/playground/ . The GitHub path above is the intended public repository (Ckristian Zoli). Confirm the account name before you rely on that URL.

`scripts/fetch-release-wasm.sh` downloads release wasm for a tag once that repository has a `v*` release. The wasm files for 1.0.0 are also in this tree so a clone can run before that release exists:

| file | role | bytes | sha256 |
| --- | --- | ---: | --- |
| `sdk/pulsefx-audio/pulsefx_audio.wasm` | Tract CPU runtime for audio, including pulsed DeepFilterNet3 | 18031338 | `19eb035cb97729c2966e29ac65eb271ca505412dbd1778cb3f83b58a459712f5` |
| `sdk/pulsefx-audio/fx_earshot.wasm` | Earshot v2 voice detector (not Tract) | 111911 | `9ed82df2a7862116b1dd619f44a3ec8275980d2a8c6b8755d7455b2f44a5a3a9` |
| `sdk/pulsefx-video/fx_tract_wasm.wasm` | Tract CPU runtime for face landmarks | 18025050 | `71f7fb519473e1d37e8187bc991116e79dd7b1ba5d38f9649ec9c2efce1b3484` |
| `sdk/pulsefx-video/pkg/pixel_lab_web_bg.wasm` | GPU person segmenter (joined from two parts by `scripts/reassemble-wasm.sh`) | 27747363 | `9ab8d46cc7ea28d60057eb6faf64de70129f37acb45ea4b3e7cb042678ff41ed` |

Those figures are `wc -c` and `sha256sum` of the files in this tree (the segmenter hash is the one `scripts/reassemble-wasm.sh` checks).

### Which wasm

| module | what it is | when it loads |
| --- | --- | --- |
| `pulsefx_audio.wasm` | Tract CPU for noise suppression and the Silero gate, including `fx_load_pulsed` | Audio effects |
| `fx_earshot.wasm` | Earshot v2 | Only if that detector is selected |
| `fx_tract_wasm.wasm` | Tract CPU for BlazeFace and the face landmarker | Video props |
| `pixel_lab_web_bg.wasm` | Tract wgpu person segmenter. The mask stays on the GPU. | Every video session, including default RVM |

The segmenter and the face engine are not one module. The segmenter is wasm-bindgen, links Tract with wgpu, and uses the `getrandom` `wasm_js` backend. The face and audio engines are a C ABI with a custom `getrandom` backend, and the audio build also links tract-pulse. Those feature sets and loaders conflict, and a single module would pull WebGPU glue into the face worker. `pulsefx-video` is the package name (`sdk/pulsefx-video`), not a merged binary.

## Quick start in a page

```js
import {createVideoEffects} from '/pulsefx-video/index.mjs';
import {createAudioEffects} from '/pulsefx-audio/index.mjs';

const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: true});
const video = await createVideoEffects({
  track: stream.getVideoTracks()[0],
  model: 'rvm',
});
const ctx = new AudioContext({sampleRate: 48000});
const audio = await createAudioEffects({
  audioContext: ctx,
  wasmUrl: '/pulsefx-audio/pulsefx_audio.wasm',
  weightsUrl: '/samples/playground/weights/audio/',
  model: 'fastenhancer-t-48k',
});
await audio.process(stream.getAudioTracks()[0]);
```

Defaults for 1.0.0: video model `rvm` (fp16), refine off, hold hidden for RVM, voice gate off, noise suppression `fastenhancer-t-48k`, light models `auto`, heavy models `worker`.

`setLogLevel('warn')` is the playground default. The log panel still has an INFO control, and `?log=info` overrides the default. `setLogLevel('silent')` silences SDK logs. The audio worklet does not log on the per-quantum path.

## Building from source

`scripts/build-wasm.sh` clones [sonos/tract](https://github.com/sonos/tract) read-only into `third_party/tract` (or `$TRACT_DIR`) and checks out `$TRACT_REF`.

The default ref is `b6734741fe97c4277a86a4b9451d8688867dc031` (30 Nov 2026), the commit the shipped CPU wasm was built from. `TRACT_REF=main` is for experiments. The script does not push.

It builds `pulsefx_audio.wasm`, `fx_tract_wasm.wasm`, `fx_earshot.wasm`, and the segmenter (`pixel-lab-web`, `wasm-bindgen` 0.2.130). Release profile for the CPU crates: `lto = true`, `codegen-units = 1`, `opt-level = 3`, `panic = "abort"`, `strip = true`, `+simd128`. If `wasm-opt` is on `PATH` it runs `-O3 --enable-simd --strip-debug --strip-producers` and replaces the file.

Latest crates.io release checked on 3 Dec 2026: **tract 0.23.11**, published **2026-11-27**. That release is older than Istft (#3576, merged 29 Nov 2026) and OpState export/import (#3584, merged 30 Nov 2026). `pixel-lab-web` lives only in the git tree. Latest `main` that day was `b8b67bf1da22ae92dbdd20b3faf3ad8a81717305` (`0.23.12-pre`, `rust-version` 1.91). The shipped binaries were not rebuilt onto that commit. rustc here was 1.83.0, below that MSRV, and Cargo.toml was left on `b6734741f` so the bytes in the tree match the dependency spec.

No `wasm-opt` before/after sizes were measured for this release. The table above is the shipped files.

### SIMD

Shipped wasm is SIMD128 only. Tract linalg on current main has relaxed-simd kernels (`f32x4_relaxed_madd` and an int8 dot), selected at compile time. A binary that contains those opcodes does not instantiate where relaxed-simd is missing. No second build was made and no speed was measured here, so 1.0.0 does not add a relaxed-simd file.

## Weights

`./fetch-assets.sh` reads `FETCH.json` and checks size and sha256. The playground lists only `audio-samples/noisy-speech-48k.wav` in `samples.json`, because that file is in the tree. Other mixes in `audio-samples/README.md` are local rebuilds and are not fetched.

## Licence

Apache-2.0 (`LICENSE`). Third-party code: `NOTICE`. Models: `MODEL-LICENCES.md`.

RVM weights are GPL-3.0 (disclosed). FastEnhancer weights: licence not stated; 48 kHz training data includes CC BY-NC (accepted 28 Nov 2026). DPDFNet training-data provenance has not been legally reviewed. The legacy `face_landmark_192.onnx` model card was not re-read.

## Future releases

- **WebGL 2.** Live video is WebGPU. `sdk/demo` has a best-effort WebGL2 session that does not run the segmenter. See `ROADMAP.md`.
- **Hand and palm props.** `sdk/public/props/packs/neon-abstract/palm/` is a proposal. The playground uses face anchors.

## Tests

```sh
./test.sh
```

## Hosted demo

`vercel.json` redirects `/` to `/samples/playground/` and maps the SDK URL prefixes into `sdk/`. COOP, COEP, and CORP are set. This release does not deploy.
