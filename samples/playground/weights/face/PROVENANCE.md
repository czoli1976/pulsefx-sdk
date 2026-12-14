# Face models for head-locked props

Google MediaPipe, Apache-2.0, Copyright Google LLC. Fetched on 28 Nov 2026 from the official public sources and converted
on the build box exactly as the COD-5 benchmark did (`scripts/export_models.py`: tf2onnx 1.17.0, opset 17, batch fixed to 1).
Initializers are float32. Served same-origin by the test page; never fetched from a CDN at runtime.

| File | Source | sha256 |
| --- | --- | --- |
| `blaze_face_short_range.onnx` (input NHWC f32 [1,128,128,3], range [-1,1]) | https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite (sha256 b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f) | 1f1bc962270509699689c8717292da85f29ae241bee7790f2c36ca64e8215fd5 |
| `face_landmarks.onnx` (input NHWC f32 [1,256,256,3], range [0,1]; 478 x xyz + presence) | `face_landmarks_detector.tflite` (sha256 c7d54204ce0448474c7f3fa9af494787c0965cbdd6f20fc72867e43046bd43d5, 2,553,590 bytes) inside https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task (sha256 64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff, 3,758,596 bytes) | 7068ad13ae0f1d28caebcf44f39fa2007b82d9a07dc8bed9b06690113608f966 (4,920,911 bytes) |
| `face_landmarks.nnef.tgz` (committed; the accurate landmarker the face wasm loads; 2,958,984 bytes) | Tract NNEF from that ONNX, `scripts/convert-models.sh`, tract f370faa13ba10cf586b66b51e437ff72de4a8388. Same random input, max abs diff 0. | 7032ef008374b33f344db88d3784605a91545dfc68bd424126360a97823657a4 |
| `canonical_face_model.obj` (468 vertices, 898 triangles, cm) | https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/modules/face_geometry/data/canonical_face_model.obj | 8bac80443397e113f41a8b565ea72c59390bc031d9defab289dba7bc0c54e618 |

`./fetch-assets.sh` derives `face_landmarks.onnx` from that task (`FETCH.json`, `derive: tf2onnx-1.17.0-opset17`). The conversion is tf2onnx 1.17.0, opset 17, `--dequantize`, input `input_12[1,256,256,3]`, TensorFlow 2.21.0, onnx 1.17.0. tf2onnx does not assign `const_fold_opt__*`, `new_shape__*`, or the batch `unk__*` names stably, and it writes the local tflite path into the graph doc string, so two runs are not the same bytes. `scripts/derive_assets.py` renames those generated initializers in weight order, clears that doc string, and sets the symbolic batch dimension to 1. The digest in the table is that stabilized file.

An earlier row in this table recorded sha256 `42687f8526a38b683b2850ba91f559bfbd1a022d2af3ed165f1c0730c936533a`. That file is not in git, and this toolchain did not reproduce it. The ONNX removed from the tree for the publish size cap (git blob `bb66f07c0005270048093038b04cc30758a91a73`, sha256 `673386d18d8f5d1b746ec0ccc24d6ebb855a7ac200fbb9ddb63765a00345a80f`, 4,921,015 bytes) is the same graph: the same stabilization hashes it to `7068ad13ae0f1d28caebcf44f39fa2007b82d9a07dc8bed9b06690113608f966`.

The face wasm loads NNEF only. `scripts/convert-models.sh` writes `face_landmarks.nnef.tgz` next to the ONNX with input `1,256,256,3`. `accurate` and `setFaceModel('accurate')` load that archive. The NNEF archive bytes are not stable across exports, so FETCH.json pins the ONNX. On tract `f370faa13ba10cf586b66b51e437ff72de4a8388`, `nnef-export` reported `MAX_ABS 0` for this file (one pseudo-random input in [-0.5, 0.5), the same generator as `build/rust/nnef-export`). The optimized kernels did not serialize (`OPTIMIZED_NOT_SERIALIZABLE`); the archive is the decluttered graph, and the comparison is after both sides are optimized.

Checks on the box (one 720p sample frame, `sdk/public/samples/sample-call-720p.mp4` at 2 s, downscaled to 640x360):
tract (sdk/pulsefx-video/fx_tract_wasm.wasm) vs onnxruntime 1.32.0 max |Δ| 2.1e-4 (detector) and 1.7e-4 (landmarker);
vs the official TFLite (TensorFlow 2.21 interpreter) max |Δ| 1.5e-4 (detector regressors) and 1.8e-4 px (landmarks, 256 crop).
Those two deltas are the earlier ONNX check. The NNEF check against this ONNX is the `MAX_ABS` line from `convert-models.sh`.

## Added in the props speed work (28 Nov 2026): the fast landmarker

| File | Source | sha256 |
| --- | --- | --- |
| `face_landmark_192.onnx` (input NHWC f32 [1,192,192,3], range [0,1]; 468 x xyz + presence logit) | MediaPipe's 192-px, 468-point `face_landmark.tflite` (sha256 1055cb9d4a9ca8b8c688902a3a5194311138ba256bcc94e336d8373a5f30c814, 1,242,398 bytes) from MediaPipe's public asset bucket https://storage.googleapis.com/mediapipe-assets/face_landmark.tflite (the file MediaPipe's own Face Mesh solution used; it is no longer in the repo's master tree). Converted on the box exactly like the others (tf2onnx 1.17.0, opset 17, batch fixed to 1, float32 initializers). Licence: MediaPipe is Apache-2.0; the model card for this legacy file was not re-read. | dca219306974cc9a798caae8a81f78536daa8e9d0e1127275091e38f870e58ec |

Checks on the box (one crop of the 720p sample, `sample-call-720p.mp4` at 2.5 s): tract vs onnxruntime 1.32.0 max |Δ| 1.1e-4 px (landmarks) / 1.1e-5 (presence logit); vs the official TFLite (TensorFlow interpreter) 1.5e-4 px / 5.7e-6.
Both landmarkers use the same face pose points (the 468-point topology and indices are the same; the 256 model adds 10 iris points that nothing here reads). Output 0 = landmarks, output 1 = presence logit (sigmoid >= 0.5 = face).

