# PulseFX 1.0.0-rc.1

Draft notes for the release candidate on main `30bd7c865c076d39082e8e424704ac6f6c76f794`. This is not a stable 1.0.0 tag. The planned public repository is `github.com/czoli1976/pulsefx-sdk`, tag `v1.0.0-rc.1`. That repository is not created yet. Publish steps are in `RELEASE-CHECKLIST.md`. Do not create the repository or the tag from this branch.

PulseFX is proof of what [Sonos Tract](https://github.com/sonos/tract) can do on the web today, and a bench for noise suppression, background blur, and background replacement. Tract is the inference runtime. CPU wasm (audio and face) is Tract commit `f370faa13ba10cf586b66b51e437ff72de4a8388` (12 Dec 2026, 0.23.12-pre). `NOTICE` says core, nnef, and pulse are unchanged there. The GPU segmenter is local commit `5e7bd47d95a8801ee8980b65453e83b9cc77a936`: that base plus the device-loss rebind, applied by `patches/tract-rebind-3831.patch` in `scripts/build-wasm.sh`. That commit is not on GitHub. Ckristian Zoli is the copyright holder of this SDK (`NOTICE`, 2026) and a contributor to Tract. These notes do not claim specific Tract pull requests. Nothing in this repository is pushed to `sonos/tract`.

`package.json` is `"private": true`, version `1.0.0-rc.1`. The package is not published to npm. The code licence is Apache-2.0.

## What is in this candidate

`PulseFX.create(stream, options)` in `sdk/pulsefx/index.mjs`. One `MediaStream` in, one `MediaStream` out.

Video, on the Tract wgpu person segmenter (`pulsefx_video_bg.wasm`), through the PulseFX compositor:

- Person segmentation and matting. The default model is the `rvm` family (RVM MobileNetV3). fp16 `rvm` when `shader-f16` is present or cannot be read. `rvm-fp32` when the adapter reports that `shader-f16` is absent. `rvm-fp32` stays selectable as an exact id.
- Longpipe (`lp-*`, `precision: "f16-body"`) throws `<id> needs shader-f16, and this adapter does not have it` when `selectModel` is called with `shaderF16: false`. An unknown adapter (`shaderF16` omitted) still selects the id. `rvm` still falls back to `rvm-fp32` and does not throw.
- `selfie-multiclass` is selectable and is offered at every camera shape (`anyShape: true`). It is not the default.
- Background blur, a flat colour, a still image, or a video element the page plays. Blur averages background pixels (`1 - mask` coverage) and the vertical pass divides colour by that weight. A soft mask is biased toward the person by `0.035`. High blur is the `'blur'` preset.
- Hold of an uncertain mask is not a `PulseFX.create` option. It is not applied to RVM. Other models use the smooth step in `sdk/pulsefx-compositor/mask-hold.mjs`.
- Refine starts off for RVM (`features.maskRefinement` is `"off"`). There is no refine argument on `create`.
- Downsample ratio R is `'auto'`: `Math.min(512 / Math.max(width, height), 1)`. There is no public argument to pin R.
- Head-locked props load `pulsefx_video_face.wasm`. The detector is BlazeFace short-range. The default landmarker is `fast` (192 px input, 468 points, `face_landmark_192.nnef.tgz`). `accurate` is the 256 px landmarker (478 points, `face_landmarks.nnef.tgz`). `PulseFX.create` does not take `face`, so it uses `fast`. The 256 model's 10 iris points are not painted. See [Face models](api-reference.md#face-models).
- `motion` is not a `PulseFX.create` option. `createVideoEffects` and `setOptions` take it, default `false`.
- `ingest`: `'auto'` (default), `'videoframe'`, or `'canvas'`. `getStats().video.ingest` reports `{requested, effective, reason}`. `sdk/pulsefx/index.d.ts` names that object on the video stats.
- `tractKnobs`: declared `TRACT_*` overrides. `TRACT_DISABLE_WGPU_SUBGROUPS` (default `false`) replaces `TRACT_WGPU_SUBGROUPS`, which is no longer declared.
- After prepare, the worker calls `segmenter.warm_up` on a blank canvas when that export exists. `PulseFX.create` has no warmup option.
- Device loss on the background path is recovered, not fatal, when `segmenter.rebind` exists. A `'destroyed'` reason is ignored. The segmenter worker calls `segmenter.rebind()` when the tract device is lost. `pulsefx_video_bg.wasm` and `pulsefx_full.wasm` export `segmenter_rebind` and `segmenter_on_device_lost`. The worker rebuilds the mask and, when the compositor's device was lost, the PulseFX compositor on the new device, then posts `{device: 'rebound', message}`. A throw during recovery is still `{fatal: 'WebGPU device lost: …'}`. The face worker and the audio worker run Tract on CPU wasm and have no device-loss handler. Checked in headless Chrome on SwiftShader (software GPU) only, not on a real GPU (`sdk/pulsefx-video/device-loss.test.mjs`, `docs/api-reference.md`).

Audio, on `pulsefx_audio.wasm`:

- Noise suppression. The default is DeepFilterNet3, id `dfn3-48k`, 48 kHz.
- The other ns models in `sdk/pulsefx-audio/models.json`: FastEnhancer Tiny and Base, GTCRN, DTLN, the DPDFNet ids, and UL-UNAS.
- Light ns models use execution `auto`. Heavy models use `worker`. `dfn3-48k` is heavy.

The three page modules are separate. `pulsefx_full.wasm` is an extra release asset (segmenter plus the audio ABI). The page still loads the three modules.

The audio and face wasm are recorded as NNEF loaders. The segmenter still has an ONNX `create` and an RVM `create_rvm`, and `models.json` still names `.onnx` files for RVM, MediaPipe, MODNet, and Longpipe. `pp-humanseg-v2` and the DeepFilterNet3 graphs are `.nnef.tgz`.

The sample page is `samples/playground/`. `./run.sh` serves it at http://localhost:8735/samples/playground/ . It calls `createVideoEffects` and `createAudioEffects`, not `PulseFX.create`. Weights are fetched with `./fetch-assets.sh`. Wasm is produced by `scripts/build-wasm.sh` or, once the public release exists, `scripts/fetch-release-wasm.sh`. The wasm bytes are not stored in git.

## Defaults

| | |
| --- | --- |
| Version | `1.0.0-rc.1` |
| Tract pin | CPU wasm `f370faa13ba10cf586b66b51e437ff72de4a8388`. GPU segmenter `5e7bd47d95a8801ee8980b65453e83b9cc77a936` |
| Video model | `rvm` family, fp16 when `shader-f16` is present or unknown, `rvm-fp32` when it is reported absent |
| Refine | Off for RVM. Not a `create` argument |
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

`sdk/COMPATIBILITY.md` records a headless run on 13 Dec 2026 only. Chrome headless on SwiftShader had no `shader-f16`, resolved `rvm` to `rvm-fp32`, and was still `passthrough` with `sent` 0 after 90 seconds. The face NNEF archives and the noise-suppression weights were not in that tree, so those loads failed. Firefox headless had `navigator.gpu` and no adapter, so video effects did not start. Safari was not tested. Real-GPU runs and Safari are pending. No frame-time number from a real GPU is stated here.

## Licences

- SDK code: Apache-2.0 (`LICENSE`). Copyright 2026 Ckristian Zoli (`NOTICE`).
- Tract: MIT OR Apache-2.0. Third-party notices are in `NOTICE`.
- Model licences: `MODEL-LICENCES.md`. RVM weights are GPL-3.0 and are disclosed. The GPL-3.0 text sits next to the weight.
- Every model in the two manifests is part of this candidate. Large weights are fetched by `./fetch-assets.sh`. They are not all committed.

## WASM

From `SHA256SUMS` and `sdk/pulsefx-video/pkg/BUILD.json`.

| Module | Bytes | sha256 | Role |
| --- | --- | --- | --- |
| `pulsefx_audio.wasm` | 12816882 | `568e622b565bd611cb86b401e40d2d19d424e220af1645df562ed60831e0762d` | Tract CPU runtime for noise suppression, including pulsed DeepFilterNet3 |
| `pulsefx_video_face.wasm` | 12816006 | `e5bb7fdc349efa79ec321db29ea421ebd8d29f36f9f0140dd5df7f48cfd9a1b9` | Tract CPU runtime for BlazeFace and the face landmarker |
| `pulsefx_video_bg.wasm` | 16762890 | `150ff91a043e2f24b5a11bca59c5571e1c3ef285b6205a1c49f6340262817d73` | Tract wgpu person segmenter |
| `pulsefx_full.wasm` | 18404557 | `4ccf04e12a940784224276243a68b9372ba01e7cf21e20166b04baaef7db7b04` | Segmenter plus the audio ABI. Release asset. The page loads the three modules above |

Download URL, **available once published**:

`https://github.com/czoli1976/pulsefx-sdk/releases/download/v1.0.0-rc.1`

`scripts/fetch-release-wasm.sh` uses that URL when `PULSEFX_RELEASE_BASE` is unset. The script says the public repository may not exist yet.

## Coming later

- The voice gate. `vad` throws. It is not part of 1.0.0-rc.1.
- WebGL 2 for the video path (`ROADMAP.md`).
- Safari, and a real-GPU confirmation of this candidate (`sdk/COMPATIBILITY.md`).

## TODOs

1. The sample page is not the Mission control HUD. There is no "I am a nerd" switch on this tree (`docs/getting-started.md`).
2. The public GitHub repository and the `v1.0.0-rc.1` release do not exist yet. The download URL is available once published.
