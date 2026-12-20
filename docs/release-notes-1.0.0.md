# PulseFX 1.0.0-rc.1

Draft notes for the release candidate on `main`. This is not a stable 1.0.0 tag. The planned public repository is `github.com/czoli1976/pulsefx-sdk`, tag `v1.0.0-rc.1`. That repository is not created yet. Publish steps are in `RELEASE-CHECKLIST.md`. Do not create the repository or the tag from this branch.

PulseFX is proof of what [Sonos Tract](https://github.com/sonos/tract) can do on the web today, and a bench for noise suppression, background blur, and background replacement. Tract is the inference runtime. The wasm build is official Tract [v0.23.12](https://github.com/sonos/tract/releases/tag/v0.23.12), commit `0a2327ccc9747ff19729e57322647a4ad85d3044`. Device-loss rebind is in that release. `scripts/prepare-tract.sh` still applies the local symbolic Resize / pool-ceil patch. Ckristian Zoli is the copyright holder of this SDK (`NOTICE`, 2026) and a contributor to Tract. These notes do not claim specific Tract pull requests. Nothing in this repository is pushed to `sonos/tract`.

`package.json` is `"private": true`, version `1.0.0-rc.1`. The package is not published to npm. The code licence is Apache-2.0.

## What is in this candidate

`PulseFX.create(stream, options)` in `sdk/pulsefx/index.mjs`. One `MediaStream` in, one `MediaStream` out.

Video, on the Tract wgpu person segmenter (`pulsefx_video_bg.wasm`), through the PulseFX compositor:

- Person segmentation and matting. The default model is the `rvm` family (RVM MobileNetV3). fp16 `rvm` when `shader-f16` is present or cannot be read. `rvm-fp32` when the adapter reports that `shader-f16` is absent. `rvm-fp32` stays selectable as an exact id.
- Longpipe (`lp-*`, `precision: "f16-body"`) throws `<id> needs shader-f16, and this adapter does not have it` when `selectModel` is called with `shaderF16: false`. An unknown adapter (`shaderF16` omitted) still selects the id. `rvm` still falls back to `rvm-fp32` and does not throw.
- `selfie-multiclass` is selectable and is offered at every camera shape (`anyShape: true`). It is not the default.
- Background blur, a flat colour, a still image, or a video element the page plays. Blur averages background pixels (`1 - mask` coverage) and the vertical pass divides colour by that weight. A soft mask is biased toward the person by `0.035`. High blur is the `'blur'` preset.
- `PulseFX.create` accepts `hold`. When it is omitted, hold of an uncertain mask is not applied to RVM. Other models use the smooth step in `sdk/pulsefx-compositor/mask-hold.mjs`.
- Refine starts off for RVM (`features.maskRefinement` is `"off"`). `PulseFX.create` accepts `refine`. `refine: true` turns it on. Other models start with refine on.
- Downsample ratio R is `'auto'`: `Math.min(512 / Math.max(width, height), 1)`. There is no public argument to pin R.
- Head-locked props load `pulsefx_video_face.wasm`. The detector is BlazeFace short-range. The default landmarker is `fast` (192 px input, 468 points, `face_landmark_192.nnef.tgz`). `accurate` is the 256 px landmarker (478 points, `face_landmarks.nnef.tgz`). `PulseFX.create` accepts `face`. When `face` is omitted, a prop uses `fast`. The 256 model's 10 iris points are not painted. See [Face models](api-reference.md#face-models).
- `PulseFX.create` accepts `motion`. When it is omitted, motion stays off. `createVideoEffects` and `fx.video.setOptions` also take it.
- `ingest`: `'auto'` (default), `'videoframe'`, or `'canvas'`. `getStats().video.ingest` reports `{requested, effective, reason}`. `sdk/pulsefx/index.d.ts` names that object on the video stats.
- `tractKnobs`: declared `TRACT_*` overrides. `TRACT_DISABLE_WGPU_SUBGROUPS` (default `false`) replaces `TRACT_WGPU_SUBGROUPS`, which is no longer declared.
- After prepare, the worker calls `segmenter.compile_pipelines` on a blank canvas when that export exists, and otherwise `warm_up`. The same compile runs again after a device rebind and after a new RVM ratio. `PulseFX.create` has no warmup option.
- Device loss on the background path is recovered, not fatal, when `segmenter.rebind` exists. A `'destroyed'` reason is ignored. The worker watches `GPUDevice.lost` and `segmenter.on_device_lost`, then calls `segmenter.rebind()` when the tract device is lost. `pulsefx_video_bg.wasm` and `pulsefx_full.wasm` export `segmenter_rebind`, `segmenter_on_device_lost`, and `segmenter_compile_pipelines`. The worker rebuilds the mask and, when the compositor's device was lost, the PulseFX compositor on the new device, then posts `{device: 'rebound', message}`. A throw during recovery is still `{fatal: 'WebGPU device lost: …'}`. The face worker and the audio worker run Tract on CPU wasm and have no device-loss handler.

Audio, on `pulsefx_audio.wasm`:

- Noise suppression. The default is DeepFilterNet3, id `dfn3-48k`, 48 kHz.
- The other ns models in `sdk/pulsefx-audio/models.json`: FastEnhancer Tiny and Base, GTCRN, DTLN, the DPDFNet ids, and UL-UNAS.
- Light ns models use execution `auto`. Heavy models use `worker`. `dfn3-48k` is heavy.

The three page modules are separate. `pulsefx_full.wasm` is an extra release asset (segmenter plus the audio ABI). The page still loads the three modules.

The converted Tract NNEF archives are committed in `samples/playground/weights/`. A normal checkout does not download ONNX and does not convert models. `./fetch-assets.sh` regenerates those archives from the upstream ONNX sources.

The sample page is `samples/playground/`. `./run.sh` serves it at http://localhost:8735/samples/playground/ . It calls `PulseFX.create`. Wasm is produced by `scripts/build-wasm.sh` or, once the public release exists, `scripts/fetch-release-wasm.sh`. The wasm bytes are not stored in git.

## Defaults

| | |
| --- | --- |
| Version | `1.0.0-rc.1` |
| Tract pin | v0.23.12 `0a2327ccc9747ff19729e57322647a4ad85d3044` |
| Video model | `rvm` family, fp16 when `shader-f16` is present or unknown, `rvm-fp32` when it is reported absent |
| Refine | On for RVM. Not a `create` argument |
| Hold | Not a public `create` option. Unsupported for RVM |
| R | `'auto'` |
| Blur | `'blur'` is the high preset, with background-only coverage weighting |
| Ingest | `'auto'`. `sdk/pulsefx/index.d.ts` lists `getStats().video.ingest` |
| Motion | Not a `create` option. `createVideoEffects` / `setOptions`, default `false` |
| Face landmarker | `fast` (192) through `PulseFX.create`. `accurate` (256) is `createVideoEffects({face: {landmarker}})` |
| `TRACT_DISABLE_WGPU_SUBGROUPS` | `false` |
| Audio | Off until `'denoise'` or `{model}`. `'denoise'` is `dfn3-48k` |
| Cooperative matrices | Off unless `cooperative: true` |
| Log level | `'warn'` when `create` is not passed `logLevel` |
| Voice gate | Not in this candidate |

## Browser

Video requires WebGPU, `OffscreenCanvas` in a worker, and `requestVideoFrameCallback`. WebGL 2 is not a supported video path.

Use Chrome or Edge with WebGPU.

## Licences

- SDK code: Apache-2.0 (`LICENSE`). Copyright 2026 Ckristian Zoli (`NOTICE`).
- Tract: MIT OR Apache-2.0. Third-party notices are in `NOTICE`.
- Model licences: `MODEL-LICENCES.md`. RVM weights are GPL-3.0 and are disclosed. The GPL-3.0 text sits next to the weight.
- Every model in the two manifests is part of this candidate. The converted NNEF archives are committed.

## WASM

From `SHA256SUMS` and `sdk/pulsefx-video/pkg/BUILD.json`.

| Module | Bytes | sha256 | Role |
| --- | --- | --- | --- |
| `pulsefx_audio.wasm` | 12894118 | `9361f87b8a9b121056fce612a588ece9c273d350834a448a2d28acb443f0e068` | Tract CPU runtime for noise suppression, including pulsed DeepFilterNet3 |
| `pulsefx_video_face.wasm` | 12893242 | `4ba8a703dde3cd6c8e8fc5a9f39570a1f13d2eefcf96bd24d2e117632691f694` | Tract CPU runtime for BlazeFace and the face landmarker |
| `pulsefx_video_bg.wasm` | 17080346 | `aaa351c3b6c00be0e1e356952c6cda265432c892c633bf1469b6d0e3f8c1d6d1` | Tract wgpu person segmenter |
| `pulsefx_full.wasm` | 18715682 | `a90f6d4d0c1ef76591ff49521fef7530352dccb4907bc319c7a8440918ffe57f` | Segmenter plus the audio ABI. Release asset. The page loads the three modules above |

Download URL, **available once published**:

`https://github.com/czoli1976/pulsefx-sdk/releases/download/v1.0.0-rc.1`

`scripts/fetch-release-wasm.sh` uses that URL when `PULSEFX_RELEASE_BASE` is unset. The script says the public repository may not exist yet.

## Coming later

- The voice gate. `vad` throws. It is not part of 1.0.0-rc.1.
- WebGL 2 for the video path (`ROADMAP.md`).

## TODOs

1. The sample page is not the Mission control HUD. There is no "I am a nerd" switch on this tree (`docs/getting-started.md`).
2. The public GitHub repository and the `v1.0.0-rc.1` release do not exist yet. The download URL is available once published.
