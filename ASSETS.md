# Assets

Model weights, background videos, and audio samples are excluded from this repo. Fetch the ones with a verified public source, and provide the rest separately.

## How to fetch verified public files

```sh
bash fetch-assets.sh
```

The script reads [FETCH.json](FETCH.json), downloads each URL with curl, and checks size and sha256. Entries that share a `member` field are taken from one official archive (DeepFilterNet3), which is downloaded once. Files already present with the expected hash are skipped.

`FETCH.json` reuses the previously verified `/workspace/fx-preview/FETCH.json` list, plus further URLs that were curl-verified against the handoff files on 30 Nov 2026 (Europe/London).

A public URL is listed here only when a curl of that URL produced the same sha256 as the file in `~/fx-sdk-handoff`. Official-looking URLs that did not match are not listed as fetchable.

## Verified public sources (fetched by `fetch-assets.sh`)

Destination paths are relative to the repo root.

### Video models

| Path | Size | Source |
| --- | ---: | --- |
| `prototype/weights/rvm_mobilenetv3_fp32.onnx` | 14,975,696 | [RobustVideoMatting v1.0.0](https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx) |
| `prototype/weights/modnet_webcam.onnx` | 25,969,398 | [yakhyo/modnet weights](https://github.com/yakhyo/modnet/releases/download/weights/modnet_webcam.onnx) |
| `prototype/weights/lp_xs.onnx` | 3,613,647 | [Longpipe xs](https://huggingface.co/Longpipe/longpipe/resolve/521aefefe13e238aeb8bab0916e6dfe2456bbdd1/onnx/xs/matting_landscape.onnx) |
| `prototype/weights/lp_small.onnx` | 3,613,647 | [Longpipe small](https://huggingface.co/Longpipe/longpipe/resolve/521aefefe13e238aeb8bab0916e6dfe2456bbdd1/onnx/small/matting_landscape.onnx) |
| `prototype/weights/lp_medium.onnx` | 12,959,999 | [Longpipe medium](https://huggingface.co/Longpipe/longpipe/resolve/521aefefe13e238aeb8bab0916e6dfe2456bbdd1/onnx/medium/matting_landscape.onnx) |
| `prototype/weights/lp_large.onnx` | 14,209,298 | [Longpipe large](https://huggingface.co/Longpipe/longpipe/resolve/521aefefe13e238aeb8bab0916e6dfe2456bbdd1/onnx/large/matting_landscape.onnx) |
| `prototype/weights/lp_xl.onnx` | 29,198,204 | [Longpipe xl](https://huggingface.co/Longpipe/longpipe/resolve/521aefefe13e238aeb8bab0916e6dfe2456bbdd1/onnx/xl/matting_landscape.onnx) |
| `prototype/weights/mediapipe_selfie_256.onnx` | 462,352 | [onnx-community mediapipe_selfie_segmentation](https://huggingface.co/onnx-community/mediapipe_selfie_segmentation/resolve/be49485c8e027524be38591817fc5cd31bd9d00e/onnx/model.onnx) |
| `prototype/weights/mediapipe_selfie_landscape.onnx` | 462,338 | [onnx-community mediapipe_selfie_segmentation_landscape](https://huggingface.co/onnx-community/mediapipe_selfie_segmentation_landscape/resolve/2497d5bec26c626c7b3c4edc6e1fefc21b64f6c3/onnx/model.onnx) |

### Audio models

| Path | Size | Source |
| --- | ---: | --- |
| `prototype/weights/audio/dtln_model_1.onnx` | 1,458,237 | [breizhn/DTLN model_1](https://raw.githubusercontent.com/breizhn/DTLN/1de1f15a8b5b7e1c44905618ff2ef70ca8277fbc/pretrained_model/model_1.onnx) |
| `prototype/weights/audio/dtln_model_2.onnx` | 2,510,010 | [breizhn/DTLN model_2](https://raw.githubusercontent.com/breizhn/DTLN/1de1f15a8b5b7e1c44905618ff2ef70ca8277fbc/pretrained_model/model_2.onnx) |
| `prototype/weights/audio/baseline.onnx` | 8,722,707 | [Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/baseline.onnx) |
| `prototype/weights/audio/dpdfnet2.onnx` | 10,178,747 | [Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/dpdfnet2.onnx) |
| `prototype/weights/audio/dpdfnet4.onnx` | 11,633,337 | [Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/dpdfnet4.onnx) |
| `prototype/weights/audio/dpdfnet8.onnx` | 14,542,517 | [Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/dpdfnet8.onnx) |
| `prototype/weights/audio/dpdfnet2_48khz_hr.onnx` | 10,493,337 | [Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/dpdfnet2_48khz_hr.onnx) |
| `prototype/weights/audio/dpdfnet8_48khz_hr.onnx` | 14,857,107 | [Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/dpdfnet8_48khz_hr.onnx) |
| `prototype/weights/audio/dpdfnet2_8khz.onnx` | 10,188,357 | [Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/dpdfnet2_8khz.onnx) |
| `prototype/weights/audio/dpdfnet8_8khz.onnx` | 14,552,127 | [Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/dpdfnet8_8khz.onnx) |
| `prototype/weights/audio/fastenhancer_t_spec_48k.onnx` | 144,919 | [aask1357/fastenhancer Tiny](https://github.com/aask1357/fastenhancer/releases/download/onnx-48khz-v1/fastenhancer_t_spec.onnx) |
| `prototype/weights/audio/fastenhancer_b_spec_48k.onnx` | 444,150 | [aask1357/fastenhancer Base](https://github.com/aask1357/fastenhancer/releases/download/onnx-48khz-v1/fastenhancer_b_spec.onnx) |
| `prototype/weights/audio/gtcrn_simple.onnx` | 535,190 | [Xiaobin-Rong/gtcrn](https://raw.githubusercontent.com/Xiaobin-Rong/gtcrn/502ebfab64da7c4a9af78dcb9c6ceef1ebb01c73/stream/onnx_models/gtcrn_simple.onnx) |
| `prototype/weights/audio/ulunas_stream_simple.onnx` | 788,967 | [Xiaobin-Rong/ul-unas](https://raw.githubusercontent.com/Xiaobin-Rong/ul-unas/00f7c700da43d38347f30a6ccebd86fcbc798e07/ulunas_onnx/onnx_models/ulunas_stream_simple.onnx) |
| `prototype/weights/audio/dfn3_enc.onnx` | 1,954,042 | Member `tmp/export/enc.onnx` of [DeepFilterNet3_onnx.tar.gz](https://github.com/Rikorose/DeepFilterNet/raw/7b14b895fe7fc42cab72b4a4c1e49c982bd6404b/models/DeepFilterNet3_onnx.tar.gz) |
| `prototype/weights/audio/dfn3_erb_dec.onnx` | 3,292,397 | Member `tmp/export/erb_dec.onnx` of the same tarball |
| `prototype/weights/audio/dfn3_df_dec.onnx` | 3,340,803 | Member `tmp/export/df_dec.onnx` of the same tarball |

`prototype/weights/audio/dfn3_config.ini` is already in the tree (it matched `tmp/export/config.ini` in that tarball). FastEnhancer code is MIT; the weights licence is not stated, and the 48 kHz training data includes CC BY-NC material.

### Sample / background video

| Path | Size | Source |
| --- | ---: | --- |
| `prototype/backgrounds/video/19705424-hd_1280_720_24fps.mp4` | 41,695,982 | [Pexels 19705424](https://videos.pexels.com/video-files/19705424/19705424-hd_1280_720_24fps.mp4) |
| `sdk/public/samples/sample-call-720p.mp4` | 2,600,583 | [Pexels 8136032](https://videos.pexels.com/video-files/8136032/8136032-hd_1280_720_50fps.mp4) |
| `sdk/public/samples/sample-call-720p-hard.mp4` | 3,431,027 | [Pexels 8135877](https://videos.pexels.com/video-files/8135877/8135877-hd_1280_720_50fps.mp4) |

Still background JPEGs (`prototype/backgrounds/*.jpg`) are already in the tree. `canonical_face_model.obj` is also in the tree; its bytes match [MediaPipe's canonical face mesh](https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/modules/face_geometry/data/canonical_face_model.obj).

## Provide separately

These files exist in `~/fx-sdk-handoff` but have no public URL that curl-verified to the same sha256. Copy them in by hand if you need the corresponding feature.

### Weights

| Path | Why it is not fetched |
| --- | --- |
| `prototype/weights/rvm_mobilenetv3_fp16.onnx` | The official [RobustVideoMatting v1.0.0 fp16 release](https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp16.onnx) was downloaded and did **not** match (local 7,503,609 bytes / `84c01698359a946d2167152f378d27e59eaebc86666190ffd9b5642aba7e4e98`; official 7,503,483 bytes / `6a0d5ce6cc17702613be548559879b4521ed424cfe14ddc48d1acaa44d616f64`). The default model in this playground is RVM fp32, which does fetch. |
| `prototype/weights/pp_humanseg_v2.onnx` | Manifest points at a local path only (`source` is the PaddleSeg repo, not a byte-identical file URL). |
| `prototype/weights/face/blaze_face_short_range.onnx` | Converted from MediaPipe TFLite (tf2onnx); not identical to the public `.tflite`. See `prototype/weights/face/PROVENANCE.md`. |
| `prototype/weights/face/face_landmarks.onnx` | Same: converted from the MediaPipe face landmarker task. |
| `prototype/weights/face/face_landmark_192.onnx` | Same: converted from MediaPipe's 192 px landmarker. |
| `prototype/weights/audio/silero_vad_16k_op15_sr16k.onnx` | Derived locally from the public Silero v6.3 graph by folding the `sr` input to 16000 (`tools/fold-silero-sr.py`). The upstream file is not the same bytes. |

### Background videos

| Path | Why it is not fetched |
| --- | --- |
| `prototype/backgrounds/video/14414003_1280_720_24fps.mp4` | Candidate Pexels URLs (`…/14414003-hd_1280_720_24fps.mp4` and `…/14414003_1280_720_24fps.mp4`) returned HTTP 404. |
| `prototype/backgrounds/video/14380224_1280_720_24fps.mp4` | Candidate Pexels URLs (`…/14380224-hd_1280_720_24fps.mp4` and `…/14380224_1280_720_24fps.mp4`) returned HTTP 404. |

### Audio samples

The mixed 48 kHz clips and their sources (`prototype/audio-samples/*.wav`, plus `src/*.flac` / `src/*.mp3`) were built locally. Upstream speech and noise have public licences (see `prototype/audio-samples/PROVENANCE.md` and `README.md`), but the mixed WAV files themselves have no public URL. Provide the WAVs separately, or rebuild them with the scripts in `prototype/audio-samples/src/`.

### Reference recordings

`reference/faceprops-live/*.mp4`, `reference/faceprops-live/faceprops-live.gif`, and `reference/audioflame-live/*.mp4` are local recordings, not fetched. Contact-sheet PNGs and the unified-controls mockup stay in the tree.

### Mezon-NS (never fetch, never commit)

Mezon-NS weights are local-only. Do not commit, ship, serve, or add them to `FETCH.json`. If you have a licensed local copy for private testing, keep it outside the repo (for example `prototype/weights/local-only/`). The sample server already refuses any path containing `mezon` or `weights/local-only/`.
