# Palm anchor: hand tracking dependency proposal (NOT installed)

**Status:** the FX SDK has no hand or pose tracking. The only trackers are face ones: `fx-video/face-worker.js`, plus
`fx-inference/face-session.mjs` / `face-track.mjs` with BlazeFace and the face landmarker. Nothing here was added to the
SDK. The `palm` blocks in `props.json` and the code in this folder are ready for it, and the props fall back to the face today.

**29 Nov 2026: dropped by the owner. This file is a proposal only.** A hand-tracking build was started that day (palm detector +
landmarker converted to ONNX, running on the SDK's tract wasm, Apache-2.0 per the model card) and then dropped on request before
it was installed anywhere. It was reverted from the box SDK; nothing reached the Mac. The flame and tract-logo props now work
live on the forehead through the SDK (sprite sheets + the flame shader in `fx-compositor/`). For the record, measured in Node on
the box before the drop: detector about 60 ms and landmarker 33-36 ms per run (single-thread tract wasm, 1280x720 CC0 frame),
with a mean landmark error of 3.5 px against the reference. The work is archived on the box at
`/workspace/handtrack/dropped-handtrack-1152/` if it is ever revived.

## Model
- **Model:** MediaPipe Hand Landmarker, `hand_landmarker.task` (float16/latest, 7,819,105 B). It is a zip of two networks:
  - `hand_detector.tflite`: 2,339,878 B. Input 1x192x192x3 RGB 0..1; outputs [1,2016,18] boxes + 7 keypoints and [1,2016,1] scores. It is SSD-style, like BlazeFace.
  - `hand_landmarks_detector.tflite`: 5,478,949 B. Input 1x224x224x3; outputs 21 x xyz landmarks, presence, handedness and 21 world landmarks.
- **Licence:** Apache-2.0, as listed for the MediaPipe solutions models. Re-check the model card before shipping, the same way
  `prototype/weights/face/PROVENANCE.md` does for the face models.
- **Conversion:** the same tf2onnx route as the face models (tf2onnx 1.17.0, opset 17). The ops are plain conv, depthwise, add, relu and resize.
  - `hand_detector.onnx`: 4,589,372 B
  - `hand_landmarks_detector.onnx`: 10,903,205 B
  - The ONNX files are float32, so bigger than the fp16 tflite. That is about 15.5 MB extra to download, cacheable like the face models.

## Is Tract viable? Yes, measured
Both ONNX models load and run on the SDK's own `prototype/wasm/fx_tract_wasm.wasm` (sha256 deef2450…) in Node on the box CPU,
single thread. Script: `/workspace/fx-props-pack/hand/run-tract.mjs`; results: `tract-hand.json`.

| model | load | run median | run p95 |
|---|---|---|---|
| detector 192 | 212 ms | 51.0 ms | 58.9 ms |
| landmarker 224 | 97 ms | 32.1 ms | 38.7 ms |

- **Parity with onnxruntime** on the same input: max landmark difference 1.5e-4 px.
- **On the CC0 palm photo** (Wikimedia Commons "Boys palm 手掌 手板心.png"): best detector score 0.982, presence 0.998.
  These landmarks are the test fixture `fixtures/open-palm-224.json`.
- **No new runtime:** Tract stays the only runtime.

## Estimated live cost (ESTIMATE, not measured in a browser)
- **Steady state:** the landmarker only, on the crop from the previous frame's landmarks. The detector re-runs only when presence drops below 0.5, the same scheme as `face-session.mjs`.
  - Every frame: about 32 ms of worker CPU (box figure).
  - Every 2nd frame with OneEuro smoothing in between: about 16 ms/frame on average.
- **Re-detect frames:** add about 51 ms.
- **Where it runs:** in a worker, so it does not block the main thread. But it competes with the face worker for CPU. Use a separate worker (`hand-worker.js`) so face and hand run in parallel on multi-core machines.
- **Browser speed:** browser wasm with SIMD may be faster or slower than Node. Measure it there before committing.

## Where it plugs in (minimal addition, no PixelLab rewrite)
1. **`fx-video/hand-worker.js`** (new, a copy of the `face-worker.js` shape): `init` {wasmUrl, detectorUrl, landmarkerUrl} and
   `track` {bitmap, t}. It returns 21 landmarks in frame pixels plus presence. The pre and post processing reuse `face-track.mjs`
   helpers (`letterbox`, `rgbaToTensorInto`, `decodeBest` with 2016 hand anchors, `cropFromLandmarks`, `OneEuro`).
2. **`fx-inference/models.json`:** add the two hand ONNX entries (url, bytes, sha256), like the face models.
3. **`fx-video/index.mjs`:** `fx.setHandTracking(on)` starts the worker lazily, only when a prop with a `palm` block is set.
   Opt-in, so no cost for face-only users.
4. **Anchor:** `palm/palm-anchor.mjs` (in this pack, pure, tested).
   - `palmFrame` takes landmarks 0/5/9/13/17 and gives the centre, palm width and up vector.
   - `createOpenPalmGate` shows the prop at 4 or more extended fingers, with hysteresis and fade.
   - `palmPlacement` turns the props.json `palm` block into a screen rectangle.
   - `props.mjs normaliseProp` would need `palm` in its anchor list (today it rejects it, which is why the palm data
     sits in a separate block and the top-level anchor is the face fallback).
5. **Rendering:** `palm/flame-pass.mjs` + `palm/flame.wgsl` go next to the overlay pass in `fx-video/compositor.js`
   (`encodeOverlay`, after props). They use the same copy-to-scratch-then-sample pattern as `shaders/overlay.wgsl`.
   - Per frame: one 80-byte uniform write, one copy of the flame rectangle, one draw.
   - Sheet props such as `tract-logo` would use the existing sticker path with a per-frame UV rectangle (see the README sprite-sheet proposal).
