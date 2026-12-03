# PulseFX 1.0.0

Draft release notes, from `CHANGELOG.md`, `README.md`, `MODEL-LICENCES.md`, `NOTICE`, `sdk/pulsefx/index.mjs`, and the model manifests. Where a figure is not known, this file says TODO instead of copying a number from an older build.

PulseFX 1.0.0 is a source release: proof of what an engine like [Sonos Tract](https://github.com/sonos/tract) can do on the web today, and a bench where a developer can try several models for noise suppression, background blur, and background replacement. Tract is the inference runtime. ONNX and NNEF are file formats Tract loads. They are not a second engine.

Ckristian Zoli is the copyright holder of this SDK (`NOTICE`, 2026) and a contributor to Tract. These notes do not claim specific Tract pull requests. The SDK does not push to `sonos/tract`.

`package.json` is `"private": true`, version `1.0.0`. The package is not published to npm.

## What is in 1.0.0

One entry point, `PulseFX.create(stream, options)`, in `sdk/pulsefx/index.mjs`. One `MediaStream` in, one `MediaStream` out. `getUserMedia` and the call SDK stay in the page.

Video, on Tract's wgpu person segmenter (`pulsefx_video_bg.wasm`):

- Person segmentation and matting. The default model is the `rvm` family (RVM MobileNetV3).
- Background blur, a flat colour, a still image, or a video element the page plays.
- Head-locked props, including built-ins and `fx-props/1` packs. Props load the Tract CPU face runtime (`pulsefx_video_face.wasm`).
- `rvm-fp32` stays in the model list.

Audio, on Tract's CPU runtime (`pulsefx_audio.wasm`):

- Noise suppression. The default is DeepFilterNet3, id `dfn3-48k`.
- The other ns models in `sdk/pulsefx-audio/models.json`: FastEnhancer Tiny and Base, GTCRN, DTLN, DPDFNet (the ids in that file), and UL-UNAS.

The three wasm modules are separate. The segmenter links Tract with wgpu. The face and audio builds are a C ABI, and the audio build links tract-pulse. `NOTICE` records the Tract commit this tree was built from: `b8b67bf1da22ae92dbdd20b3faf3ad8a81717305` (3 Dec 2026, `0.23.12-pre`).

The sample page is `samples/playground/`. `./run.sh` serves it. Weights are fetched with `./fetch-assets.sh`. The wasm files are produced by `scripts/build-wasm.sh` or `scripts/fetch-release-wasm.sh`. They are not stored in git.

Call-site and prop-pack rules for an assistant: `sdk/pulsefx/LLM.md`. The typed surface: `sdk/pulsefx/index.d.ts`. A walkthrough: [getting-started.md](getting-started.md). The option and stats list: [api-reference.md](api-reference.md).

## Defaults

| | |
| --- | --- |
| Video model | `rvm` (family). fp16 graph `rvm` when the adapter has `shader-f16`, or when that feature cannot be read. `rvm-fp32` when the adapter reports no `shader-f16`. |
| Refine (smooth mask edges) | Off for RVM. Both RVM entries set `features.maskRefinement` to `"off"`. `PulseFX.create` has no refine argument. |
| Hold uncertain mask | Unsupported for RVM (`features.holdUncertain` is `"unsupported"`). It is not applied. |
| Downsample ratio R | `'auto'`. For RVM that is `Math.min(512 / Math.max(width, height), 1)` in `sdk/fx-inference/models.mjs`. There is no public argument to pin R. |
| Blur | `'blur'` is the high preset (8× shrink). |
| Audio | Off until `audio: 'denoise'` or `audio: {model}`. `'denoise'` is `dfn3-48k` (DeepFilterNet3). |
| Execution | The manifest field. Light ns models are `"auto"`. Heavy ns models are `"worker"`. `dfn3-48k` is heavy and uses `"worker"`. |
| Cooperative matrices | Off unless `cooperative: true` (or `subgroupMatrices: true`). If the adapter cannot do it, the normal kernels run and `create` does not throw. |
| Log level | The SDK logger defaults to `'warn'` when `create` is not passed `logLevel`. |
| Voice gate | Not in this release. `vad` throws. |

## Known limitations

- Video requires WebGPU (`navigator.gpu`), `OffscreenCanvas` in a worker, and `requestVideoFrameCallback`. `PulseFX.support()` returns the failing check as a string, and a video effect throws that string.
- WebGL 2 is not a supported video path in 1.0.0. `ROADMAP.md` lists it as future work. `PulseFX.create` does not use the WebGL 2 probe in `sdk/pulsefx-core/backend-picker.mjs`.
- The voice gate is not in this release. Earshot is not a selectable model. `sdk/pulsefx-audio/models.json` has no `"type": "vad"` entry. `PulseFX.create` throws `Error: The voice gate is not in this release.` if `vad` is passed. `MODEL-LICENCES.md` says Silero, Energy VAD, and Earshot are not shipped as models.
- `setBackground('none')` does not remove a background that is already showing.
- Firefox and Safari have not been walked end to end for this release (README). Notes that do exist are in `sdk/COMPATIBILITY.md`.
- This release does not deploy. `vercel.json` is present; the README says this release does not deploy.

**TODO:** `NOTICE` still has an Earshot section, and `sdk/pulsefx-audio/pulsefx-audio-worker.mjs` still contains an Earshot branch. Another change on `release/pulsefx-1.0.0` is removing that code. This document does not edit it. Confirm those mentions are gone before treating the tree as cleaned. The public API already rejects the feature.

## Licences

- This SDK's code is Apache-2.0 (`LICENSE`). Copyright 2026 Ckristian Zoli (`NOTICE`).
- Tract is MIT OR Apache-2.0. Third-party code and artwork that ship in the tree are listed in `NOTICE`, including the vendored GPU segmenter (MIT OR Apache-2.0) and the Tract logo prop.
- Model and weight licences are in `MODEL-LICENCES.md`. They are not all Apache-2.0.
- RVM weights, the default video model, are GPL-3.0. That is disclosed. The model stays in the list.
- Every model in `sdk/fx-inference/models.json` and every ns model in `sdk/pulsefx-audio/models.json` is part of this release. Large weight files are fetched by `./fetch-assets.sh`. They are not all committed. The README names the exceptions that are already in the tree.
- Mezon-NS weights are not in the tree, not in `FETCH.json`, and not served.

FastEnhancer's weights licence is not stated (48 kHz training data includes CC BY-NC; the owner accepted that on 28 Nov 2026). DPDFNet's training-data provenance has not been legally reviewed. The legacy `face_landmark_192` model card was not re-read. Those three sentences are the status in `MODEL-LICENCES.md`, not a new opinion.

## WASM

| Module | Role |
| --- | --- |
| `pulsefx_audio.wasm` | Tract CPU runtime for noise suppression, including pulsed DeepFilterNet3 |
| `pulsefx_video_bg.wasm` | Tract wgpu person segmenter. Loaded through `pulsefx_video.js` |
| `pulsefx_video_face.wasm` | Tract CPU runtime for BlazeFace and the face landmarker |

**TODO:** byte sizes and sha256 of the final NNEF-only wasm build. Leave this table without numbers until that build is measured (`wc -c` and `sha256sum` on the artifacts). The README's current table is a different build: its segmenter note says ONNX remains for RVM.

**TODO:** exact-match status of the RVM NNEF export, pending the overnight check. In this tree `sdk/fx-inference/models.json` still names `rvm_mobilenetv3_fp16.onnx` and `rvm_mobilenetv3_fp32.onnx`.

## TODOs left in the 1.0.0 docs

1. Final NNEF-only wasm sizes and hashes (`docs/api-reference.md`, this file).
2. RVM NNEF export exact-match, overnight check (this file, `docs/api-reference.md`).
3. Public GitHub release URL used by `scripts/fetch-release-wasm.sh` (`docs/getting-started.md`). The script says that repository may not exist yet. README says to confirm the account name.
4. Earshot mentions still present in `NOTICE` and the audio worker while removal lands on `release/pulsefx-1.0.0` (this file).
5. Colour strings other than `#RRGGBB` (`docs/api-reference.md`, `docs/getting-started.md`).
6. Error string when a Longpipe model starts without `shader-f16` (`docs/api-reference.md`).
7. Nested keys of `getStats().audio.model` and `getStats().audio.vad` beyond the fields named in the API reference.
8. Playground demo spec not yet in the page (`docs/getting-started.md`): the name Mission control, the simple default view, the "I am a nerd" toggle, nerd-mode placement of the `setModel` pickers, whether the audio model list is one of those pickers, showing the "raw source" element during warm-up, and a frame-budget detail view opened from the simple view. The current float's four cards are not listed in the spec.
