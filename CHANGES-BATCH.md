# FX SDK test-page batch — change list

Compared against the pre-batch snapshot `/workspace/fx-mockup/fx-demo3-before-batch-1749` (28 Nov 2026, 17:49 UK time). Line ranges are in the current files under `/workspace/fx-demo3`. PixelLab-derived files are marked. No repo was touched.

Sources used: that snapshot, `sdk/fx-video/video-effects.mjs.bak-startupfix` and `video-effects.test.mjs.bak-startupfix`, `sdk/fx-video/adaptations/*.diff`, and `sdk/fx-video/PIXELLAB-CHANGES.md`.

## App (`prototype/`)

### `prototype/index.html` — changed (301 → 341 lines, +93 / −53, 7 hunks)

Line ranges: 3–14, 92–155, 157–186, 191–238, 252–257, 275–291, 319–325.

Retitled “FX SDK · test page”. The control panel was rebuilt: source and model menus, a model-state pill (`mState`), view segmented control (composited / side-by-side / mask), GPU-busy meter, on-page log (level, tabs, clear, hide), video background picker (`bgVideo`: Blue swirl / Green lights / Dynamic green) plus stills and custom blur strength, logo overlay controls (file, blend, anchor, size, opacity), and the existing unbacked face/props/audio rows relabelled as off. Removed ids: `bgImage`, `compSeg`, `imageBox`, `infSeg`, `layoutSeg`, `sha`, `view`.

### `prototype/js/app.js` — changed (286 → 429 lines, +245 / −102, 5 hunks)

Line ranges: 1–165, 174–281, 283–361, 366–403, 406–429. Effectively a rewrite of the page script.

Wires the new UI to the page SDK: `showModels` / `showModelOptions` / `switchModel` (live model switch, hold/refine/fp16/shared/cooperative visibility), `listSources` (camera, sample 720p clips, fixtures), `applyBackground` (blur including custom strength, colour, stills, looping muted video via `setBackground({mode:'video'})`), `applyOverlay` / `logoSource` (separate-pass logo), `applyView`, the log panel (`syncLogHeader`, `setLevel`, `setLogOpen`), start/stop, and the compositor GPU-busy sparkline (`gpuBusy`).

### `prototype/serve.py` — changed (40 → 61 lines, +23 / −2, 3 hunks)

Line ranges: 1–6 (comment), 16–22 (comment), 27–53.

Adds single-range HTTP 206 responses so `<video>` backgrounds can seek. Still refuses any path containing `mezon` and still defaults `FX_SDK_ROOT` to `/workspace/fx-sdk-main` (override with the env var; on the Mac this must point at `fx-demo3/sdk`).

### Unchanged app files

`prototype/js/fx/*` (legacy WebGL2 session), `prototype/js/workers/seg-worker.js`, `PATCHES.md`, `PIXELLAB-PORT.md`, backgrounds, weights, and `wasm/` were already in the snapshot and were not modified by this batch.

## SDK (`sdk/`)

### `sdk/fx-video/video-effects.mjs` — changed (362 → 396 lines, +39 / −5, 7 hunks) — **startup fix**

Line ranges: 52–89, 99–105, 173–179, 187–193, 199–207, 256–263, 343–349.

`*.bak-startupfix` is the mid-batch copy (one typo fix vs the snapshot at bak 53–59); the current file is that copy plus the startup fix:

- `waitForBackgroundVideo()` / `isBackgroundVideo()` / `VIDEO_ELEMENT_ERROR` (52–87): wait for `readyState >= HAVE_CURRENT_DATA` (15 s timeout) before sending the first background frame.
- Validate a video background at `createVideoEffects` (102).
- `backgroundTo` awaits that wait instead of returning early (176).
- Background-frame payloads carry `first: true` on the first pumped frame (190, 202–205).
- The rVFC pump is armed at init when `background.mode === 'video'`, so `setBackground` is not required to start frames (259–260).
- `setBackground` uses the shared `isBackgroundVideo` helper (346).

### `sdk/fx-video/video-effects.test.mjs` — changed (588 → 642 lines, +56 / −2, 2 hunks)

Line ranges: 549–562 (asserts `payload.first`), 564–619 (two new tests: pump starts at `createVideoEffects` without `setBackground`; init waits for `loadeddata`). The bak file matches the pre-batch snapshot; these tests were added with the startup fix.

### `sdk/fx-video/README.md` — changed (75 → 72 lines, +7 / −10, 2 hunks)

Line ranges: 1–8, 16–30. Documents video backgrounds (pump at init, `first` flag) and the logo overlay as a separate final pass.

### `sdk/fx-inference/MANIFEST.md` — added (16 lines)

New note on `models.json` / `listModels` / `validateManifest`.

### `sdk/fx-video/PIXELLAB-CHANGES.md` — added (25 lines)

The owner-rule inventory of every adaptation to PixelLab-origin files (also summarised below).

### `sdk/fx-video/pkg/` — added (PixelLab WASM package)

Not in the snapshot. Files: `BUILD.json`, `pixel_lab_web.js`, `pixel_lab_web.d.ts`, `pixel_lab_web_bg.wasm` (25.8 MB), `snippets/tract-wgpu-5e906a0c67c3f235/inline0.js`.

### `sdk/public/samples/` — added

`manifest.json`, `sample-call-720p.mp4` (2.5 MB), `sample-call-720p-hard.mp4` (3.3 MB).

## PixelLab-derived files

Working copies live in `sdk/fx-video/`; unmodified PixelLab originals in `sdk/vendor/pixellab/`. Exact line diffs are `sdk/fx-video/adaptations/*.diff`. `fx-video.test.mjs` checks the working copies against those diffs. These adaptations were already in the pre-batch snapshot and were **not modified again** in this batch. Listed here in full, per the owner rule.

### `sdk/fx-video/worker.js` (adaptations/worker.js.diff, 107 lines)

Working-copy ranges: 3–5, 9, 13, 35–36, 50–66, 69–95, 98, 101, 104, 108–109, 111–114, 207, 305, 312–327.

- `stamped()` resolves SDK package paths through a `PATHS` table (earlier port).
- Imports `cacheKey` from `models.mjs`; Cache API entries keyed by model file name; legacy URL-keyed entries verified and migrated once.
- `download()` verifies SHA-256 after download and on every cache hit; on a mismatch: error log, cached entry deleted, load refused.
- `log()` helper posts `{log: {level, message, data}}` (download diagnostics).
- `background` passes `payload.strength` to `setBlur` (custom blur).
- New `backgroundFrame` command (video backgrounds: `setImage(bitmap, {video: true})`).
- New `overlay` command (set/clear logo) and `present()` reports `overlay` stats.

### `sdk/fx-video/compositor.js` (adaptations/compositor.js.diff, 101 lines)

Working-copy ranges: 9–13, 253–254, 262–264, 312–313, 315–316, 335, 403–405, 407–408, 413–414, 562, 564–619.

- `pairing.mjs` / `mask-hold.mjs` imports point at `../fx-compositor/` (earlier port).
- Canvas configured with `RENDER_ATTACHMENT | COPY_SRC` (the overlay copies the scene rect under the logo).
- `setImage(bitmap, {video})`: ambient-colour readback only every 15th video frame.
- `setBlur(level, strength)`: `'custom'` uses the High pipeline with sample spacing = strength/50.
- Logo overlay: one extra final pass (`encodeOverlay`) after the composite, plus `setOverlay` / `clearOverlay` / `overlayState`; WebGPU only.

### `sdk/fx-video/gpu-client.js` (adaptations/gpu-client.js.diff, 3 lines)

Working-copy line 9: the progress filter also passes `log` messages through.

### `sdk/fx-video/motion.js` (adaptations/motion.js.diff, empty)

No adaptations.

### `sdk/fx-inference/models.mjs` — PixelLab-derived (unchanged in this batch)

The `MODELS` literal is built from `models.json` (`entryFromManifest`, deep-equal to PixelLab’s table). Adds `MANIFEST`, `MANIFEST_DEFAULT_ID`, `cacheKey`, `validateManifest`. Every PixelLab function is unchanged. The unmodified PixelLab table is `sdk/vendor/pixellab/models.mjs`.

## Not in this batch

Motion-gated mask averaging (still only the prototype in `/workspace/mask-cleanup/`). RVM-Large. Real-GPU numbers. No files were pushed, and `main` was not touched.

- Side panel collapse handle: new prototype/js/side-handle.js, one <script> tag before </body> in index.html (toggle button on the panel edge, ] key, remembered in localStorage).

## Props (head-locked props add-on, 28 Nov 2026)

Delivered as `/workspace/mac-sync/props-delta.tar.gz` (new and changed files only, paths relative to `fx-demo3/`). Unpack over `~/fx-demo3` and hard-reload. Tests: 189 pass (165 before plus 24 new).

### What it does
* `fx.setProp(spec)`, `fx.clearProp(id)`, `fx.setEnabled('props', on)`, `fx.props`, events `proptracking` / `properror`, `getStats().props`.
* Built-ins (`PROP_PRESETS`): 2D stickers `party-hat` (forehead), `star-glasses` (eyes), `moustache` (nose); 3D GLB `crown`, `glasses`.
* Face tracking in a second worker, CPU only: BlazeFace short-range, then Face Landmarker 256 (float32), both as ONNX on the existing tract wasm (`prototype/wasm/fx_tract_wasm.wasm`, unchanged). Pose by solvePnP against MediaPipe's canonical face mesh. The GPU only draws.
* One GPU pass after the composite and before the logo overlay: face occluder (depth only), mesh props, then stickers. No props in the mask view.
* Page: Props section with an on/off switch, a prop picker (2D / 3D), scale (40–200 %), vertical offset, a live stats line, and greyed-out "Behind the person (not built)" and "Clown nose (not wired)" rows. `?props=<id>` turns props on with that prop.

### New files
* `sdk/fx-inference/face-track.mjs` (anchors, BlazeFace decode, crops, OBJ parser, solvePnP, head frame, One Euro filters), `face-session.mjs` (detector + landmarker session with ROI tracking and smoothing), `tract-cpu.mjs` (from `prototype/js/fx/tract.js`, also accepts bytes).
* `sdk/fx-video/face-worker.js`, `face-tracker.mjs` (drop-if-busy, every 2nd frame, 640-px downscale).
* `sdk/fx-compositor/props.mjs` (prop options, built-ins, placement and matrices), `glb.mjs` (minimal GLB reader), `prop-pass.mjs` (the GPU pass), `shaders/prop.wgsl` (copied unchanged from Origin fx-sdk main, blob 7cc9bd2a…), `shaders/prop-sticker.wgsl`, `shaders/prop-occluder.wgsl`.
* `sdk/public/props/crown.glb`, `glasses.glb`, `LICENSE.txt` (CC0 placeholders, from Origin fx-sdk). `sdk/public/props/stickers/*.png` + `LICENSE.txt` (placeholders drawn for this batch, CC0).
* `prototype/weights/face/blaze_face_short_range.onnx`, `face_landmarks.onnx`, `canonical_face_model.obj`, `PROVENANCE.md` (source URLs, hashes, conversion: tf2onnx 1.17, opset 17, batch fixed to 1).
* Tests: `fx-video/props-api.test.mjs` (6), `fx-video/face-worker.test.mjs` (2), `fx-compositor/props.test.mjs` (6), `fx-compositor/prop-pass.test.mjs` (3), `fx-inference/face-track.test.mjs` (6), `fx-inference/face-session.test.mjs` (1, runs real tract on a sample frame, needs ffmpeg).

### Changed files
* `sdk/fx-video/video-effects.mjs` (396 → 499 lines): `PASSES` gains `'props'`; exports `PROPS`, `FACE_ASSETS`; `face` option; setProp / clearProp / props / setEnabled('props'); props carried over on setModel; face tracker started only when a prop is on, stopped in stop(); stats.
* `sdk/fx-video/index.mjs`: also exports `PROPS`, `FACE_ASSETS`, `PROP_PRESETS`, `PROP_ANCHORS`, `PROP_DEFAULTS`.
* `sdk/fx-video/README.md`, `PIXELLAB-CHANGES.md`: props sections.
* `prototype/index.html`, `prototype/js/app.js`: Props section and wiring (see above).

