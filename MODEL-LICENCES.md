# Model and weight licences

Compiled from `site/docs/models.html`, `sdk/pulsefx-audio/models.json` (`licence` fields), `samples/playground/weights/face/PROVENANCE.md`, `FETCH.json`, and `sdk/pulsefx-audio/NOTICE-THIRD-PARTY.md`. Where a licence is not written down in those sources, this file says **not stated**. Nothing here is a new legal opinion.

RVM (the default video model) is **GPL-3.0**. That is disclosed. It is not treated as a reason to drop the model.

## Video segmentation

Served from `samples/playground/weights/` (URL `/pulsefx-video/models/…`) or fetched on first use. Selection rules are in `sdk/pulsefx-video/README.md`. Default id is `rvm` (fp16). `rvm-fp32` stays in the list. Refine (smooth mask edges) defaults off. Hold is hidden for RVM.

| id | source | licence | notes |
| --- | --- | --- | --- |
| `mediapipe`, `mediapipe-landscape` | Hugging Face `onnx-community` (see `FETCH.json`) | Apache-2.0 | No sha256 in the segmenter manifest for these two. |
| `pp-humanseg-v2` | PaddleSeg, file from tract-test-assets (see `FETCH.json`) | Apache-2.0 | Local file. |
| `modnet` | yakhyo/modnet `modnet_webcam.onnx` | Apache-2.0 | Local file after fetch. |
| `lp-xs`, `lp-small`, `lp-medium`, `lp-large`, `lp-xl` | Hugging Face `Longpipe/longpipe` | MIT | f16 body. Needs `shader-f16`. |
| `rvm` (default) | RobustVideoMatting v1.0.0, fp16 graph derived from the official fp32 file | **GPL-3.0** | Local file. Refine starts off. Hold unsupported. |
| `rvm-fp32` | same project, fp32 ONNX (see `FETCH.json`) | **GPL-3.0** | Used when `shader-f16` is missing. |

`performance` on these entries is null until measured on named hardware.

## Face (props)

Loaded only when props are on. Google MediaPipe, Apache-2.0, Copyright Google LLC, except the legacy 192 px file noted below. Details and checksums: `samples/playground/weights/face/PROVENANCE.md`.

| file | licence | notes |
| --- | --- | --- |
| `blaze_face_short_range.onnx` | Apache-2.0 | Converted from the public TFLite file. |
| `face_landmarks.onnx` | Apache-2.0 | From the face landmarker task. |
| `face_landmark_192.onnx` | Apache-2.0 for MediaPipe as a project. **The model card for this legacy file was not re-read.** | 192 px, 468 points. Default landmarker. |
| `canonical_face_model.obj` | Apache-2.0 | MediaPipe canonical face mesh. |

## Audio noise suppression

`licence` text below is the field in `sdk/pulsefx-audio/models.json`. Default is `fastenhancer-t-48k`. Light models use execution `auto`. Heavy models use `worker`.

| id | licence | notes |
| --- | --- | --- |
| `fastenhancer-t-48k` (default), `fastenhancer-b-48k` | Code MIT (aask1357/fastenhancer). **Weights licence not stated.** 48 kHz training data includes CC BY-NC material. Owner accepted this on 28 Nov 2026. | ONNX from the upstream release. See `FETCH.json`. |
| `gtcrn-16k` | MIT (Xiaobin-Rong/gtcrn, code and weights in that repo) | |
| `dtln-16k` | MIT (breizhn/DTLN) | Two ONNX files. |
| `dpdfnet-baseline-16k`, `dpdfnet2-16k`, `dpdfnet4-16k`, `dpdfnet8-16k`, `dpdfnet2-48k-hr`, `dpdfnet8-48k-hr`, `dpdfnet2-8k`, `dpdfnet8-8k` | Apache-2.0 (Ceva-IP/DPDFNet, code and weights; Hub tag `license: apache-2.0`) | **Training-data provenance (DNS4, MLS, DPCRN-cleaned speech) is not stated on the model card and has not been legally reviewed.** The paper is CC BY-NC-ND and covers the text only. |
| `ulunas-16k` | MIT (Xiaobin-Rong/ul-unas, code and the ONNX export in the repo) | |
| `dfn3-48k` | MIT OR Apache-2.0 (Rikorose/DeepFilterNet, code and weights) | Three ONNX graphs inside `DeepFilterNet3_onnx.tar.gz`. Runs on `pulsefx_audio.wasm` (`fx_load_pulsed`). |

## Voice activity

| id | licence | notes |
| --- | --- | --- |
| `silero-v6.3-16k` | MIT (snakers4/silero-vad, Silero Team) | `sr` input folded to 16000. Weights unchanged. |
| `silero-v6.3-16k-adaptive` | Same MIT weights. Gate logic is this repository's, design after go-mediatoolkit (MIT). | No second copy of the weights. |
| `energy-adaptive-16k` | No model. Design MIT (go-mediatoolkit). Code is this repository's. | Tones and music can open the gate. |
| `earshot-v2` | MIT OR Apache-2.0 (pykeio/earshot 2.0.0) | Own wasm: `sdk/pulsefx-audio/fx_earshot.wasm`. Not a Tract model. |

## Sample media (not model weights)

| asset | licence | notes |
| --- | --- | --- |
| `samples/playground/audio-samples/noisy-speech-48k.wav` | Speech: LibriVox, public domain. Noise: synthetic plus freesound #573577, CC0, via the DeepFilterNet assets README. | The only clip listed in `samples.json`. |
| VCTK and hard-cases mixes | Described in `samples/playground/audio-samples/README.md` and `PROVENANCE.md` (CC BY 4.0, public domain, CC BY-SA 3.0, CC BY 3.0, CC0). | **Not in the tree and not in `FETCH.json`.** Rebuild locally if you need them. They are not listed in `samples.json`. |
| Background and call videos named with Pexels ids | Pexels licence. Author not recorded in this tree. | Large files are fetched by `fetch-assets.sh` when a verified URL is in `FETCH.json`. |

## Never shipped

Mezon-NS weights are not in this tree, are not in `FETCH.json`, and are refused by `samples/playground/serve.py` (any path containing `mezon`, and `weights/local-only/`).
