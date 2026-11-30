# Missing-asset links for Cursor (`ckristian-zoli/fx-sdk-playground`)

Checked on 30 Nov 2026 (Europe/London). A URL is listed as an **exact match** only when curl downloaded it and the sha256 equalled the file in `~/fx-sdk-handoff`. Closest-upstream entries were also curl-verified (status, size, sha256 of the *upstream* file). Nothing here was pushed.

Categories: **(a)** public URL whose sha256 matches our file exactly; **(b)** closest public upstream, plus the exact conversion documented in the handoff / playground tree or in Tract's public `prepare-models.py`; **(c)** no currently reachable public source.

## Summary

| Asset | Local sha256 / bytes | Result | Public URL or conversion |
| --- | --- | --- | --- |
| RVM fp16 `prototype/weights/rvm_mobilenetv3_fp16.onnx` | `84c01698359a946d2167152f378d27e59eaebc86666190ffd9b5642aba7e4e98` / 7,503,609 | **(b) derived** | Official v1.0.0 / HF `eafish/web-onnx` fp16 is `6a0d5ce6cc17702613be548559879b4521ed424cfe14ddc48d1acaa44d616f64` / 7,503,483 (curl 200, hash match to official). Our file is that graph **plus two Casts**. Script: [sonos/tract `examples/pixel-lab/web/prepare-models.py`](https://raw.githubusercontent.com/sonos/tract/main/examples/pixel-lab/web/prepare-models.py) `cast_rvm()`. No public URL served the already-cast file. |
| PP-HumanSegV2 `prototype/weights/pp_humanseg_v2.onnx` | `6734ac175ca3c3d94bf1dfb7e253573c84a602b8b49d27499d256b73faa476f7` / 3,831,310 | **(a) exact match** | https://tract-test-assets.tract.rs/segmentation/pp-humanseg-v2/pp_humanseg_v2_lite_256x144_person.onnx (curl 200, size and sha256 match). Added to `FETCH.update.json`. This is the person-channel slice; not a verbatim PaddleSeg zoo zip. |
| Face `blaze_face_short_range.onnx` | `1f1bc962270509699689c8717292da85f29ae241bee7790f2c36ca64e8215fd5` / 418,456 | **(b) derived** | Upstream TFLite curl 200, sha256 `b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f` / 229,746: https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite. Convert with tf2onnx 1.17.0, opset 17, batch fixed to 1, float32 initializers (`prototype/weights/face/PROVENANCE.md`). |
| Face `face_landmarks.onnx` | `42687f8526a38b683b2850ba91f559bfbd1a022d2af3ed165f1c0730c936533a` / 4,920,962 | **(b) derived** | Upstream task curl 200, sha256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` / 3,758,596: https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task. Extract `face_landmarks_detector.tflite` (documented sha256 `c7d54204ce0448474c7f3fa9af494787c0965cbdd6f20fc72867e43046bd43d5`), then the same tf2onnx conversion. |
| Face `face_landmark_192.onnx` | `dca219306974cc9a798caae8a81f78536daa8e9d0e1127275091e38f870e58ec` / 2,429,021 | **(b) derived** | Upstream TFLite curl 200, sha256 `1055cb9d4a9ca8b8c688902a3a5194311138ba256bcc94e336d8373a5f30c814` / 1,242,398: https://storage.googleapis.com/mediapipe-assets/face_landmark.tflite. Same tf2onnx conversion. |
| Silero VAD `prototype/weights/audio/silero_vad_16k_op15_sr16k.onnx` | `81243e7cc94cb532d94b5bb5395e38451576db85bf10f8642f19b61bae8b05c9` / 1,250,936 | **(b) derived** | Upstream curl 200, sha256 `59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b` / 1,250,932: https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad_16k_op15.onnx. Fold `sr` to 16000 with `sdk/fx-audio/tools/fold-silero-sr.py`. |
| Pexels `14414003_1280_720_24fps.mp4` | `cf8a2811937d4d81d2f5dfe3c89f9f4dfad25142396fc5a2913eb65863e1b7e5` / 65,920,380 | **(c) no public source** | `videos.pexels.com` paths (hd/sd/uhd, with and without `hd_`) all HTTP 404. `https://www.pexels.com/download/video/14414003/` HTTP 404. The HTML video page returned Cloudflare 403 (challenge). |
| Pexels `14380224_1280_720_24fps.mp4` | `9364031a69262c30a82e2669410fe293ffc9163258fbc80deb9f5b38ebd86fb9` / 102,419,791 | **(c) no public source** | Same `videos.pexels.com` patterns HTTP 404. `https://www.pexels.com/download/video/14380224/` HTTP 302 to a **JPEG still**, `https://images.pexels.com/photos/14380224/pexels-photo-14380224.jpeg` (content-type image/jpeg). That Pexels id is now a photo, not a video. Video page: Cloudflare 403. |
| Mixed audio-sample WAVs (`prototype/audio-samples/*.wav` and `hard-cases-clips/*.wav`) | (many; none published as those mixes) | **(b) derived** | No public URL served the mixed WAVs. Rebuild from documented sources with the scripts in `prototype/audio-samples/src/`. Two source files **are** exact public matches (see below). |

Only **PP-HumanSegV2** can be added to the fetch list as a byte-identical download. `FETCH.update.json` is the existing 29-entry `FETCH.json` plus that one file (30 entries).

---

## (a) Exact match: PP-HumanSegV2

```
https://tract-test-assets.tract.rs/segmentation/pp-humanseg-v2/pp_humanseg_v2_lite_256x144_person.onnx
sha256 6734ac175ca3c3d94bf1dfb7e253573c84a602b8b49d27499d256b73faa476f7
size   3831310
curl   200
```

This is the URL in Tract's public `prepare-models.py` (`PP_URL` / `PP_SHA`). The SDK comment is right that the person-channel slice is not published in the PaddleSeg model zoo itself; it is hosted on `tract-test-assets.tract.rs`. Destination path: `prototype/weights/pp_humanseg_v2.onnx`.

---

## (b) RVM fp16 — official graph plus two Casts

The official file does **not** match ours (already confirmed against GitHub `v1.0.0` and Hugging Face mirrors, all `6a0d5ce6…` / 7,503,483 bytes):

| URL | curl | size | sha256 |
| --- | --- | ---: | --- |
| https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp16.onnx | 200 (earlier this session) | 7,503,483 | `6a0d5ce6cc17702613be548559879b4521ed424cfe14ddc48d1acaa44d616f64` |
| https://huggingface.co/eafish/web-onnx/resolve/576473dca1b5792d8c30753b21325edc4063440b/rvm_mobilenetv3_fp16.onnx | 200 | 7,503,483 | same official hash |
| https://huggingface.co/LPDoctor/video_matting / `inverseaibd/rvm_mobilenetv3_fp16` | (HF API lfs oid) | 7,503,483 | same official hash |

`sdk/fx-inference/models.mjs` and Tract `prepare-models.py` describe our file: official v1.0.0 graph with two Casts, so the camera (`src`) and the matte (`pha`) are float32 and recurrent state stays float16.

Reproduce (from [prepare-models.py](https://raw.githubusercontent.com/sonos/tract/main/examples/pixel-lab/web/prepare-models.py); `cast_rvm()` must produce `RVM_SHA = 84c01698359a946d2167152f378d27e59eaebc86666190ffd9b5642aba7e4e98`):

```sh
# official file already verified above
python3 - << 'PY'
# Requires: pip install onnx
# Input: official rvm_mobilenetv3_fp16.onnx (sha 6a0d5ce6…)
# Output: prototype/weights/rvm_mobilenetv3_fp16.onnx (sha 84c01698…)
from onnx import TensorProto, helper, load, save
src, dst = "rvm_mobilenetv3_fp16.official.onnx", "rvm_mobilenetv3_fp16.onnx"
model = load(src)
graph = model.graph
for node in graph.node:
    for index, name in enumerate(node.input):
        if name == "src":
            node.input[index] = "src_f16"
    for index, name in enumerate(node.output):
        if name == "pha":
            node.output[index] = "pha_f16"
for value in graph.input:
    if value.name == "src":
        value.type.tensor_type.elem_type = TensorProto.FLOAT
for value in graph.output:
    if value.name == "pha":
        value.type.tensor_type.elem_type = TensorProto.FLOAT
graph.node.insert(0, helper.make_node("Cast", ["src"], ["src_f16"], name="src_f32_to_f16", to=TensorProto.FLOAT16))
graph.node.append(helper.make_node("Cast", ["pha_f16"], ["pha"], name="pha_f16_to_f32", to=TensorProto.FLOAT))
save(model, dst)
PY
sha256sum rvm_mobilenetv3_fp16.onnx
# expect 84c01698359a946d2167152f378d27e59eaebc86666190ffd9b5642aba7e4e98
```

Guessed `tract-test-assets` paths for the already-cast file all returned HTTP 404.

---

## (b) Face ONNX models — MediaPipe TFLite converted with tf2onnx

Documented in `prototype/weights/face/PROVENANCE.md`. Fetched 28 Nov 2026 and converted “exactly as the COD-5 benchmark did (`scripts/export_models.py`: **tf2onnx 1.17.0, opset 17, batch fixed to 1**). Initializers are float32.” That `export_models.py` is **not** in `~/fx-sdk-handoff` or in this playground tree; the conversion parameters above are the complete documented recipe.

Verified upstream files:

| Our ONNX | Upstream (verified) |
| --- | --- |
| `blaze_face_short_range.onnx` | https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite — curl 200, 229,746 bytes, sha256 `b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f` |
| `face_landmarks.onnx` | https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task — curl 200, 3,758,596 bytes, sha256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`. Inside it: `face_landmarks_detector.tflite` (documented sha256 `c7d54204ce0448474c7f3fa9af494787c0965cbdd6f20fc72867e43046bd43d5`). |
| `face_landmark_192.onnx` | https://storage.googleapis.com/mediapipe-assets/face_landmark.tflite — curl 200, 1,242,398 bytes, sha256 `1055cb9d4a9ca8b8c688902a3a5194311138ba256bcc94e336d8373a5f30c814` |

`canonical_face_model.obj` is already in the repo and already matched its MediaPipe URL (previous pack work). No public ONNX URL matched the three converted files (including guessed `tract-test-assets` `/face/…` paths, all 404).

---

## (b) Folded Silero VAD

Upstream (snakers4/silero-vad `@446da2ad`, MIT), curl 200:

```
https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad_16k_op15.onnx
sha256 59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b
size   1250932
```

Our file is 4 bytes larger (1,250,936) because `sr` is folded to a constant. From `sdk/fx-audio/models.json` and `sdk/fx-audio/tools/fold-silero-sr.py` (silero-vad.md 1.5): “the `sr` graph input replaced by an int64 initializer 16000. Weights unchanged.”

```sh
python3 sdk/fx-audio/tools/fold-silero-sr.py silero_vad_16k_op15.onnx \
  prototype/weights/audio/silero_vad_16k_op15_sr16k.onnx
# expect sha256 81243e7cc94cb532d94b5bb5395e38451576db85bf10f8642f19b61bae8b05c9
```

The script (complete):

```python
"""Fold Silero VAD's `sr` input to a constant (16000)."""
import sys, onnx, numpy as np
from onnx import numpy_helper
m = onnx.load(sys.argv[1]); g = m.graph
srs = [i for i in g.input if i.name == 'sr']; assert srs, 'no sr input'
g.input.remove(srs[0])
g.initializer.append(numpy_helper.from_array(np.array(16000, dtype=np.int64), 'sr'))
onnx.checker.check_model(m); onnx.save(m, sys.argv[2])
```

---

## (c) Pexels background videos 14414003 and 14380224

The playground labels them “Dynamic green” and “Blue swirl”. Filenames look like historical Pexels 1280×720 24 fps renditions. None of the following returned the files:

- `https://videos.pexels.com/video-files/<id>/<id>-hd_1280_720_24fps.mp4`
- `https://videos.pexels.com/video-files/<id>/<id>_1280_720_24fps.mp4`
- the same host with `-hd_1920_1080_24fps`, `-sd_640_360_24fps`, `-uhd_2560_1440_24fps`, `-uhd_3840_2160_24fps`
- All of those: HTTP **404** (content-type `video/mp4`, 0 bytes).
- `https://www.pexels.com/download/video/14414003/` — HTTP **404**
- `https://www.pexels.com/download/video/14380224/` — HTTP **302** to `https://images.pexels.com/photos/14380224/pexels-photo-14380224.jpeg` (a still by Rashad Tarlanov). That id is a photo now, not a video.
- `https://www.pexels.com/video/<id>/` — Cloudflare challenge, HTTP **403**

The already-fetched clip `19705424-hd_1280_720_24fps.mp4` still works on `videos.pexels.com`. These two do not. Supply the MP4s from the Mac handoff (`~/fx-sdk-handoff/prototype/backgrounds/video/`) if the playground should offer those two backgrounds.

---

## (b) Mixed audio-sample WAVs — rebuild, do not fetch the mixes

There is no public URL for the mixed 48 kHz WAVs. Two **source** files used to build them are exact public matches (curl 200):

| Path in the handoff | URL | sha256 | size |
| --- | --- | --- | ---: |
| `prototype/audio-samples/src/look_teasdale_amd_64kb.mp3` | https://archive.org/download/short_poetry_056_librivox/look_teasdale_amd_64kb.mp3 | `99d8abee33cc458aefa6329d8a262ebffb63c81fca9ff29bd6324063f271061c` | 236,482 |
| `prototype/audio-samples/src/noise_freesound_573577.wav` | https://raw.githubusercontent.com/Rikorose/DeepFilterNet/main/assets/noise_freesound_573577.wav | `cb367b36e4e9d72d112377dd57bf354e13f0b30f8402c9e841ac47639e773497` | 474,010 |

Rebuild steps (from `prototype/audio-samples/README.md`, `PROVENANCE.md`, and `src/`):

1. VCTK / LibriVox “The Look” clips (needs numpy, scipy, soundfile):
   - Put VCTK 0.92 `p225_{001,002,004,005,006,007}_mic1.flac` in `src/` (CC BY 4.0, from https://datashare.ed.ac.uk/handle/10283/3443, zip `VCTK-Corpus-0.92.zip`; originally taken by HTTP range request). Also place the two verified source files above in `src/`.
   - `cd prototype/audio-samples && python3 src/make-clips-vctk.py`
   - Also used: `src/make-clip.py` (LibriVox mix). Noise recipe: synthetic pink + 100 Hz hum (seed documented in the scripts; `make-clips-vctk.py` uses `numpy.random.default_rng(20261128)`) at 5 dB SNR, plus freesound #573577 at 15 dB SNR.
2. Hard-cases pack: `python3 src/make_hard_cases.py` (seed `20261129`). Component sources and offsets are in `prototype/audio-samples/PROVENANCE.md` (VCTK p232, three LibriVox tracks, DEMAND `STRAFFIC`/`SCAFE` from https://zenodo.org/records/1227121, radio aporee rain, Kevin MacLeod “AcidJazz”, OpenGameArt CC0 SFX, plus synthetic wind/horn). The mixed hard-cases pack is **CC BY-SA 3.0** because of the DEMAND excerpts.

The mixed WAVs themselves should be copied from `~/fx-sdk-handoff/prototype/audio-samples/` if Cursor should not rebuild them.

---

## What to give Cursor

- Use `/workspace/fx-sdk-repo/FETCH.update.json` in place of the repo `FETCH.json` (adds PP-HumanSegV2).
- Reproduce RVM fp16, the three face ONNX files, and the folded Silero VAD with the commands above, then check the expected sha256 values.
- Copy the two Pexels MP4s and, unless rebuilt, the mixed WAVs from the Mac handoff. There is no working public download for those videos today.