### PixelLab-derived file changes (listed in `sdk/fx-video/PIXELLAB-CHANGES.md`, diffs regenerated in `adaptations/`)
* `fx-video/compositor.js` (+2 / −1): one new line between the composite and the overlay pass calls `this.props.encode(...)` (skipped in the mask view); `render()` also returns `props`.
* `fx-video/worker.js` (+16 / −2): `PATHS` gains `prop-pass.mjs`; new `props` and `propHead` commands; `present()` posts `props`.
* `gpu-client.js`, `motion.js`, `vendor/pixellab/*`: unchanged.

### Other page edits included in this delta (made in parallel, kept)
* Log panel fix: log level classes renamed to `lg-debug/info/warn/error` in `js/app.js` and `index.html` (the old `.info` class collided with the round ⓘ button style); `#logLines .l` wraps full width; `min-height:0` on `#logLines`.
* "Green lights" background video (`vid:19705424-hd_1280_720_24fps.mp4`) removed from the background picker.
* Collapse handle for the right options panel: new `prototype/js/side-handle.js` and one `<script src="js/side-handle.js"></script>` line in `index.html`.

### Assumptions (proposal defaults; the open questions weren't answered)
* Stickers and the 3D crown/glasses both built. Always BlazeFace + landmarker (no detector-only lite mode). One face only. Not drawn in the mask view. "Behind the person" occlusion not built.
* Landmarker every 2nd camera frame, drop-if-busy, no prediction between runs; frame downscaled to 640 px wide; detector re-runs when there is no face region, presence < 0.5, or every 30 runs.
* Focal length = image width. One Euro: anchors/translation minCutoff 1.0, beta 0.05; rotation 1.5 / 0.3. Light direction and specular 0.25 chosen by me. Placement offsets and scales chosen by me. Sticker images are my placeholders.
* Camera convention is OpenCV (x right, y down, z forward), solved from a frontal start; COD-5's prototype used a mirrored frame.

### Not built / deviations from the proposal
* One draw per sticker (no atlas or instancing); no GPU timestamp query (`gpuMs` is null); no per-frame budget shedding; no `setFaceModel`; the landmarker crop is not rotated by head roll.

### Verification
* Unit tests: 189 / 189 pass (`node --test` over `sdk/**/*.test.mjs`).
* Face models on the box: tract vs onnxruntime max |Δ| 2.1e-4 (detector) and 1.7e-4 (landmarker); vs the official TFLite models 1.5e-4 / 1.8e-4 px. On the 720p sample frame: presence ≈ 1.0, reprojection RMS 4.3–4.6 px.
* Headless Chromium on the box (SwiftShader software WebGPU, page origin, real face worker + real `PropPass`): face tracked on the sample video, all five props drawn on the frame in the expected places (party hat on top of the head, crown on the head, glasses and star glasses over the eyes, moustache under the nose).
* Timings on the box are software numbers (box CPU / SwiftShader), not representative of the Mac: Node, 1 thread: detector median 5.55 ms, landmarker median 31.1 ms, solvePnP 0.17 ms. In headless Chromium: face worker load 476 ms; steady run ~48 ms per landmarker frame (prep 17 ms, landmarker 31 ms, pose 0.1 ms); first run with the detector 169 ms.
* The full live page did not run on the box: with SwiftShader every start stopped with "frame timed out" before the first frame, and it does so identically with props off, so it is the software GPU, not props. Needs your Mac.

## Audio (fx-audio, 28 Nov 2026)

