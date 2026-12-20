# Model and weight licences

Compiled from `site/docs/models.html`, `sdk/pulsefx-audio/models.json` (`licence` fields), `samples/playground/weights/face/PROVENANCE.md`, `FETCH.json`, and `sdk/pulsefx-audio/NOTICE-THIRD-PARTY.md`. Where a licence is not written down in those sources, this file says **not stated**. Nothing here is a new legal opinion.

RVM (the default video model) is **GPL-3.0**. That is disclosed. It is not treated as a reason to drop the model.

The catalogues list every model this release ships. That set is a showcase of the SDK and of Tract inference on WebGPU and wasm. An application can edit `sdk/fx-inference/models.json` and `sdk/pulsefx-audio/models.json` and keep only the models it uses. Licences below still apply to every model that stays in the catalogue.

## Video segmentation

Served from `samples/playground/weights/` (URL `/pulsefx-video/models/…`) as committed Tract NNEF archives. Selection rules are in `sdk/pulsefx-video/README.md`. Default id is `rvm` (fp16). `rvm-fp32` stays in the list. Refine (smooth mask edges) starts off for RVM. Hold is hidden for RVM.

| id | source | licence | notes |
| --- | --- | --- | --- |
| `mediapipe`, `mediapipe-landscape` | Hugging Face `onnx-community` (see `FETCH.json`) | Apache-2.0 | Local NNEF archives. sha256 is in the segmenter manifest. |
| `selfie-multiclass` | MediaPipe image segmenter `selfie_multiclass_256x256` float32, converted to ONNX | Apache-2.0 | Person mask is one minus the background class. The TFLite file is not committed. RVM fp16 stays the default. |
| `pp-humanseg-v2` | PaddleSeg, file from tract-test-assets (see `FETCH.json`) | Apache-2.0 | Local file. |
| `modnet` | yakhyo/modnet `modnet_webcam.onnx` | Apache-2.0 | Local file after fetch. |
| `lp-xs`, `lp-small`, `lp-medium`, `lp-large`, `lp-xl` | Hugging Face `Longpipe/longpipe` | MIT | f16 body. Needs `shader-f16`. |
| `rvm` (default) | RobustVideoMatting v1.0.0, fp16 graph derived from the official fp32 file | **GPL-3.0** | Local file. The GPL-3.0 text is `samples/playground/weights/rvm-LICENSE-GPL-3.0.txt`, next to the weight. Refine starts off. Hold unsupported. |
| `rvm-fp32` | same project, fp32 ONNX (see `FETCH.json`) | **GPL-3.0** | Used when `shader-f16` is missing. |

`performance` on these entries is null until measured on named hardware.

## Face (props)

Loaded only when props are on. Google MediaPipe, Apache-2.0, Copyright Google LLC, except the legacy 192 px file noted below. Details and checksums: `samples/playground/weights/face/PROVENANCE.md`.

| file | licence | notes |
| --- | --- | --- |
| `blaze_face_short_range.onnx` | Apache-2.0 | Converted from the public TFLite file. |
| `face_landmarks.onnx` | Apache-2.0 | From the face landmarker task. The page loads the NNEF archive `face_landmarks.nnef.tgz` that `scripts/convert-models.sh` writes from it. |
| `face_landmark_192.onnx` | Apache-2.0 for MediaPipe as a project. **The model card for this legacy file was not re-read.** | 192 px, 468 points. Default landmarker. |
| `canonical_face_model.obj` | Apache-2.0 | MediaPipe canonical face mesh. |

## Audio noise suppression

`licence` text below is the field in `sdk/pulsefx-audio/models.json`. Default is `dfn3-48k` (DeepFilterNet3). Light models use execution `auto`. Heavy models use `worker`. The voice gate is not in this release, so Silero and Energy VAD are not shipped as models.

