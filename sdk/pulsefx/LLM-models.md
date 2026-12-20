# PulseFX models for an LLM

Read `sdk/pulsefx/LLM.md` first. Do not invent a model id. Do not add or remove a model at runtime. There is no `addModel`.

The shipped catalogues list every model in this release. That set is a showcase of the SDK and of Tract inference on WebGPU and wasm. An application can edit the JSON and keep only the models it uses. Keep the wasm hash fields.

## Video

Catalogue: `sdk/fx-inference/models.json`.

`model` is an id or a family: `rvm`, `lp`, `mediapipe`. Exactly one entry has `"default": true` (`rvm`). `PulseFX.create` asks for `rvm` when `model` is omitted. If `rvm` is removed from the catalogue, pass `model` explicitly.

| Id | Name |
| --- | --- |
| `rvm` | RVM MobileNetV3 fp16. Default. |
| `rvm-fp32` | RVM MobileNetV3 fp32. |
| `mediapipe` | MediaPipe 256 × 256. |
| `mediapipe-landscape` | MediaPipe 256 × 144. |
| `selfie-multiclass` | MediaPipe multiclass 256 × 256. |
| `pp-humanseg-v2` | PP-HumanSegV2 256 × 144. |
| `modnet` | MODNet 512 × 288. |
| `lp-xs` | Longpipe xs 384 × 240. |
| `lp-small` | Longpipe small 384 × 224. |
| `lp-medium` | Longpipe medium 512 × 320. |
| `lp-large` | Longpipe large 640 × 400. |
| `lp-xl` | Longpipe xl 1280 × 768. |

Longpipe ids and the `lp` family need `shader-f16`. A model that does not fit the camera size is rejected.

RVM defaults: refine off, hold unsupported. Other models start with refine on.

Weights are Tract NNEF archives in `samples/playground/weights/`. Face archives are under `samples/playground/weights/face/` and are outside the video catalogue.

## Audio

Catalogue: `sdk/pulsefx-audio/models.json`. Use only entries with `"type": "ns"`. There is no `"type": "vad"` entry.

`audio: 'denoise'` uses the entry marked `"default": true` (`dfn3-48k`). `listAudioModels({type: 'ns'})` from `/pulsefx-audio/index.mjs` returns the catalogue.

| Id | Name |
| --- | --- |
| `dfn3-48k` | DeepFilterNet3 48 kHz. Default. |
| `fastenhancer-t-48k` | FastEnhancer Tiny 48 kHz. |
| `fastenhancer-b-48k` | FastEnhancer Base 48 kHz. |
| `gtcrn-16k` | GTCRN 16 kHz. |
| `dtln-16k` | DTLN 16 kHz. |
| `ulunas-16k` | UL-UNAS 16 kHz. |
| `dpdfnet-baseline-16k` | DPDFNet baseline 16 kHz. |
| `dpdfnet2-16k` | DPDFNet-2 16 kHz. |
| `dpdfnet4-16k` | DPDFNet-4 16 kHz. |
| `dpdfnet8-16k` | DPDFNet-8 16 kHz. |
| `dpdfnet2-48k-hr` | DPDFNet-2 48 kHz HR. |
| `dpdfnet8-48k-hr` | DPDFNet-8 48 kHz HR. |
| `dpdfnet2-8k` | DPDFNet-2 8 kHz. |
| `dpdfnet8-8k` | DPDFNet-8 8 kHz. |

The AudioContext must be 48000 Hz. Noise suppression runs on WASM.

## Face

Props use BlazeFace short-range plus a landmarker, on Tract wasm CPU.

| Kind | Input | Points |
| --- | --- | --- |
| `fast` | 192 | 468. Default. |
| `accurate` | 256 | 478. |

Pass `face: {landmarker: 'accurate'}` to `PulseFX.create`, or call `fx.video.setFaceModel('accurate')`. Any other landmarker name throws.

## Licences

SDK code is Apache-2.0. Model licences are in `MODEL-LICENCES.md`. RVM weights are GPL-3.0.
