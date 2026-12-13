# PulseFX SDK

Browser track-in / track-out video and audio effects. You pass a `MediaStreamTrack` and publish the track the SDK returns. `getUserMedia`, WebRTC, and the call SDK (Twilio, Vonage, LiveKit, or another) stay in your page.

**Tract** ([sonos/tract](https://github.com/sonos/tract)) is the only inference runtime. ONNX files are a model format Tract loads. They are not a second engine. The voice gate is not in this release.

This repository is a **source release candidate**. It is not published to npm (`package.json` is `"private": true`, so `npm publish` is refused). Version **1.0.0-rc.1**. Stable 1.0.0 is not tagged. The planned public repository is [github.com/czoli1976/pulsefx-sdk](https://github.com/czoli1976/pulsefx-sdk). Publish steps are in [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md). Do not create that repository or tag from this branch until the owner says so.

## What you need

- Chrome or Edge with **WebGPU** (including in workers) for video. `shader-f16` is required for the Longpipe models and for fp16 RVM; without it, `rvm` resolves to `rvm-fp32`.
- An `AudioContext` at **48000 Hz** and AudioWorklet for audio. The playground creates that context.
- Camera and microphone need localhost or HTTPS.
- Python 3 from the standard library, for `./run.sh`. Node.js 22 or newer for `./test.sh`. A Rust toolchain is only needed if you rebuild wasm.

Firefox and Safari are described in `sdk/COMPATIBILITY.md`. They have not been walked end to end for this release.

## Install

```sh
git clone https://github.com/czoli1976/pulsefx-sdk.git
cd pulsefx-sdk
./scripts/fetch-release-wasm.sh
./fetch-assets.sh
./run.sh
```

Open http://localhost:8735/samples/playground/ . The clone URL is the planned public repository. It is not created yet. `fetch-release-wasm.sh` defaults to `https://github.com/czoli1976/pulsefx-sdk/releases/download/v1.0.0-rc.1`. Set `PULSEFX_RELEASE_BASE` to point somewhere else. Until that release exists, build the wasm with `scripts/build-wasm.sh`.

`scripts/fetch-release-wasm.sh` downloads the wasm for a tag once that repository has a `v*` release. The large wasm files are not committed. `scripts/build-wasm.sh` produces them, then `scripts/write-build-records.mjs` writes `SHA256SUMS`, the manifest hashes, and `sdk/pulsefx-video/pkg/BUILD.json`. Read sizes and sha256 from `SHA256SUMS`. Do not copy them into this file by hand.

| file | role |
| --- | --- |
| `sdk/pulsefx-audio/pulsefx_audio.wasm` | Tract CPU runtime for audio, including pulsed DeepFilterNet3. Loads NNEF only. Release asset. |
| `sdk/pulsefx-video/pulsefx_video_face.wasm` | Tract CPU runtime for face landmarks. Loads NNEF only. Release asset. |
| `sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm` | GPU person segmenter (`pulsefx_video.js` loads it). NNEF for fixed models; ONNX remains for RVM. Release asset. |
| `build/pulsefx-full/pulsefx_full.wasm` | Segmenter plus the audio ABI, linked once. Release asset. The page still loads the three separate modules. |

The segmenter and `pulsefx_full.wasm` are wasm-opt'd before wasm-bindgen: binaryen 108 run afterwards exports the funcref table as `__wbindgen_externrefs`, and the glue then throws in `table.set`.

### Which wasm

| module | what it is | when it loads |
| --- | --- | --- |
| `pulsefx_audio.wasm` | Tract CPU for noise suppression, including `fx_load_pulsed` | Audio effects |
| `pulsefx_video_face.wasm` | Tract CPU for BlazeFace and the face landmarker | Video props |
| `pulsefx_video_bg.wasm` | Tract wgpu person segmenter. The mask stays on the GPU. Loaded through `pulsefx_video.js`. | Every video session, including default RVM |

The segmenter and the face engine are not one module. The segmenter is wasm-bindgen, links Tract with wgpu, and uses the `getrandom` `wasm_js` backend. The face and audio engines are a C ABI with a custom `getrandom` backend, and the audio build also links tract-pulse. Those feature sets and loaders conflict, and a single module would pull WebGPU glue into the face worker. `pulsefx-video` is the package name (`sdk/pulsefx-video`), not a merged binary.

## Quick start in a page

```js
import {PulseFX} from '/pulsefx/index.mjs';

const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: true});
const fx = await PulseFX.create(stream, {background: 'blur', audio: 'denoise', model: 'rvm'});
preview.srcObject = fx.stream;
```

`create` returns as soon as the output track exists. Until the segmenter has composited its first frame, that track shows the camera (`fx.status === 'passthrough'`). `await fx.ready` resolves when the effected picture is showing. If the segmenter fails to start, the camera stays on the track, `fx.status` is `'error'`, and `fx.ready` rejects. There is no WebGPU-free video path: `PulseFX.support()` still reports why video cannot start, and a video effect throws that string.

`getStats().video` keeps the existing counters and adds a 1 second window: `fps` (output frames), `modelFps`, `modelMs` (mean mask time), `compositeMsMean`, `inputFps` (camera `presentedFrames` over the window, or `track.getSettings().frameRate` when that delta is not available), plus `status` and `modelId`. Nothing in those figures switches a model.

The only opt-in is `cooperative: true` (workgroup cooperative matrices: WebGPU `subgroups` and `chromium-experimental-subgroup-matrix`). It stays off unless set. If the adapter cannot do it, the normal kernels run and create does not throw. `audio: 'denoise'` selects the default noise-suppression entry, DeepFilterNet3 (`dfn3-48k`). The voice gate is not in this release; passing `vad` throws.

Models are the JSON files `sdk/fx-inference/models.json` and `sdk/pulsefx-audio/models.json`. There is no runtime add or remove. How to write a prop pack is in `sdk/pulsefx/LLM.md`.

Defaults for 1.0.0-rc.1: video model `rvm` (fp16), refine off, hold hidden for RVM, noise suppression `dfn3-48k` (DeepFilterNet3, 48 kHz). Light models use execution `auto`. Heavy models use `worker`. The voice gate is not selectable.

`setLogLevel('warn')` is the playground default. The log panel still has an INFO control, and `?log=info` overrides the default. `setLogLevel('silent')` silences SDK logs. The audio worklet does not log on the per-quantum path.

## Building from source

`scripts/build-wasm.sh` clones [sonos/tract](https://github.com/sonos/tract) read-only into `third_party/tract` (or `$TRACT_DIR`) and checks out `$TRACT_BASE`.

The default base is `f370faa13ba10cf586b66b51e437ff72de4a8388` (12 Dec 2026). The script then applies `patches/tract-rebind-3831.patch` and commits it locally as `5e7bd47d95a8801ee8980b65453e83b9cc77a936` (f370faa plus the device-loss rebind from sonos/tract#3831). That commit is not on GitHub. The script does not push. crates.io 0.23.11 (published 2026-11-27) does not have Istft or OpState. The build needs rustc >= 1.91 and wasm-bindgen 0.2.130.

Release profile for the CPU crates: `lto = true`, `codegen-units = 1`, `opt-level = 3`, `panic = "abort"`, `strip = true`, `+simd128`. `wasm-opt` 108 then runs `-O3` and `-Oz` with `--enable-simd --enable-bulk-memory --enable-multivalue --enable-nontrapping-float-to-int --enable-sign-ext --enable-reference-types --enable-mutable-globals --strip-debug --strip-producers`, and the smaller output is kept. Sizes for a build are the `bytes` fields in `sdk/pulsefx-video/pkg/BUILD.json`, written by `scripts/write-build-records.mjs`. Do not copy them into this file.

### SIMD

Shipped wasm is SIMD128 only. A second audio build with `+relaxed-simd` was timed on GTCRN (`gtcrn_simple.onnx`, 8 warmup hops then 40 hops, Node on this machine, `performance.now`):

| build | bytes | median ms | p95 ms |
| --- | ---: | ---: | ---: |
| simd128, cargo | 18640779 | 1.3 | 5.543 |
| relaxed-simd, cargo | 18663426 | 1.247 | 1.367 |
| simd128, wasm-opt -Oz (shipped) | 15794143 | 1.225 | 5.486 |

`wasm-opt` 108 cannot parse the relaxed module (`invalid code after SIMD prefix: 261`), including with `--enable-relaxed-simd` and `--all-features`. The relaxed median is not faster than the shipped simd128 module, so 1.0.0-rc.1 does not ship a relaxed-simd file. Node did validate the relaxed module (`WebAssembly.validate` returned true).

## Weights

`./fetch-assets.sh` reads `FETCH.json` and checks size and sha256. The 256 px face landmarker is derived in that step from MediaPipe's face landmarker task, then `convert-models.sh` writes `face_landmarks.nnef.tgz` (the face wasm loads NNEF only). The playground lists only `audio-samples/noisy-speech-48k.wav` in `samples.json`, because that file is in the tree. Other mixes in `audio-samples/README.md` are local rebuilds and are not fetched.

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