| id | licence | notes |
| --- | --- | --- |
| `fastenhancer-t-48k`, `fastenhancer-b-48k` | Code MIT (aask1357/fastenhancer). **Weights licence not stated.** 48 kHz training data includes CC BY-NC material. Owner accepted this on 28 Nov 2026. | ONNX from the upstream release. See `FETCH.json`. |
| `gtcrn-16k` | MIT (Xiaobin-Rong/gtcrn, code and weights in that repo) | |
| `dtln-16k` | MIT (breizhn/DTLN) | Two ONNX files. |
| `dpdfnet-baseline-16k`, `dpdfnet2-16k`, `dpdfnet4-16k`, `dpdfnet8-16k`, `dpdfnet2-48k-hr`, `dpdfnet8-48k-hr`, `dpdfnet2-8k`, `dpdfnet8-8k` | Apache-2.0 (Ceva-IP/DPDFNet, code and weights; Hub tag `license: apache-2.0`) | **Training-data provenance (DNS4, MLS, DPCRN-cleaned speech) is not stated on the model card and has not been legally reviewed.** The paper is CC BY-NC-ND and covers the text only. |
| `ulunas-16k` | MIT (Xiaobin-Rong/ul-unas, code and the ONNX export in the repo) | |
| `dfn3-48k` (default) | MIT OR Apache-2.0 (Rikorose/DeepFilterNet, code and weights) | Three ONNX graphs inside `DeepFilterNet3_onnx.tar.gz`. Runs on `pulsefx_audio.wasm` (`fx_load_pulsed`). |

## Voice activity

Not selectable in 1.0.0-rc.1. `models.json` has no enabled `type: "vad"` entry, and `PulseFX.create` rejects a `vad` option. `samples/playground/weights/audio/silero_vad_16k_op15_sr16k.onnx` stays in the tree: on 3 Dec 2026 the owner decided that every model weight ships with this release, with none excluded. The file is unused by the 1.0.0-rc.1 API.

## Sample media (not model weights)

| asset | licence | notes |
| --- | --- | --- |
| `samples/playground/audio-samples/noisy-speech-48k.wav` | Speech: LibriVox, public domain. Noise: synthetic plus freesound #573577, CC0, via the DeepFilterNet assets README. | The only clip listed in `samples.json`. |
| VCTK and hard-cases mixes | Described in `samples/playground/audio-samples/README.md` and `PROVENANCE.md` (CC BY 4.0, public domain, CC BY-SA 3.0, CC BY 3.0, CC0). | **Not in the tree and not in `FETCH.json`.** Rebuild locally if you need them. They are not listed in `samples.json`. |
| Background and call videos named with Pexels ids | Pexels licence. Author not recorded in this tree. | Large files are fetched by `fetch-assets.sh` when a verified URL is in `FETCH.json`. |

## Weights that ship

On 3 December 2026 the owner decided that every model weight ships with this release, including FastEnhancer, UL-UNAS and DPDFNet. None of those weights are excluded, gated, or flagged in the package. The notes below are the licence facts, not a proposal to drop a file.

### FastEnhancer

The committed files are `fastenhancer_t_spec_48k.nnef.tgz` and `fastenhancer_b_spec_48k.nnef.tgz`, converted from the ONNX releases (`fastenhancer_t_spec.onnx` 144,919 bytes and `fastenhancer_b_spec.onnx` 444,150 bytes). `models.json` records: code is MIT (aask1357/fastenhancer); the weights licence is not stated on the upstream release; the 48 kHz training data includes CC BY-NC material. The owner accepted that on 28 Nov 2026 and, on 3 Dec 2026, decided the files stay in the public tree. This file is not a new legal opinion.

### UL-UNAS

The committed file is `ulunas_stream_simple.nnef.tgz`, converted from `ulunas_stream_simple.onnx` (788,967 bytes). `models.json` records MIT for the Xiaobin-Rong/ul-unas code and the ONNX export in that repository. The paper is IEEE TASLP 2026 (arXiv 2503.00340). No separate weight-licence review, beyond that manifest line, is written down here. The file stays, by the 3 Dec 2026 decision.

### DPDFNet

The committed files are the Tract NNEF archives. `./fetch-assets.sh` still downloads the ONNX graphs from the Ceva-IP/DPDFNet card, which says Apache-2.0 for code and weights, and those ONNX files are not committed. Training-data provenance (DNS4, MLS, DPCRN-cleaned speech) is not stated on the model card and has not been legally reviewed. The paper is CC BY-NC-ND and covers the text only. The weights still ship when a release is fetched or built, by the 3 Dec 2026 decision.

## Never shipped

`vonage_selfie_segmenter.tflite`, `woman_on_video_call.mp4`, and `wipe.webm` are not in this tree and are not in `FETCH.json`.