New SDK module `sdk/fx-audio/` and a self-contained page panel. Track in, track out; getUserMedia stays page-side; Tract wasm is the only runtime (the page's existing `prototype/wasm/fx_tract_wasm.wasm`, unchanged). No PixelLab code touched. Full notes: `sdk/fx-audio/README.md`.

- **New SDK files:** `sdk/fx-audio/index.mjs` (API: `createAudioEffects`, `process(track)`, `setModel`, `set`, `setBypass`, `getStats`, events), `fx-audio-worklet.js` (AudioWorklet, I/O + fixed jitter buffer, fails open), `fx-audio-worker.mjs` (Tract + models + pipeline), `pipeline.mjs`, `engines.mjs`, `gate.mjs`, `dsp.mjs`, `models.json` (sources, sha256, licences, parity), `fx-audio.test.mjs` (14 tests), `tools/` (fold-silero-sr.py, parity probes, offline run, wav io).
- **New page files:** `prototype/js/audio-panel.js` (controls, stats readout, Audio budget float, `pAudio` pill), `prototype/js/audio-scope.js` (before/after spectrograms, difference row, VAD strip, level meters; AnalyserNode + Canvas 2D on the main thread), `prototype/test-audio/headless-audio.mjs` + `shots/`, `prototype/audio-samples/` (noisy/clean clip, README with sources), `prototype/weights/audio/` (6 ONNX files).
- **`prototype/index.html`** (backup `index.html.bak-audio`): the old "Audio noise suppression · in progress" section (Mezon note) is replaced by `<section id="fxAudioSection">`, and one `<script type="module" src="./js/audio-panel.js">` after `side-handle.js`; both wrapped in `<!-- fx-audio:begin/end -->`. `app.js` not modified. The lg-* log classes, the removed Green lights option and `side-handle.js` are kept.
- **Controls:** input (sample clip / microphone with browser EC/NS/AGC off), start/stop, NS on/off, model (FastEnhancer Tiny 48 kHz default, Base 48 kHz, GTCRN 16 kHz, DTLN 16 kHz), attenuation limit (SDK-side mix, 0–100 dB), Silero gate on/off, gate mode (passthrough / attenuate / suppress-always), threshold, monitor, A/B (A = original at the same latency, key `b`), pop-out view. Earshot shown as not built.
- **Gate:** Silero v6.3 16 kHz, `sr` folded to 16000, state kept across skipped hops, 64 ms pre-roll replay, 16 ms crossfade, 200 ms hangover, enter 0.5 / stay 0.35, open until the first decision and on any VAD error.
- **Verified on the box:** 203/203 unit tests (`node --test */*.test.mjs` in sdk; was 189 before audio). Page-Tract-wasm parity: GTCRN 1.4e-5 (spectrum) / 3.1e-5 (waveform vs native tract wav, 16-bit ref), FastEnhancer t 4.0e-5 / 3.1e-5, b 3.2e-5, DTLN 8.8e-6 and 2.5e-7, Silero 5.7e-7 vs onnxruntime. Pipeline over the research's switching clip reproduces the research SI-SDR for FE-t (12.46 dB). Headless Chrome 156 with the sample clip and with the fake mic device: audio end to end, gate toggles, 0 worklet underruns while the scope draws.
- **Timings, box CPU (Intel Xeon VM, no GPU), Tract wasm simd, 1 thread, median per frame (STFT + Tract / Tract only):**
  - Headless Chrome 156, audio worker: FastEnhancer t 0.61–0.71 / 0.56–0.64 ms of a 10.67 ms hop; b 1.35–1.48 / 1.30–1.42 ms of 10.67; GTCRN 0.97–0.99 / 0.94–0.96 ms of 16; DTLN 0.35–0.39 / 0.31–0.35 ms of 8; Silero 0.32–0.46 ms per 32 ms chunk. Single-frame maxima up to 18.7 ms (absorbed by the 24 ms buffer, 0 underruns). Scope draw 0.29–0.57 ms per animation frame (main thread). Worker init 450–663 ms (all five models).
  - Node 24 (same wasm, offline over the clip): FE t 0.50 / 0.45 ms, b 1.17 / 1.12 ms, GTCRN 0.70 / 0.67 ms, DTLN 0.27 / 0.24 ms; Silero 0.17–0.19 ms per chunk in those runs but 1.98 ms in another process (the bimodal wasm cost in silero-vad.md 1.6, still unexplained).
  - Latency: 36.2 ms algorithmic (constant across models; FE alone needs 21.3 ms, the 16 kHz models 36.2 ms incl. the 4 ms resampler pair) + 24 ms buffer = 60.2 ms, plus device I/O (not measured).
- **Not checked:** real microphone, real output latency, how it sounds (no listening), Safari/Firefox.

## Props speed (face tracking, 28 Nov 2026)

Goal: faster, more responsive face tracking, tract wasm CPU only (no MediaPipe/ORT at runtime). The placement fix, the log-panel fix, Green-lights removal, the side handle and the audio blocks are untouched. No PixelLab file changed (`fx-video/pkg/`, `vendor/pixellab/`, `compositor.js`, `worker.js`, `gpu-client.js` are as before).

**What changed (and what it buys; all timings are box CPU, software, 1 thread, NOT the Mac):**
1. **Fast landmarker (the big win).** New `prototype/weights/face/face_landmark_192.onnx`: MediaPipe's 192-px, 468-point face landmark model (45 Conv vs 106), converted like the others (provenance and tract/ORT/TFLite parity in `weights/face/PROVENANCE.md`). Default now; the 256 model stays as `accurate`. tract run 7.6-8.1 ms vs 24.5-26.3 ms (3.2x). `createVideoEffects({face: {landmarker: 'fast' | 'accurate'}})`, live `fx.setFaceModel(kind)`, page select "Landmarker".
2. **Adaptive rate** (`fx-video/face-tracker.mjs`): a run starts on every offered camera frame while the head moves, every 2nd frame once it has been still for 3 results (was: always every 2nd). Motion (nose travel in face widths per second, rotation in rad/s) comes from the session (`head.motion`). Thresholds 0.2 face widths/s and 0.4 rad/s are ASSUMPTIONS, not tuned on a camera. Drop-if-busy is unchanged, so the slow `accurate` model degrades to its own speed. Pacing is now "frames since the last run" instead of a modulo, so a frame that was dropped as busy no longer costs an extra wait.
3. **Detector skipped while tracking** (it already was; the ROI comes from the previous landmarks): the safety refresh went from every 30 to every 90 landmarker runs (`redetectEvery`), so 2 detector runs in 160 tracked frames instead of 6. It still runs on loss and on presence < 0.5.
4. **Preprocessing / setup:** `rgbaToTensorInto` writes straight into the tract input view in wasm memory (no 786 KB temporary + copy; `*` instead of `/`); both models run once at load (`warmup`) so the first camera frame no longer pays tract's first-run cost; the crop canvas is the landmarker's size (192, 0.56x the pixels). tract itself was already set up as asked: ONNX loaded with fixed input facts and `into_optimized()` (declutter + optimise), one `TypedSimpleState` reused across runs, never reset during tracking (read from `rust/fx-tract-wasm/src/lib.rs`).

**Before / after (box CPU, software; not the Mac):**

| Measure | Before (256, every 2nd frame) | After: `accurate` | After: `fast` (default) |
| --- | --- | --- | --- |
| tract run, landmarker only (Node, 40 runs, median / p90) | 25.0-26.3 / 26.6-27.9 ms | same (27.1 with f16 weights, see below) | 7.97-8.09 / 8.65-8.69 ms |
| Full `track()` per frame, tracked, no detector (Node, 160 frames, median; p90) | 28.4-30.6 ms (30.4-34.9) | 29.6 ms (31.5) | 8.65-8.79 ms (9.3-9.4) |
| Tensor conversion + copy per run (Node) | 0.34-0.37 ms | 0.21 ms | 0.11 ms |
| In Chromium worker: landmarker / total run / wall per offer incl. createImageBitmap and worker round trip (median) | 25.0-25.1 / 26.2-26.4 / 30.3-30.8 ms | 26.5-26.8 / 27.2-27.6 / 31.2-31.8 ms | 8.4-8.7 / 8.9-9.3 / 12.5-13.0 ms |
| Canvas read-back + tensor (Chromium worker, "prepMs") | 0.93-1.03 ms | 0.63-0.64 ms | 0.37-0.39 ms |
| Detector runs in 160 tracked frames | 6 | 2 | 2 |
| Highest landmark rate the model allows (1000 / run) | about 35-40 Hz, but paced at 15 Hz | same | about 110 Hz; 30 Hz while moving, 15 Hz still |
| Model load in the Chromium worker | 513-534 ms | 554-556 ms | 349-370 ms |
| Cold start in a fresh Node process: create+load, then first / second / third `track()` | 300-306 ms; 60-64 / 31-32 / 32 ms | 353-363 ms (warm-up included); 41-50 / 27-31 / 26-27 ms | 163-176 ms; 21-31 / 12-17 / 10-15 ms |
| Detector, tract run (unchanged) | 5.0-5.6 ms | | |

Estimated head age when a result lands (from the measured numbers; NOT a camera-to-screen measurement): before about 30 ms of worker round trip plus on average about 17 ms waiting for the every-2nd-frame slot at 30 fps; after (fast, moving) about 13 ms and no slot wait. Mac numbers will differ; read the "run" figure in the page's props stats line.

**Accuracy of the fast model: it is NOT identical to the 256 model.** Measured as disagreement with the 256 f32 model (no ground truth exists here), 28 frames from the two sample clips (14 per clip, 0.5-13.5 s, 640x360, faces 84-122 px wide), same crop for both:
* The 32 pose landmarks: mean 1.85 px, max 4.08 px apart.
* Anchors, as a fraction of face width, mean / p90 / max: forehead 1.5 / 2.1 / 3.3 %, right eye corners 1.5 / 2.7 / 4.0 %, left 1.7 / 2.6 / 5.0 %, nose tip 1.1 / 2.7 / 3.5 %, lip 1.0 / 2.0 / 3.4 %; chin 3.2 / 7.0 / 9.0 %; cheeks (the face-width reference) 2.4-2.7 / 6.0-6.2 / 7.9-10.0 %. So forehead/eyes/nose/lip props move by about 1-2 % of a face width (1-3 px here); chin and cheeks, hence prop scale, can differ by up to about 10 % on turned heads.
* Frame-to-frame noise before smoothing (45 consecutive frames, RMS of the second difference of nose and eye anchors): 0.35 px (256) vs 0.77 px (192) on `sample-call-720p`, 0.14 vs 0.18 px on the hard clip; face width 0.41 vs 0.64 px and 0.22 vs 0.32 px. The One Euro filter sits after this; the 192 model is noisier.
* So if the moustache or crown looks worse (scale pumping, wobble) switch the Landmarker row to Accurate. Whether it is good enough on a live camera only the Mac can say.

**Tried and rejected (measured, tract wasm, box CPU):**
* **f16 weights** (weights stored as f16 + Cast): identical output (0.00 px difference to f32), file 4.9 -> 2.5 MB (256) / 2.4 -> 1.2 MB (192), but tract folds the Cast at load, so run time is unchanged (27.1 vs 26.3 ms; 8.3 vs 8.0 ms). No speed gain, not shipped.
* **int8 (QDQ, per-channel, calibrated on 14 crops of clip 1)**: slower on tract wasm: 256: 43.5 ms vs 26.3 ms; 192: 13.6 ms vs 8.0 ms (no int8 dot-product in this wasm), and 256 int8 is less accurate (3.3 px mean, 5.8 max vs 256 f32; 192 int8 disagrees with the 256 model by 1.91 px, the same as 192 f32 does, 1.85 px, but is 1.7x slower). Not shipped.
* **Velocity extrapolation** of the head to hide latency: not built (needs a camera to tune, risk of overshoot/wobble). Possible follow-up.

**Threads, SIMD, WebGPU (findings, nothing changed):**
* `prototype/wasm/fx_tract_wasm.wasm` (15.9 MB): SIMD128 is used (220,784 SIMD instructions in the disassembly, 27,163 of them f32x4 mul/add), **relaxed SIMD is not** (0 relaxed ops, so no f32 FMA), and **it is single-threaded**: non-shared memory, 0 atomics, no imports. `serve.py` already sends COOP `same-origin` + COEP `require-corp` + CORP `same-origin` on every response (so `crossOriginIsolated` is true and SharedArrayBuffer would be available); a threaded build would need no new headers from this server, but needs a rebuild with shared memory + atomics + a thread pool (rayon/`multithread-mm`, nightly `build-std`) and `-C target-feature=+relaxed-simd` for FMA. The box has no Rust toolchain (the `rustup` shim has no toolchain installed), so I did not rebuild; no speed estimate is given for it.
* `Model::run` in the Rust wrapper copies the input vector and the outputs once per run (about 0.6 MB per landmarker run). Not measured separately; small next to 8-26 ms. Needs the same rebuild to remove.
* **tract WebGPU for the landmarker: not feasible with the current package.** `fx-video/pkg/pixel_lab_web.d.ts` only exposes `Segmenter` (`create` for a single-input NCHW RGB segmenter, `create_rvm`, `run(OffscreenCanvas)` -> a GPU mask texture, no tensor read-back, no crop/ROI input). The landmarker is NHWC with a 1434-float output that JS must read, so it would need a new wgpu build (PixelLab's package, not touched), an async read-back (at least a frame of latency) and it would share the GPU with segmentation and compositing. Not tried.

**Files changed:** `sdk/fx-inference/face-track.mjs` (+`rgbaToTensorInto`, `rotationAngleBetween`), `face-session.mjs` (`landmarkerSize`, `warmup`, `redetectEvery` 90, `motion`, `landmarkerSize` on the session), `sdk/fx-video/face-worker.js` (crop canvas = landmarker size), `face-tracker.mjs` (adaptive scheduler, stats `every`/`moving`/`motionSpeed`/`motionAngular`), `video-effects.mjs` + `index.mjs` (`FACE_LANDMARKERS`, `face.landmarker`, `setFaceModel`, `faceLandmarker` in stats, `facemodel` event), `README.md`, `prototype/weights/face/face_landmark_192.onnx` + `PROVENANCE.md`; tests in `face-track.test.mjs`, `face-session.test.mjs`, `face-worker.test.mjs`, `props-api.test.mjs`. Page, as patches only: `prototype/index.html` (Landmarker select, note text), `prototype/js/app.js` (passes the select to `createVideoEffects`, live switch handler, `?landmarker=accurate|fast`, the stats line shows landmarker / moving or still / every N). Backups `*.bak-propsspeed`.
**Verified on the box:** 239 / 239 unit tests on the box (`node --test` over `sdk/**/*.test.mjs`, which also holds other workers' tests) and 217 / 217 on a replica of the Mac state (base sync + props, audio, props-fix deltas) with this delta applied by `props-speed/apply.sh` (applied twice: the second run skips every patch by its marker); 7 of the tests are new: in-place tensor, rotation angle, adaptive pacing x2, 192 session incl. detector skipping and motion, landmarker choice and live switch, custom-URL override). tract vs onnxruntime/TFLite for the 192 model: max |Δ| 1.1e-4 / 1.5e-4 px. The page loads and the stats line renders in headless Chromium; the live camera path (props following a head) was NOT verified on the box (SwiftShader cannot run the live page).
**Needs the Mac:** how it feels on a real camera (latency, whether 192 placement/scale is acceptable, whether the adaptive thresholds flip too often), the real GPU frame rate with face tracking at up to 30 Hz, and `crossOriginIsolated`-dependent features (unused).

## Audio update: latency, adaptive buffer, models, VAD engines, adaptive gate (28 Nov 2026, delta `audio-latency-delta.tar.gz` + `audio-models-delta.tar.gz`)

Answers "why is the total delay 60 ms": the old build padded every model to the slowest (36.2 ms) and added a fixed 24 ms buffer. Now each model runs at its own minimum latency and the buffer is adaptive. Details: `sdk/fx-audio/README.md`. No Mezon-NS weights anywhere. No push, no PR, nothing installed on the Mac by this work.

- **Per-model latency, no padding.** Algorithmic latency before the jitter buffer: FastEnhancer Tiny/Base 21.31 ms, GTCRN / DTLN / UL-UNAS 36.0 ms, **DPDFNet 64.0 ms (16 kHz) and 59.98 ms (48 kHz HR)**: DPDFNet looks 4 hops ahead (640 samples at 16 kHz, measured by cross-correlation with the official reference), so it cannot be below ~60 ms with that model. Model switching crossfades lanes of different latency.
- **Adaptive jitter buffer** (`jitter.mjs`, worklet): starts at one render quantum above the worker turnaround, grows on late frames, shrinks slowly; buffer ms in the stats and in the Audio budget float. Bounds and steps are design settings, not measurements. A new `hold` message ignores the stall of a lazy model load, so one load does not grow the buffer for good.
- **A/V:** `fx-core/av-sync.mjs` (+ test) and a small patch to `fx-video/video-effects.mjs` (capture-to-output delay in `getStats().delay`). The panel shows the A/V delay readout and an optional "match A/V" (delays the audio only, keeps the gap within +45 / -125 ms, ITU-R BT.1359 published limits).
- **New NS models** (in the delta: `models.json`, engines, DSP incl. a mixed-radix FFT, lazy loading): DPDFNet baseline, 2, 4, 8 at 16 kHz and 2, 8 at 48 kHz HR, UL-UNAS 16 kHz, all **enabled after parity**: DPDFNet vs the official `dpdfnet` StreamEnhancer max |diff| 1.8e-7 to 4.7e-7 (999 frames); UL-UNAS vs the repo's shipped PyTorch outputs 1.3e-4 (int16 reference, -65 dB error to signal). **DeepFilterNet3 is listed greyed out: "Tract pulsing + ERB/DF glue not done"** (its official ONNX are whole-utterance graphs; per-frame use needs a pulse-enabled wasm and verified ERB/DF glue; the official binary's model lag is 960 samples, about 40 ms algorithmic). Weights fetched only from official sources, URLs, sha256 and licences in models.json. Heavy ones (DPDFNet-8, the 48 kHz HR pair) are flagged and go to the worker.
- **Samples:** a genuine 16 kHz-band and a genuine full-band 48 kHz clip (VCTK p225, CC BY 4.0), the same noise at the same SNR, a picker, rate and measured bandwidth labels and each model's native rate (`prototype/audio-samples/README.md` has sources, licences and method).
- **VAD engines and manifest.** models.json is ONE `models` list (schema 2) where each entry has `type: 'ns' | 'vad'`. The `vad` entries are: `silero-v6.3-16k` "Silero v6.3 (fixed threshold)" (default), `silero-v6.3-16k-adaptive` "Silero v6.3 (adaptive)" (`instanceOf` the first: same model and state, only its gate defaults differ), `energy-adaptive-16k` "Energy VAD (adaptive noise floor, go-mediatoolkit-based)" (pure DSP, no model) and `earshot-v2` "Earshot v2 (Rust → wasm)". Each carries its own `gate` defaults (`gateMode`, thresholds). `listAudioModels({type, includeDisabled, manifest})` (synchronous, mirrors video's `listModels` / `fx.models()`), `fx.models({type})`, `fx.setVad({enabled, engine})` (master on/off and/or detector; also `setVadEngine(id)`, `setVadShadow(id)`). The loader still accepts the earlier `{suppression, vad}` shape. **Earshot v2** (`earshot =2.0.0`, MIT OR Apache-2.0): tiny Rust wrapper compiled to its own wasm (`sdk/fx-audio/earshot-wasm/`, `prototype/wasm/fx_earshot.wasm`, 111,911 bytes, sha256 9ed82df2…a5a3a9), owner-approved exception to "Tract only"; wasm vs the native crate over 625 frames max |diff| 1.2e-4 (4 Q15 LSB), 0 flips at 0.5; 16 ms frames. **Silero fixed stays the default.**
- **Adaptive gate** (`gateMode: 'adaptive'`, fixed is the default). Our own logic, design after go-mediatoolkit's `vad/README.md` (MIT, Copyright (c) 2026 Daniel Sullivan; credit in `sdk/fx-audio/NOTICE-THIRD-PARTY.md` and in the code comments; no Go code copied; its opt-in LGPL MP3 encoder was not looked at or used). (1) Decision layer like silero-vad `utils_vad.py`: threshold + negative threshold (default T-0.15, min 0.01), minSpeech (0), minSilence (100 ms), speechPad (30 ms), all live-settable. (2) Noise floor in dBFS on the 200 Hz to 4 kHz band, 10 ms frames, falling with 200 ms and rising with 4 s, frozen while the gate is in speech, shifts the Silero threshold up in steady noise and down for quiet talkers; the mapping numbers and the 0.2 to 0.85 clamp are design choices, not measurements. `VAD_GATE_MODES` is exported next to `VAD_MODES` (`VAD_MODES` stays the action on non-speech: passthrough / attenuate / suppress-always). Speech pad at the start only lengthens the model warm-up replay; at the end it keeps the gate open.
- **Energy VAD** (`EnergyVad`, no model): the Energy detector of the same README: 10 ms frames, 4th-order Butterworth 200 Hz to 4 kHz (README gives the band, the order is ours), floor with 200 ms fall / 4 s rise frozen while voiced, voiced when E > floor + 6 dB and > -55 dBFS until E < floor + 3 dB, 30 ms onset, binary output, 200 ms hangover in the (fixed) gate. Not a speech model: tones and music fire it. 1.28 us per 10 ms frame (node, box CPU).
- **Audio UI rework:** the Silero-only toggle is now a **VAD master on/off toggle** plus a **VAD dropdown built from the `vad` entries of models.json** (the four above; greyed with the reason if an entry is `enabled: false`), a "Compare with" partner (another detector instance, probability strip in the scope), and the adaptive sliders (min speech / min silence / speech pad) that appear for adaptive entries. The threshold slider is disabled for the Energy VAD (binary output). Nothing about the VADs is hardcoded in the panel.
- **Audio pop-out fixed:** opens fully inside the visible stage, centred, draggable by its header, clamped on window resize (size limited to the visible stage, scrolls if the content is taller), close button, position remembered; `test-audio/popout.mjs` passes at 1280x800 and 1440x900.
- **Bugs fixed on the way** (earlier in this work): stale wet-ring indices after a model switch left the output dry and NS "not working" after a mid-run switch; the min-latency check; the +3 flag-window margin at 16 kHz; a lane click guard; rapid-switch multi-lane crossfade; jitter controller bugs.

**Verified on the box (box CPU = Intel Xeon VM shared with other agents, no GPU; every timing is box CPU, node unless noted):**
- 264 / 264 unit tests (`node --test */*.test.mjs` in sdk; fx-audio: 31 in `fx-audio.test.mjs` + 10 in `jitter.test.mjs` + 15 in `adaptive.test.mjs` (gate decision layer, noise floor, threshold mapping, Energy VAD, VAD aliases, pipeline integration), av-sync 4; the DPDFNet and Earshot parity tests run only with their reference files in /tmp/parity). Headless Chrome (`test-audio/headless-audio.mjs`): all boolean checks pass, including the manifest-built four-entry VAD dropdown, the Earshot / Silero-adaptive / Energy switches while running, the VAD master toggle, Compare VADs, the adaptive sliders and the disabled threshold for the Energy VAD, lazy models, per-model latency, A/V match.
- Median per hop (of the hop budget) and latency: FE-t 0.47 ms, FE-b 1.16 ms (21.31 ms); GTCRN 0.65 ms, DTLN 0.29 ms, UL-UNAS 1.19 ms (36.0 ms); DPDFNet baseline 0.96, 2: 2.04, 4: 3.42, 8: 5.62 ms (p95 8.9) at 16 kHz (64.0 ms); DPDFNet-2 48k HR 3.44 ms, **DPDFNet-8 48k HR 8.31 ms of a 10 ms hop (p95 8.86, max 27): marginal on this VM** (59.98 ms). Earshot 2.2 us per frame batched, ~4 us per call; Energy VAD 1.28 us per 10 ms frame in node, 0.01 / 0.02 / 0.07 ms (median / p95 / max) per frame in headless Chrome. Alignment offset 0 samples for all (correlation with the clean reference 0.92 to 0.99).
- Noise-only lead-in (input -27.2 dBFS): DPDFNet outputs -96 to -119 dBFS, FE-t -57.6, FE-b -33, GTCRN -39, DTLN -41, **UL-UNAS only -31.2 (it reduces this stationary noise little; not a parity issue)**.
- Lazy loads in headless Chrome: dpdfnet2-16k 321 ms, ulunas 451 ms, dpdfnet8-48k-hr 750 ms, during which the audio plays the original (fail-open). With the hold message the buffer no longer grows from the load (before: +116, +154 and +654 late quanta). **On a busy box the heavy 48 kHz DPDFNet-8 did not keep up (buffer pinned at its 50 ms maximum, thousands of late quanta in the 7 s run); all later steps with light models ran with 0 new underruns.** Run to run the underrun counts vary with box load (892, 1471, 2304 in three runs), so treat them as box-load numbers; the Mac needs to check the heavy models.
- **Adaptive vs fixed gate** (`tools/adaptive-compare.mjs`, real Silero v6.3, VCTK full-band clip 33.8 s, file SNR 4.0 dB; the noise scaled; reference = clean speech frames within 35 dB of the loudest, crude and one clip; 212 reference-silence chunks, so one chunk is 0.47%):

  | talker / noise (dB re file) | SNR | gate | recall | false open | floor | threshold |
  |---|---|---|---|---|---|---|
  | 0 / -10 | 14 | fixed / adaptive | 98.4 / 97.9 % | 0.0 / 0.0 % | -47.3 dBFS | 0.58 |
  | 0 / 0 | 4 | fixed / adaptive | 97.9 / 97.8 % | 3.3 / 0.0 % | -37.4 | 0.69 |
  | 0 / +10 | -6 | fixed / adaptive | 96.2 / 92.7 % | 2.4 / 0.0 % | -27.4 | 0.75 |
  | 0 / +20 | -16 | fixed / adaptive | 4.7 / 3.3 % | 0.0 / 0.0 % | -17.5 | 0.75 |
  | -20 / -10 | 14 | fixed / adaptive | 98.1 / 97.9 % | 0.0 / 0.0 % | -67.3 | 0.37 |
  | -20 / 0 | 4 | fixed / adaptive | 97.8 / 97.2 % | 3.3 / 2.4 % | -57.4 | 0.42 |
  | -20 / +10 | -6 | fixed / adaptive | 96.4 / 94.6 % | 3.8 / 2.4 % | -47.4 | 0.53 |
  | -20 / +20 | -16 | fixed / adaptive | 13.0 / 5.4 % | 0.0 / 0.0 % | -37.3 | 0.67 |

  Honest reading: the adaptive threshold removes a few false opens in steady noise (3.3 to 0.0 % at SNR 4 dB) at a small recall cost that grows with noise (97.9 to 92.7 % at SNR -6 dB); lowering the threshold for the quiet talker changed little on this clip. At SNR -16 dB both fail. It is a modest effect on one clip, not a proven improvement, which is why fixed stays the default. The noise-floor tracking and threshold mapping would need real recordings from the Mac to tune.
- **What remains:** DeepFilterNet3 stays greyed out (needs a pulse-enabled Tract wasm plus ERB / DF glue verified against the official `deep-filter` binary; reference model lag 960 samples). DeepFilterNet2 (optional fallback; it runs in Tract, 0.65 ms per 10 ms in the earlier research) was NOT added. RNNoise is not included (pending Ckristian's decision; it is not a Tract model). The 8 kHz DPDFNet variants and in-worklet inference were not done. The adaptive mapping numbers need real recordings to tune. Silero adaptive and the fixed entry share one detector, so "Compare with" never pairs them.
- **Integration notes (for installing on the Mac):** (1) `sdk/fx-video/video-effects.mjs`: this delta changes it by ONE patch (`video-effects.audio-av.patch`: `import {DelayStat} from '../fx-core/av-sync.mjs'` plus the delay stat in `getStats().delay`). It is written against the props-speed state of the file (it sits next to the props-speed edits at `resetStats`), so **props-speed/apply.sh must run first**; applied in the other order the props-speed patch can fail at that spot. `apply.sh` checks for `FACE_LANDMARKERS` (props-speed) and for `sdk/fx-core/av-sync.mjs` before patching, because the import breaks the whole video module if av-sync.mjs is absent; both the file and the patch are in this delta. Without the patch the audio panel still works and says "video: not running". (2) `prototype/index.html` is NOT changed by this delta (so no marker conflict with props-fix / props-speed); `apply.sh` only checks that the `fx-audio:begin/end` markers, the `audio-panel.js` tag and `side-handle.js` are there and that "Face effects (not on main)" is not back, and stops with nothing changed if the first audio delta is missing. The panel builds all of its own HTML and no new index.html element is needed. (3) `prototype/js/app.js` is not touched; the panel reads `window.__fx.live()` which app.js defines (props worker's file). (4) `CHANGES-BATCH.md` is shared: the script appends this section once instead of replacing the file. (5) The audio files themselves are replaced as whole files (backups `*.bak-audiolatency`); the two tarballs are `audio-latency-delta.tar.gz` (15 MB, code) and `audio-models-delta.tar.gz` (65 MB, DPDFNet + UL-UNAS weights).
- **Not checked on the box:** real microphone and speakers, how it sounds, the live camera + audio page, Safari / Firefox, the heavy models on the Mac's CPU.

## Audio update: finish (DeepFilterNet3, manifest-driven controls, execution modes, DPDFNet 8 kHz; 29 Nov 2026, delta `audio-finish-delta.tar.gz` + `audio-finish-models.tar.gz`)

Builds on "Audio update: latency" (required; apply.sh refuses without it). Details: `sdk/fx-audio/README.md`. No Mezon-NS weights. No push, no PR, nothing installed on the Mac by this work. index.html, app.js not changed.

- **DeepFilterNet3 48 kHz enabled** (`dfn3-48k`, heavy, runs in the worker). Official 3-graph ONNX (Rikorose/DeepFilterNet 7b14b89 `models/DeepFilterNet3_onnx.tar.gz`, unchanged bytes) as Tract pulsed models from a second wasm, `prototype/wasm/fx_tract_pulse.wasm` (19.3 MB; local sonos/tract b4d723d build, nothing pushed). libDF glue ported to JS (`dfn3.mjs`). **Parity vs the official deep-filter 0.5.6 binary** (PCM16 output, 1 LSB = 3.05e-5), 2 clips x 6 control settings: worst max |diff| 1.73 LSB, worst error-to-signal -69.4 dB; every stage exercised (zero / none / ERB / ERB+DF / silent). Own latency 39.98 ms (20 ms window + 20 ms look-ahead). Timing ≈1.0 ms median per 10 ms hop (node, box); 1.15-1.37 ms median frame in headless Chrome (box). Native controls: attenuation limit (mask domain; the generic slider is routed to it), post-filter beta, min / max-ERB / max-DF dB thresholds; lsnr and stage in the stats and the panel. Silence handling follows the released 0.5.6 binary.
- **Manifest-driven sliders** (models.json `controls`, rendered by the panel; `fx.setControl(path, v)`): Silero fixed / Earshot: stay threshold, hangover, pre-roll, crossfade, attenuate dB (shown in attenuate mode); Silero adaptive: + min speech / silence, speech pad, floor rise / fall, threshold min / max, max raise / lower; Energy VAD: on / off dB, absolute floor, onset, floor rise / fall (`fx.setVadParams`). Ranges are UI limits (design choices).
- **Execution mode per model** (`worker` | `worklet` | `auto`; models.json `execution`, `fx.setExecution`, "Runs in" select + readout). worklet = the model and VAD run inside the AudioWorklet, jitter buffer 0, automatic fallback to the worker on late quanta (crossfaded; limits are design settings). Measured, headless Chrome on the box: FastEnhancer-T in the worklet total 21.3 ms (buffer 0) vs 32.7 ms in the worker at start; fallback worked; GTCRN fell back (a 14 ms quantum). **Light models default to `auto`; heavy models default to `worker`.** auto picks worklet only for non-heavy models with p95 < 1.33 ms per hop measured on the device, else worker (existing rule kept). On the box that sends FastEnhancer-T to the worklet (auto bench p95 0.83 ms in the previous finish run, 0.905 ms in the auto-default re-run; load stall 49-58 ms in that re-run). FastEnhancer-B (earlier Chrome worker hop 1.35-1.48 ms of 10.67 ms, above the 1.33 ms budget), DPDFNet-2/4 and the 8 kHz non-heavy variants stay on the worker when their bench p95 is over budget. DTLN and UL-UNAS are auto and may go worklet if their on-device p95 is under budget (DTLN earlier Chrome worker hop 0.31-0.39 ms of 8 ms; UL-UNAS ~1.0 ms wasm per 16 ms hop in node). `gtcrn-16k` is marked `heavy` so auto does not try the worklet: hop time in the worker can sit under 1.33 ms, but the worklet load stall is 225 ms and a forced worklet run fell back from a 14 ms quantum. **Remaining caveat:** loading into the worklet still stalls the audio thread 49-60 ms for FastEnhancer-T (measured, headless Chrome, box), so the first worklet load / a switch onto a worklet-bound model can leave one audible gap. Chrome's worklet has no `performance` (timing at 1 ms resolution).
- **DPDFNet 8 kHz** (`dpdfnet2-8k`, `dpdfnet8-8k` heavy): official weights (HF Ceva-IP/DPDFNet dd6818d0, Apache-2.0), enabled after parity vs the official dpdfnet 0.6.0 StreamEnhancer: max |diff| 1.5e-7 / 2.1e-7; 2.29 / 5.89 ms median per 10 ms hop (node, box). 48 -> 16 -> 8 kHz (65-tap 2:1 stage, ≈3.7 kHz cut: narrowband). Own latency 70.0 ms (4-hop look-ahead).
- **DeepFilterNet2: skipped.** libDF HEAD rejects it (deprecated); it needs the v0.3.1 glue and a 0.3.1 reference binary to check parity, so it is not cheap.
- Tests: `node --test */*.test.mjs` in sdk: 275 pass (box). Headless Chrome: `headless-finish.mjs` 19/19 checks; `headless-audio.mjs` all checks except the existing message-race check `suppressAlwaysSkipsNothing` (7 frames vs <= 2 allowed in one run; it also failed in a run before this delta).
- **Install:** `sh audio-finish/apply.sh ~/fx-demo3` (both tarballs extracted in the same folder). Backups `*.bak-audiofinish`.
- **Not checked:** real microphone and speakers, how DFN3 and the VADs sound (no listening), the Mac's CPU (heavy models, auto decision, DPDFNet8-48k real-time), Safari / Firefox, whether the 49-60 ms FastEnhancer-T worklet load stall is audible on a real device when switching models.

## Audio update: NS always runs with the VAD; model switch reliability (29 Nov 2026, delta `audio-nsgate-delta.tar.gz`)

Builds on "Audio update: finish" (required; apply.sh refuses without it). Details: `sdk/fx-audio/README.md`. No Mezon-NS weights. No push, no PR.

- **VAD no longer skips the NS model.** With an NS model active, every hop is inferred. The VAD (Silero fixed or adaptive, Energy, Earshot) only gates the model's output: hangover, pre-roll, crossfade and `attenuateDb` apply to the *denoised* signal. In passthrough, closed-gate audio is the NS output, not the raw input. In attenuate, closed-gate audio is the NS output lowered by `attenuateDb`. It never bypasses the model or passes raw input through. With no NS model (VAD only), behaviour is unchanged (passthrough is dry; attenuate lowers dry). Standby (worklet running the model; worker frozen) is unchanged and is the only remaining reason `framesSkipped` grows while NS is on. Mid-run model switch and auto/worklet fallback use the same pipeline, so they inherit this.
- **Why the user heard noise between words with the VAD on:** the previous gate skipped the model in non-speech and mixed in the raw input (default VAD mode is passthrough, and the Voice gate switch is on by default).
- **Model switch:** init no longer silently falls back to the first engine (FastEnhancer-T) when the requested model is lazy or failed to load — it loads the requested id, and if that fails it reports an error (and only then may fall back, with the fallback named). Concurrent `setModel` calls are serialised (a generation counter drops stale lazy loads). `planExecution` no longer sends `inline-stop` immediately before `inline-load` (that cleared the worklet's pending load and could leave the previous model, often FastEnhancer-T, running in the worklet). A switch to the worker always stops the inline pipeline.
- **Panel:** the stats line starts with `active <id>`; the model info line shows `active` vs `selected`, any worklet/id mismatch, and `LOAD ERROR: …`. "model duty" is labelled "gate open". `hops skipped` is labelled with `standby` or `ns-off` when that is why hops were not inferred.
- Tests: `node --test */*.test.mjs` in sdk: 276 pass (box; was 275). New pipeline tests: the NS model runs during VAD-closed periods; a mute NS model with the VAD closed yields silence, not attenuated raw. Headless Chrome: `headless-audio.mjs` (the flaky `suppressAlwaysSkipsNothing` / `framesSkipped > 0` checks are replaced by `nsRunsWhileVadOn` and `suppressAlwaysStillRuns`); `headless-models.mjs` switches every enabled NS model and asserts the active id, latency, output flowing, and that FastEnhancer T vs B do not share the same output spectrum.
- **Install:** `sh audio-nsgate/apply.sh ~/fx-demo3`. Backups `*.bak-audionsgate`.
- **Not checked:** listening on a real microphone and speakers (please do: with the VAD on, silence after speech should be NS-cleaned, not raw noise; every model in the dropdown should take over, which the panel's `active:` line will confirm).

## Audio update: load-status note follows the active model; native-rate wording (29 Nov 2026, delta `audio-loadnote-delta.tar.gz`)

Builds on "Audio update: NS always runs with the VAD" (required; apply.sh refuses without it). Details: `sdk/fx-audio/README.md`. No Mezon-NS weights. No push, no PR.

- **Load-status note is keyed to the selected model.** The trailing "… loaded in N ms" used to keep the previous model's id (for example `dfn3-48k loaded in 336.3 ms` still showing after `dpdfnet2-16k` was selected and active). `S.loadNote` is now `{id, state, ms}` for the picker id only. Every switch clears it. While the new model is fetched: `loading <id>…`. After a fetch: `<id> loaded in N ms`. If it was already in `info.loaded` (or `modelchange` arrives with no new fetch): `<id> cached/already loaded`. A `LOAD ERROR` is shown only when it belongs to the selected id. `modelloaded` / `modelloading` events for a model the user has already left no longer overwrite the note.
- **Other per-model fields.** Worklet "still on <id>" was already gated on a live phase; worklet procMs / load-stall in the execution line now also require a live worklet phase (not `off`). DFN3 LSNR / stage lines only render when the *active* model id is itself a dfn3 engine. "own latency" already came from the selected manifest entry. Lazy models say "already downloaded" once they are in `info.loaded`, otherwise "downloaded on first use".
- **Native-rate note.** "output is limited to ≤8 kHz" was being read as if the output sample rate were 8 kHz. For every non-48 kHz model the line is now derived from the model's rate: `Native 16 kHz: the SDK resamples 48 → 16 → 48 kHz; output stays 48 kHz, but content above 8 kHz is removed` (4 kHz for the 8 kHz models). The existing 8 kHz footnote (the 16 → 8 kHz stage low-passes at ≈3.7 kHz) is unchanged. The same wording is in `sdk/fx-audio/README.md`.
- **Tests:** `node --test` on `sdk/fx-audio/{fx-audio,adaptive,jitter,finish}.test.mjs` and `sdk/fx-core/av-sync.test.mjs`: 72/72 pass (box). `headless-models.mjs` (headless Chrome, box): every enabled NS model became active; after revisiting `dfn3-48k` → `dpdfnet2-16k` (and a few others) the load note matched the active id, no stale `dfn3-48k` string remained on a 16 kHz model, and the native-rate sentence used "output stays 48 kHz, but content above <Nyquist> kHz is removed". All 13 checks passed. `headless-audio.mjs` `modelRateLabels` now asserts the same 16 kHz and 8 kHz wording (not re-run in this delta; the check is updated).
- **Install:** `sh audio-loadnote/apply.sh ~/fx-demo3`. Backups `*.bak-audioloadnote`.
- **Not checked:** listening on a real microphone and speakers (please do: after switching away from DFN3 onto a 16 kHz model, the model-info line should end with that 16 kHz model's own load note, not `dfn3-48k loaded in …`).

## Video model-switch retry, NS status pill, layout, None mode, VAD off by default (29 Nov 2026, delta `switchgrab-delta.tar.gz`)

Builds on "Audio update: load-status note follows the active model" (required; apply.sh refuses without it). No PixelLab vendor edits. No push, no PR.

- **Video `setModel` no longer aborts on a single unusable camera frame.** `feedPending()` in `sdk/fx-video/video-effects.mjs` used `createImageBitmap(video)` to seed the loading model and called `p.fail(error)` on any throw, which cancelled the switch (seen going MODNet → PP-HumanSeg V2 / RVM, with "MODNet keeps running"). The grab is now retried up to 3 times, 25 ms apart (`setTimeout`, not `requestVideoFrameCallback`: `launch()` already re-invokes `feedPending` after each active frame, and 25 ms is a short yield unit tests can wait for). If it still fails with "image source is not usable" / `InvalidStateError`, the switch stays pending and is retried on the next delivered camera frame. Only genuine errors fail the switch: worker/model load failure, a non-unusable grab error, supersession, or a 15 s cap (`SWITCH_FIRST_FRAME_MS`, the same budget as a worker `frame` request and `waitForBackgroundVideo`) waiting for the first composited masked frame. The old model stays active until that first frame (unchanged). The active-model path in `launch()` is unchanged.
- **NS model status pill, same labels and helper as segmentation.** Shared helper `prototype/js/model-state.js` (`setModelState`), used by `#mState` (video) and `#fxaState` (audio). Shared CSS in `prototype/index.html`. Mapping: video already uses `idle`, `downloading`, `preparing`, `switching`, `ready` (and `ready` while the model is live). Audio uses `loading` for fetch/init/takeover (alias of downloading/preparing/switching), `ready` once loaded and while actually processing (maps 'running'/'live' to `ready`), `error` on LOAD ERROR, `off` for "None" or when the NS toggle is off, `idle` before start. The pill is driven by the audio SDK's events and state (`modelloading` / `modelloaded` / `modelchange`, `info.loaded`, `settings.enabled`, active vs selected id), not by the dropdown value alone. Native `<select>` options cannot hold pills, so the state is also written into the option label (e.g. `DPDFNet-2 16 kHz · ready`). Per-option text was not added to the video segmentation `<select>` (not trivial: the page does not track load state per video model).
- **NS "Model" label spacing matches the segmentation row.** The audio model control is no longer a `label.row` with `justify-content: space-between` and a 58% wide select (measured 92.3 px gap). It is now a `.mrow` (`display:flex; gap:8px; align-items:center`) with a tight "Model" label, the select (`flex:1`), and the status pill, same structure as `#model` + `#mState`. After the change the label-to-select gap is 8 px. Screenshots: `/workspace/fx-audio-check/ui-spacing/before-*.png` and `after-*.png`.
- **"None: no noise suppression" is the first option in the NS model dropdown.** It is wired to the existing `setEnabled(false)` / `skipReason: 'ns-off'` path (the NS model stops inferring; audio passes through; the VAD stays usable if enabled). The NS checkbox is kept in sync. Switching back to a model calls `setEnabled(true)` and `setModel(id)` mid-run, without restarting video. The pill shows `off`.
- **VAD / voice gate is off by default.** `VAD_DEFAULTS.enabled` in `sdk/fx-audio/gate.mjs` is `false` (was `true`). The prototype checkbox `#fxaVad` is unchecked on load, and `start()` already passes `vad: {enabled: $('fxaVad').checked}`. Turning it on still works as before. Unit tests that exercise the gate now pass `vadOptions: {enabled: true, ...}`. Headless audio turns the gate on after asserting it started off.

- **Tests:** `node --test` on every `sdk/**/*.test.mjs`: 279/279 pass (box), including 48/48 in `video-effects.test.mjs` (3 new: retries inside one grab, pending across frames then recover, genuine feed error still rejects with "keeps running"). `prototype/test-audio/headless-ns-panel.mjs` (headless Chrome, box): pill goes loading/ready, matches the active id after a switch, None sets pill `off` / `skipReason: 'ns-off'` / audio still flowing / video stats unchanged, then switching back goes `ready` and the model runs. All 12 checks passed. `headless-audio.mjs` and `headless-models.mjs` were updated for the new option and the VAD default (not re-walked in this delta).
- **Install:** `sh switchgrab/apply.sh ~/fx-demo3`. Backups `*.bak-switchgrab`.
- **Not checked:** listening on a real microphone and speakers; Safari / Firefox; a full `headless-audio.mjs` / `headless-models.mjs` re-walk.

## Audio update: skip unused resampling (29 Nov 2026, delta `resample-delta.tar.gz`)

Builds on "Video model-switch retry, NS status pill, layout, None mode, VAD off by default" (required; apply.sh refuses without it). Details: `sdk/fx-audio/README.md`. No Mezon-NS weights. No push, no PR.

- **Unused 48→16 downsampler is skipped.** The shared `Decimator3` (`dsp.mjs`, run from `pipeline.mjs`) now runs only while something consumes 16 kHz samples: a current or fading 16 kHz / 8 kHz lane, the voice gate, or the compare/shadow VAD. The default case (48 kHz model or None, VAD off) no longer runs the 193-tap FIR. `n16` still advances in 3:1 lockstep so a later 16 kHz lane lines up. When a 16 kHz consumer appears, the filter is reset (empty delay line, phase = `n % 3`); the first ~4 ms are settle. VAD history simply resumes with the next full chunk, the same as enabling the gate.
- **None tears the leftover lane down.** The panel's "None: no noise suppression" now calls `setModel(null)` as well as `setEnabled(false)`. The worker accepts a null id and `setEngine(null)` drops the previous 16 kHz / 8 kHz interpolators and 2:1 filters. Switching back to a model mid-run still works and does not restart the video.
- **Latency policy on None (chosen to avoid an audible jump or A/V glitch):** the passthrough lane **keeps the previous model's algorithmic delay A**. The delay and the A/V offset do not jump and are not slewed. Picking a model later uses that model's own A and the existing `switchFadeMs` splice, the same as a model-to-model switch. Starting audio already on None has A = 0. Constant-latency mode is unchanged.
- **Worklet standby no longer re-runs the interpolators.** While the worklet pipeline is `active`, the worker still keeps VAD and model-rate preroll history warm, but it skips the wet/dry interpolators once the model's tail has ended. Leaving standby rebuilds those interpolators (settle is inside the worklet's `workerWarmMs`). Fallback still works; the existing worklet late-quantum test still passes with no click. The shared decimator is also skipped on both sides when nothing consumes 16 kHz.
- **`dsp.mjs` comment:** the header now mentions the 16↔8 kHz pair and that the resamplers also run on the audio thread when execution is `worklet` / `auto`.
- **Tests:** `node --test` on every `sdk/**/*.test.mjs`: 282/282 pass (box; was 279). Three new tests in `fx-audio.test.mjs`: decimator skipped and resumed in phase, `setEngine(null)` drops 16k/8k lanes and keeps A, standby skips interpolators after the tail and fallback stays aligned. `prototype/test-audio/headless-ns-panel.mjs` (headless Chrome, box): all 14 checks pass, including the two new ones (None drops the model, latency stays at the previous model's A — 1023 samples / 21.3 ms after FastEnhancer-B). Switching back to FastEnhancer-T goes live without restarting video. `headless-audio.mjs` and `headless-models.mjs` were not re-walked in this delta.
- **CPU (box only, not a Mac measurement):** full `AudioPipeline.process()` of 1 s of 48 kHz audio, identity model, Node v24.22.1 Linux x64: default 48 kHz + VAD off is 2.439 ms/s with `decimatorPushes === 0`; the same 48 kHz path with the VAD on (decimator running) is 5.957 ms/s; 16 kHz identity + VAD off is 10.856 ms/s.
- **Install:** `sh resample/apply.sh ~/fx-demo3`. Backups `*.bak-resample`.
- **Not checked:** listening on a real microphone and speakers (please do: default FastEnhancer-T with the VAD off should sound the same; pick None after a 16 kHz model — the delay should stay put and there should be no jump; pick a model again without restarting the video; if a light model is running inline, a late-quantum fallback should still be smooth).

## Wasm cache + MIME-resilient streaming load (29 Nov 2026, delta `wasmcache-delta.tar.gz`)

Builds on "Audio update: skip unused resampling" (required; apply.sh refuses without it, and refuses any file that is neither the expected pre-image nor already the new version). No PixelLab vendor edits, `fx-video/pkg/` (wasm-bindgen glue + wasm) untouched. No Mezon weights. No push, no PR.

- **IndexedDB cannot hold a compiled module.** Checked in headless Chrome 156 on the box: `IDBObjectStore.put(WebAssembly.Module)` throws `DataCloneError: Failed to execute 'put' on 'IDBObjectStore': A WebAssembly.Module can not be serialized for storage.` (`postMessage` of a Module to a worker works; the audio worker already hands its compiled Module to the worklet that way). So the working equivalent is used: the verified wasm **bytes** in Cache Storage, compiled from there.
- **One shared loader, `sdk/fx-core/load-wasm.mjs`** (new): `loadWasm(url, {sha256, cacheName, version, log})` -> `WebAssembly.Module` (`loadWasmDetailed` also returns `from: cache|network`, `streamed`, `stored`, `ms`). Cache `fx-wasm`, entry `/__fx-wasm/<name>@<sha256>` (manifest hash), or `<name>@v<version>` when only a version is given; with neither nothing is cached. Storing a new entry deletes the other `fx-wasm` entries of the same name (a rebuilt binary replaces the old one). PixelLab's weight cache (`pixel-lab-models`, `/__fx-models/<file>`) is unchanged.
  - Miss: one fetch, body tee'd: one branch relabelled `application/wasm` into `WebAssembly.compileStreaming` (the Vonage/noise-suppression PR #85/#86 approach: works on CDNs that send `application/octet-stream` / `binary/octet-stream`, no MIME warning), the other buffered and SHA-256 hashed (crypto.subtle has no incremental digest). The Module is returned only on a hash match; a mismatch throws and nothing is instantiated or stored. A streaming-compile failure for another reason is logged (warn) and the buffered bytes are compiled with `WebAssembly.compile`; if that fails too, both errors are in the thrown error.
  - Hit: stored bytes read in one go, re-hashed and compiled in parallel (measured faster than a streamed compile of the cached body); a corrupt / mismatching entry is deleted, warned once, and the file is downloaded normally.
  - No Cache Storage (file:, insecure context, some private modes, Node), `QuotaExceededError` on put, or `navigator.storage.estimate()` free space < 2 x the file (design choice): warn once, load from the network without storing.
- **Wired in:** `fx-audio-worker.mjs` `compileWasm` (main Tract wasm, Tract pulse wasm for DFN3, Earshot VAD wasm); `tract-host.mjs` and `engines.mjs` `EarshotVad.load` URL branches; `fx-inference/tract-cpu.mjs` `loadTract(source, opts)`; `prototype/js/fx/tract.js` `loadTract(url, opts)`; `fx-video/face-worker.js` (passes the sha256 from `fx-inference/models.json`); `fx-video/worker.js` `wasm()` compiles `pkg/pixel_lab_web_bg.wasm` with the loader and passes the Module to the unchanged glue (`module_or_path` accepts a Module) — listed in `PIXELLAB-CHANGES.md`, `adaptations/worker.js.diff` regenerated.
- **Manifests:** `fx-audio/models.json` gains `wasmSha256: {"fx_tract_wasm.wasm": "deef2450…60f2"}` (the pulse and Earshot hashes were already there); `fx-inference/models.json` gains `wasm: {"pixel_lab_web_bg.wasm": {sha256 11a98017…6e3f, bytes 27088801}, "fx_tract_wasm.wasm": {…}}`. A rebuilt wasm needs its new hash in the manifest (the loader refuses a mismatch).
- **Tests:** `node --test */*.test.mjs` in sdk: **296/296** pass (box; was 282): 14 new in `fx-core/load-wasm.test.mjs` (miss, hit, hash mismatch, octet-stream / binary/octet-stream / no type, no caches, SecurityError on open, QuotaExceededError, low estimate, stale eviction, corrupt entry, no-hash/no-version, version key, non-MIME streaming fallback, both-fail, HTTP error, shared concurrent load, a real HTTP server sending octet-stream, source wiring, manifest hashes vs files, tract-cpu over HTTP octet-stream incl. mismatch). `prototype/test-audio/headless-ns-panel.mjs` 14/14 (box, headless Chrome).
- **Measured (headless Chrome 156, box, wasm served as `application/octet-stream`, medians of 5 runs, each a fresh browser process on one profile; time to a compiled Module):** 127.0.0.1 unthrottled: cold (empty cache: download + stream compile + hash + put) / warm (cache hit) = `fx_tract_wasm.wasm` 15.9 MB 166.6 / 48.1 ms; `fx_tract_pulse.wasm` 19.3 MB 239.7 / 56.4 ms; `pixel_lab_web_bg.wasm` 27.1 MB 316.6 / 80.0 ms (the previous buffer-then-compile loader, HTTP cache off: 93.3 / 112.0 / 112.3 ms). Emulated 100 Mbit/s + 20 ms (3 runs): cold 1535.8 / 1850.2 / 2503.2 ms, warm 48.3 / 56.9 / 78.1 ms, previous loader 1473.0 / 1796.9 / 2414.3 ms. So a warm load skips the download entirely; a cold load costs ≈60–200 ms more than the old loader on the box (tee + cache write). Zero MIME warnings in every run; a bare `compileStreaming` of the same response fails with "Incorrect response MIME type". End to end on the test page (SwiftShader WebGPU, every .wasm as octet-stream): all four wasm files stored under their manifest hashes, video glue initialised from the cached Module (rvm-fp32, 215 GPU ops; the live page then stops with the known SwiftShader "frame timed out"), DFN3 loaded, no MIME or loader warnings.
- **Install:** `sh wasmcache/apply.sh ~/fx-demo3` (and the handoff folder). Backups `*.bak-wasmcache`. `RUN_TESTS=1` also runs the unit tests.
- **Not checked:** Safari / Firefox (Cache Storage and compileStreaming exist there; not walked), a real CDN, the Mac's timings, a real GPU.

## Face props batch: all 7 pack props live, flame shader wired, loadPropPack (29 Nov 2026)

Hand tracking was dropped by the owner the same day: everything hand-related that had been started on the build box was reverted from its `*.bak-handtrack` backups (archive on the box: `/workspace/handtrack/dropped-handtrack-1152/`); the Mac never received any of it. `palm/HAND-TRACKING.md` stays as a proposal doc only. **No PixelLab file changed** (`PIXELLAB-CHANGES.md` records "none" for this batch): `compositor.js` already calls `props.encode()` right before `encodeOverlay`, so the flame is drawn inside `PropPass`. No pushes, no PRs.

- **`fx-compositor/prop-pack.mjs` (new):** `loadPropPack(url)` / `parsePropPack(json, base)` read an fx-props/1 `props.json` → `{name, version, license, props[...], skipped[{id, reason}], spec(id), has(id)}`; `listProps(...packs)` gives built-ins + pack props for a picker. Exported from `fx-video/index.mjs` with `packPropSpec`, `PROP_RENDERS`, `FLAME_DEFAULTS`, `PACK_SCHEMA`.
- **Animated stickers:** a sticker can carry `animation {sheet, cols, rows, frames, fps}`; `prop-sticker.wgsl` samples one cell (half-texel clamp), the cell index is a 4-byte uniform write per frame, aspect is per cell.
- **Flame:** `render: 'flame'` (pack `render: 'shader'`) draws `fx-compositor/shaders/flame.wgsl` (byte-identical to the pack's `palm/flame.wgsl`) through `flame-pass.mjs` after the sticker pass, anchored above the forehead: base at 0.975 of the sticker rect, height 0.5624 × rect (matches the sheet). The pipeline builds lazily on the first flame prop; if it fails (e.g. wgsl 404) the 48-frame sprite sheet is drawn instead and `getStats().props.flame = {render: 'sheet', error}`. One shader flame per frame; extra flame props draw their sheet. Live loop 8 s.
- **Pack `neon-abstract` v1.2.0:** flame offset (0, −1.08) fw scale 1.1 (was −0.78 / 0.55), tract-logo (0, −0.55) fw scale 1.0 (was −0.85 / 0.7), tuned on the sample clip from the real SDK output; README/manifest updated; `validate.mjs` also checks `packPropSpec` on every face prop.
- **Test page:** Props → the select has a "neon-abstract pack" group (loaded with `loadPropPack`; labels say 2D / 3D / animated sheet / WGSL shader, ⚠ on tract-logo); scale/offset sliders apply on top of the pack values; `?props=<pack id>` preselects (e.g. `?props=flame`); the stats line shows `flame: WGSL shader WxH` or `sprite sheet fallback (reason)`. Greyed rows: "Flame follows audio level — not wired", "Props on the palm (hand tracking) — dropped".
- **Tests:** SDK suite 317/317 on the box (309 SDK, was 296: +13 new in props-anim 4, prop-pack 3, prop-pass-flame 4, flame-pass 2; plus the pack's 8 palm tests); pack `validate.mjs` passes.
- **Live run (box, headless Chrome, lavapipe = SOFTWARE GPU on CPU, mediapipe face model, sample720 1280×720; NOT real-GPU numbers):** every prop loaded from the pack and drew with the face tracked. Composite median per phase: none 335 ms, visor 325, glitch 334, aura 330, icosphere 337 (4 draws), ribbon 357 (9 draws), flame shader 329 (quad ≈200×200 px), tract-logo 338; page output 2.0–2.7 fps throughout; props CPU encode 0.02–0.05 ms. Fallback run (flame.wgsl 404): sheet drawn, stats show the error. Software-GPU frame cost is dominated by the background/matting path, so the props' GPU cost is not separable here.
- **Previews:** `reference/faceprops-live/faceprops-live.mp4` (+ `.gif`, `props-contact-sheet.png`).
- **Not done:** audio-reactive flame, hand/palm anchoring (dropped), real-GPU timing, placement on a live webcam / other faces, Mac browser walk-through.
- **Backups:** `*.bak-faceprops`.

## Audio flame: the flame follows the call audio level (29 Nov 2026)

Builds on "Face props batch". **No PixelLab file changed** (`PIXELLAB-CHANGES.md`: "Audio flame batch: none"): the level rides the existing `props` `set` message as `{level}` with no id. No new runtime, no model; Tract stays the only runtime. No pushes.

- **Level (`sdk/fx-core/audio-level.mjs`, new):** read-only `AnalyserNode` tap on an audio track (normally the processed fx-audio output; never routed to the speakers, so track in / track out), RMS over 1024 samples, −50…−12 dBFS → 0…1, time-based one-pole follower with 40 ms attack and 350 ms release. Derived from the pack's `palm/audio-level.mjs` (kept for reference).
- **SDK API (`fx-video/video-effects.mjs`):** `fx.followAudioLevel(track, {context, attackMs, releaseMs, floorDb, ceilDb, intervalMs, label})` (null stops), `fx.setPropLevel(level)` (manual), `getStats().props.audio = {following, source, level, db, sends}`. Reads every 33 ms; sends to the video worker only while a prop has `audioReactive.enabled`, at most every 33 ms and only on a change ≥ 0.01 (or landing on 0).
- **Prop option `audioReactive`** (render 'flame' only; `AUDIO_REACTIVE_DEFAULTS`): `{enabled, sensitivity 1, height 0.45, brightness 0.5, core 0.8, embers 1, sheetScale 0.35, sheetRate 1, attackMs 40, releaseMs 350, floorDb -50, ceilDb -12}`. L = clamp(level × sensitivity, 0, 1).
- **Shader (`fx-compositor/shaders/flame.wgsl`, `flame-pass.mjs`):** uniform 80 → 112 bytes (level + 4 gains). Height × (1 + height·L), width × (1 + 0.4·height·L), brightness × (1 + brightness·L), glow × (1 + 2·brightness·L), core × (1 + core·L), embers × (1 + embers·L, max 48). L = 0 gives the exact idle loop (unit-tested: all audio uniforms 0). The SDK wgsl is now a superset of the pack's `palm/flame.wgsl`.
- **Sheet fallback (`prop-pass.mjs`):** grows × (1 + sheetScale·L) about the flame base and plays × (1 + sheetRate·L) on its own clock (no frame jumps). `getStats().props.flame` gains `audio`, `level` (as drawn) and `audioLevel`.
- **Pack `neon-abstract` v1.3.0:** flame entry gains `audioReactive` (off by default); `validate.mjs` checks it; README section; `listProps` reports `audioReactive`.
- **Test page:** Props → pick the Flame → "Flame follows audio level" (real toggle, was greyed) + "Audio sensitivity" (0.25–4×). It follows the Audio section's processed output (`window.__fxAudio.outTrack`), re-checked every second (a restarted audio gets a new track); the note says "Waiting for audio: press Start audio…" until then; the stats line shows `audio level` and `dBFS → level`. URL: `?props=flame&audioFlame=1&sens=150`.
- **Tests:** SDK suite 326/326 on the box (318 SDK, +9: `fx-core/audio-level.test.mjs` 3, `fx-compositor/audio-flame.test.mjs` 6; plus the pack's 8 palm tests); pack `validate.mjs` passes.
- **Live run (box, headless Chrome, lavapipe = SOFTWARE GPU on CPU; mediapipe; sample720; "microphone" = Chrome's fake capture device playing a test clip cut from the VCTK p225 sample with normal / +6 dB / −16 dB speech and 3 s silences; FastEnhancer-T in fx-audio):** the level followed the speech (shader run, 46 s: median 0.27, p90 0.86, max 0.99; 0 in the silences), 483 level messages in 46 s, flame stayed on the shader; turning the toggle off returned the level to 0. Composite median 339 ms with audio on vs 372 ms in the 8 s off phase, page output 2.0–2.2 fps — software-GPU numbers; props CPU encode 0.05 ms. Fallback run (flame.wgsl 404): sheet drawn, level median 0.32, max 1.0. The flame's tip is cut by the top of the frame in this clip, so the height change is only partly visible; width, brightness, core and embers are visible.
- **Previews:** `reference/audioflame-live/audioflame-live.mp4` (shader, with the processed audio, real time), `audioflame-fallback.mp4`, `audioflame-contact-sheet.png` (quiet / mid / loud / off, both renders).
- **Not done:** real microphone / Mac browser walk-through, real-GPU timing, tuning of the gains on real calls, other audio sources than fx-audio's output on the page (the API takes any audio track).
- **Backups:** `*.bak-audioflame`.

## Tract Item 3: allocation-free synchronous run (29 Nov 2026)

Scope is the AudioWorklet run path. No PixelLab file changed. Nothing was pushed to sonos/tract. Prepared-plan load is not in this pass (plan serialisation is a separate change, and any stall change has to be remeasured; no new timing is claimed).

- **Tract (`core/src/plan.rs`)**, sonos/tract `b4d723d`, local only: `reset_state` and `run_reuse`. Patch: `sdk/fx-audio/tract-pulse-wasm/patches/0001-inplace-reset-and-run-reuse.patch`. Checkout: `/Users/CZoli/coding/tract-fx-item3` (detached, uncommitted). Item 2's export/import patch was not applied.
- **Both C ABIs** (`sdk/fx-audio/tract-pulse-wasm`, `build/rust/fx-tract-wasm`): input slots are `Arc<Tensor>` filled once at load. `fx_run` passes `TValue::from_const` (an `Arc` clone, not a float clone) through `run_reuse` and copies results into pre-sized output `Vec`s. `fx_reset` calls `reset_state` and does not rebuild the session or the slots. `fx_bind_input` / `fx_bind_output` accept the slot pointer or null at the slot length and reject anything else. A passthrough source and a pulsed identity, after warmup, allocate nothing on `reset`+`run` (`cargo test --profile alloc-test --test steady_hop`: 3 passed). Real conv/matmul kernels still allocate their own output tensors inside tract; that is outside the slot path.
- **JS host** (`sdk/fx-audio/tract-host.mjs`, `sdk/fx-inference/tract-cpu.mjs`): one `Float32Array` view per slot, recreated only when `memory.buffer` changes or an output length changes.
- **Worklet** (`sdk/fx-audio/fx-audio-worklet.js`): one quantum buffer (`inl.blk`), posted without a transfer list so the next quantum reuses it.
- **Wasm rebuilt** (simd128, `getrandom_backend=custom`, release LTO) and hashes updated in `sdk/fx-audio/models.json` and `sdk/fx-inference/models.json`: `fx_tract_wasm.wasm` `ddc7aa85b19c384bd55b5a6655c7f72327af5963072537f662855a9b991df594` (16018417 bytes), `fx_tract_pulse.wasm` `2ff108dfa5d8ac24148d02b5bfd28ed2f4f9a2d3cc99aeab7f9076f0118f7ef6` (17394966 bytes).
- **Not a git checkout.** `~/fx-sdk-handoff` has no `.git`, so there is no branch and no pull request. The diff lives in that tree.

## Tract Istft and state APIs: the audio path uses merged sonos/tract #3576 and #3584 (30 Nov 2026)

Items 1 and 2 of `TRACT_IMPROVEMENTS.md` are merged upstream and now used. Nothing was pushed, branched or commented anywhere; #3585 (still open) is not used. No PixelLab or fx-video file changed.

- **Tract:** both audio wasm binaries build from sonos/tract **main `b6734741fe97c4277a86a4b9451d8688867dc031`** as a git dependency, with no local patch (`patches/` kept as history). Includes [#3576](https://github.com/sonos/tract/pull/3576) (Istft with Vorbis / sqrt-Hann / Hann OLA, core + NNEF + pulse; merged 29 Nov 2026 13:26 UTC) and [#3584](https://github.com/sonos/tract/pull/3584) (`SimpleState::export_state` / `import_state` / `reset_state`; merged 30 Nov 2026 11:29 UTC). Record: `sdk/fx-audio/tract-pulse-wasm/BUILD.json`.
- **C ABI (both binaries):** `fx_load_istft(nfft, hop, window, norm)` builds a pulsed Istft session (one onesided `[F, 2]` frame in, `hop` samples out, OLA tail in its OpState); `fx_spawn` (second session of a plan); `fx_state_export` / `fx_state_import` / `fx_state_free` (blob ids); `fx_reset` = `reset_state`. `fx_run` now uses `SimpleState::run` (`run_reuse` was the local patch).
- **Upstream shape limits:** the state blob is an in-memory object with a weak link to its plan and no byte form, so snapshots work only inside one wasm instance (not worklet ↔ worker). Another plan's blob is rejected (tested). `reset_state` on a session that never ran panics on main (the guard is in #3585); the wrapper drops such a session instead (Rust test `reset_before_first_run_and_after_import_does_not_panic`). Without `run_reuse`, a 5-input steady hop makes 2 small allocations (`steady_hop.rs`, `SPILLS = 2`, measured; was 0 with the local patch). Single-input hops are still allocation-free.
- **JS:** `tract-host.mjs` adds `istft()` and per-session `saveState` / `loadState` / `freeState` / `spawn`; it needs `fx_load_istft` (no old-wasm fallback: it would need the deleted JS `irfft`, and the manifests pin the new hashes). `engines.mjs` gains `StftEngine` (GTCRN sqrt-Hann + window-product, FastEnhancer and UL-UNAS Hann + window-product, DPDFNet Vorbis + none, DTLN rect with hop = N); engines return one finished hop (`hopOut`). `dfn3.mjs` synthesises through a Vorbis scale-N Istft; a silent hop returns zeros without touching it; `saveState` covers the 3 graphs, the Istft and the JS norms. `pipeline.mjs` `ModelPath` takes the finished hop; replay / skip / error paths call `resetOla`. **Deleted:** `dsp.mjs` `irfft` and every JS OLA buffer and normalisation. Analysis (window + rfft) stays in JS.
- **Unchanged:** switch crossfade; NS always runs with the VAD; light NS models default to `auto`; `load-wasm.mjs` cache keying (new hashes). Preroll replay stays for model switches (blobs cannot cross wasm instances, and replay warms on recent audio). `CarriedSession` and Silero state are model inputs/outputs, not Tract OpState, so their snapshots remain JS copies.
- **Measured equivalence (build box, Node 24.22.1):** real pipeline, first 12 s of `prototype/audio-samples/noisy-speech-48k.wav` with 0.5 s digital silence at 6.5–7.0 s, two scenarios (always on; standby 3–5 s and NS off 8.5–10 s). Old JS + new wasm is bit-identical to old JS + old wasm (18/18). New vs old, max |diff| / SNR: dfn3-48k 1.19e-7 / 139.6 and 141.6 dB; dpdfnet2-16k 2.98e-8 / 139.8 and 4.47e-8 / 142.8 dB; dpdfnet2-48k-hr 4.47e-8 / 139.2 and 141.9 dB; dpdfnet2-8k 4.47e-8 / 139.7 and 143.0 dB; dtln-16k 4.47e-7 / 123.0 and 3.86e-7 / 125.7 dB; fastenhancer-b-48k 5.96e-8 / 138.7 and 140.8 dB; fastenhancer-t-48k 5.96e-8 / 138.6 and 141.5 dB; gtcrn-16k 2.98e-8 / 140.0 and 143.5 dB; ulunas-16k 4.47e-8 / 138.8 and 141.7 dB. 0 model errors. Float32 rounding order only. Rerun: `node sdk/fx-audio/tools/ab-run.mjs <abs sdk root> <out>` then `ab-diff.mjs <old> <new>`.
- **Wasm:** `fx_tract_pulse.wasm` 18031338 bytes (was 17394966, +636372), sha256 `19eb035cb97729c2966e29ac65eb271ca505412dbd1778cb3f83b58a459712f5`; `fx_tract_wasm.wasm` 18025050 bytes (was 16018417, +2006633: it now links tract-pulse for the streaming Istft), sha256 `71f7fb519473e1d37e8187bc991116e79dd7b1ba5d38f9649ec9c2efce1b3484`. Manifests updated (`sdk/fx-audio/models.json`, `sdk/fx-inference/models.json`).
- **Tests:** new `sdk/fx-audio/tractapi.test.mjs` (5: Istft vs the old JS formulas for the four window/norm pairs the SDK uses at N 320/512/960/1024 (≤ 2e-6 relative), session state round trip and plan check, snapshot/restore on real audio for gtcrn-16k and dfn3-48k, no JS irfft/OLA left), Rust `tests/tractapi.rs` (4). Box: SDK suite 326/326 (was 321/321 for this tree with the old code); cargo 3 + 4 pass; `headless-models.mjs` 13/13 checks, all 15 enabled models active with no load error.
- **Backups:** `*.bak-tractapi`.

## 30 Nov 2026 — iPhone Safari fps drop: inference duty cycle

**Cause (measured on iPhone 16 Plus Safari, 1280×720):** continuous back-to-back masks saturate the GPU; `maskQueueMs` climbs ~2× after a few seconds while live GPUBuffer/wasm counts stay flat; idle without destroy recovers. Not the November texture leak; not a one-time shader compile.

**Duty-cycle attempt (rejected on phone):** soft budget 28 ms + 400 ms recovery pulses engaged immediately on RVM (`recoverPulses` ≈ mask count, outFps ~8–15). Reverted.

**Adaptive R (rejected by owner):** removed; R stays auto.

**Contention skip (rejected on phone, contend1):** skipping compositor draws while `mask.busy` left `maskQueueMs` climbing (about 36 ms to 60+ ms) and output about 28 fps to 17 fps. `compositeMs` stayed about 9–15 ms. Removed.

**f16 accumulation (on the phone, not yet measured):** the fp16 RVM file was prepared with f32 conv/matmul accumulators. Local wasm from 7585828, built on this Mac in 2m 01s (68 crates), sets `TRACT_WGPU_ALLOW_F16_ACCUMULATION` while that fp16 graph is prepared. fp32 RVM is unchanged. Ratio stays auto. `pixel_lab_web_bg.wasm` 27747363 bytes, sha256 `9ab8d46cc7ea28d60057eb6faf64de70129f37acb45ea4b3e7cb042678ff41ed`.

## Playground: remove dropped and unimplemented controls (3 Dec 2026)

The sample page no longer shows controls the code already marked as dropped, backlog, or placeholder. Working features and the owner's defaults are unchanged: RVM fp16 (`rvm`) stays the default, Smooth mask edges stays off, Hold uncertain mask stays hidden for RVM, R stays auto, voice gate stays off, Move mask with camera stays unchecked, cooperative matrices stay opt-in, flame audio-follow stays off, logo and props stay off until Show.

- **Removed, `prototype/index.html`:** the Props row "Props on the palm (hand tracking)" (`disabled`, tag `dropped`). Hand tracking was dropped by the owner on 29 Nov 2026; `palm/HAND-TRACKING.md` is a proposal only. The checkbox had no id and no script. The `.tag.nom` rule went with it (only that row and the Provider heading used it).
- **Removed, `prototype/index.html`:** the whole Provider section, tagged `fx-adapters: backlog`. LiveKit, Vonage and Twilio options were `disabled` and labelled "not on main"; Agora was `disabled` and labelled "maybe/later". "Local loopback (this page)" was the only enabled option and nothing in `prototype/js` read `#provider` (the page always runs locally). The note said "No connection is made to any provider."
- **Removed, `prototype/PATCHES.md`:** the file was the single line `PATCHES placeholder` and was not loaded. The comment in `prototype/js/fx/gpu-session.js` (legacy, not loaded by the page) no longer points at it.
- **Not removed:** logo overlay blend Alpha / Multiply / Soft light (implemented in `overlay.wgsl`). The "FX placeholder" logo option is a generated transparent logo, not a stub. `sdk/demo` WebGL2 session stays. No `importExternalTexture` toggle was on this tree. Palm blocks in `neon-abstract/props.json` stay as proposal data; `packPropSpec` ignores them and the face-anchored flame and tract-logo still load.
- **Left untouched on purpose:** `sdk/fx-compositor` prop blend and occlusion (`PROP_BLENDS`, `multiply` / `soft-light`, `occludeByMask`, and their tests) and the clown wig / spring code. Those are not playground controls, and other branches are changing them.
- **Docs:** `HANDOFF.md`, this file, `sdk/fx-video/README.md` (the "not built" hand-tracking line now says the playground has no control for it). No PixelLab file changed. No model weights changed.

## 3 Dec 2026 — prop blend multiply (face paint and 3D mesh)

**Face paint and mesh.** `blend: 'multiply'` is accepted for `facepaint` and for 3D mesh props (`render` not `fur`). Stickers and fur still throw "not built yet". `soft-light` and `occludeByMask: 'front'` are unchanged.

**How it composites.** A separate pipeline per path uses fixed-function blend `srcFactor: 'dst'`, `dstFactor: 'zero'` (result = source × destination). The fragment shader writes `mix(1, colour, alpha)`, the same factor as the logo overlay's multiply (`base * mix(1, paint, a)`), so white paint and zero alpha leave the framebuffer unchanged. No copy of the scene. Face-paint multiply does not apply the synthetic shade or the 1.06 gain (those darken the paint itself). Mesh multiply uses the albedo (texture × material colour), not the Lambert term, so the picture's own shading shows through. Depth test and depth write stay as for an opaque mesh, so overlapping strands do not stack the multiply to black.

**Angine white hair.** The dotted mask (`angine-white-face`) has no hair in the texture (white base, black dots, gold $, gold lips) and stays `alpha`: multiply of white would erase the mask. The hair is the ochre yarn-curtain meshes `angine-white-braids` (in front) and `angine-white-braids-back` (`occludeByMask: 'behind'`). Both builtins are now `blend: 'multiply'`. Hat, nose and the black look stay alpha.

**Page.** Props section: "Face paint blend" (Alpha / Multiply), enabled for Clown and Angine white, default Alpha. `?paintBlend=multiply` selects it. Angine yarn hair does not follow that control; it always multiplies.

**Tests.** `./test.sh` on this machine (Node v22.23.5, 3 Dec 2026): 352 tests, 341 pass, 10 skip, 1 fail. The failure is `warmed pulsed hop allocates no JS heap buffers` (`ENOENT` on `prototype/weights/audio/dfn3_enc.onnx`), a weight that is not in this tree. Prop tests covering multiply (`props.test.mjs`, `prop-pass.test.mjs`, `angine.test.mjs`) passed.

## Clown wig hair sway (3 Dec 2026)

Fur on `clown-wig` lags a head turn or tilt, then springs back to rest. The rigid Angine nose spring is not used: that rotates the whole mesh. Sway is one lag rotation (model space) stepped on the CPU (`swayStep`) and applied in the existing fur vertex shader, weighted by shell height so the root shell stays on the scalp. Behind-the-person occlusion and the fur shells are unchanged (same instanced draw).

- **Default:** on, for `clown-wig` only. `sway: null` or `sway: false` turns it off. `SWAY_DEFAULTS`: strength 1.6, stiffness 36, damping 5.5, maxDeg 40, deadzoneDeg 0.08. The offset is `cross(angle, strand)` times `smoothstep(0.5, 1, shell height)`, so the scalp and the inner shells stay put. The mesh model matrix is the rigid head pose. Strand length scale `fur.length` is 1.35 on the clown wig (1 on a generic fur prop). Design settings, not tuned on a camera.
- **Page:** Clown section, "Hair sway" (on). `?sway=0` turns it off. The props line shows the lag in degrees.
- **Measured (Node v22.23.5, this agent VM, 3 Dec 2026):** `swayStep` 0.0039 ms per call (1000 steps). On `clown-wig.glb` the longest authored strand is 3.36 cm, drawn at 4.54 cm (×1.35). At a 40° lag the largest tip move is 2.77 cm; shell height 0 and 0.5 move 0 cm. GPU time not measured (no extra draw). Not walked in a browser.
- **Files:** `sdk/fx-compositor/props.mjs`, `prop-pass.mjs`, `shaders/prop-fur.wgsl`, `sway.test.mjs`; `sdk/fx-video/gpu-client.js` and `adaptations/gpu-client.js.diff`; `prototype/index.html`, `prototype/js/app.js`, `test.sh`.
- **Tests:** `sdk/fx-compositor/sway.test.mjs`. `./test.sh` checks `prototype/js/*.js` with `node --input-type=module --check` (stdin; Node refuses `--input-type` on a file path) before the suite, and `sdk/fx-video/page-syntax.test.mjs` does the same. A stray backtick in the props stats line stopped the page from loading; that backtick is removed.
- **Suite when this was first measured:** 357 tests, 346 pass, 10 skipped, 1 fail. The fail is `warmed pulsed hop allocates no JS heap buffers` (`prototype/weights/audio/dfn3_enc.onnx` missing); that path was not changed.

