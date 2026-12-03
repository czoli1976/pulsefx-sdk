# FX SDK — handoff

Prepared 29 Nov 2026 (UK time) from the owner's installed working tree `~/fx-demo3` on the Mac, after the "skip unused resampling" delta.
Code files were checked by SHA-256 against the build box mirror before copying (all SDK and page code matched).
This document summarises and points to the existing docs; where they disagree, **the newest wins**: `sdk/fx-audio/README.md`,
`sdk/fx-video/README.md`, `CHANGES-BATCH.md` (newest sections at the bottom) are current; parts of `sdk/README.md` are older (see "Known issues").

---

## 1. What this is

A browser **track-in / track-out effects SDK** plus a sample/test page:

- **Video** (`createVideoEffects`): person segmentation / matting on WebGPU through **tract-wgpu** (PixelLab's `Segmenter`), background
  blur (low / high / custom strength), colour, still image or looping video background; **head-locked props** (2D stickers, small GLB meshes)
  driven by a CPU face tracker (BlazeFace + MediaPipe face landmarker as ONNX on tract wasm); a **logo overlay** pass. Live model switching
  keeps the same output `MediaStreamTrack`.
- **Audio** (`createAudioEffects`): **noise suppression** (FastEnhancer, GTCRN, DTLN, UL-UNAS, DPDFNet, DeepFilterNet3) and an optional
  **VAD / voice gate** (Silero v6.3 fixed or adaptive, Energy VAD, Earshot v2), 48 kHz in / 48 kHz out, AudioWorklet + Worker, adaptive jitter buffer.
- **Stats / inspection**: `getStats()` on both, the page's inspector meters, GPU-busy sparkline, audio budget float, A/V delay readout.

`getUserMedia`, WebRTC and the call SDK (Twilio / Vonage / LiveKit …) stay page-side: you hand the SDK a track and publish the track it returns.

## 2. Architecture

```mermaid
flowchart LR
  subgraph Page["Page (prototype/)"]
    CAM["Camera / sample video track"] --> VFX
    MIC["Mic / sample clip -> 48 kHz AudioContext"] --> AFX
    UI["index.html + app.js + audio-panel.js<br/>model-state.js pills, audio-scope.js"]
  end
  subgraph fxvideo["sdk/fx-video (createVideoEffects)"]
    VFX["video-effects.mjs<br/>frame pump, live setModel, stats"] -->|bitmaps| W1["worker.js (PixelLab)<br/>tract-wgpu Segmenter (pkg/)"]
    W1 --> COMP["compositor.js (PixelLab)<br/>mask-mix, blur, motion.js, background, overlay"]
    COMP --> PROPS["fx-compositor/prop-pass.mjs"]
    VFX --> FW["face-worker.js<br/>tract wasm CPU: BlazeFace + landmarker,<br/>solvePnP, One Euro"]
    FW -->|head pose| PROPS
    VFX -.switch.-> W2["second worker.js<br/>loads new model"]
  end
  subgraph fxaudio["sdk/fx-audio (createAudioEffects)"]
    AFX["index.mjs"] --> WL["fx-audio-worklet.js<br/>I/O, jitter buffer, inline execution"]
    WL <-->|MessagePort quanta| WK["fx-audio-worker.mjs<br/>tract wasm, engines.mjs, pipeline.mjs"]
    WK --> PIPE["pipeline.mjs: Decimator3 48->16,<br/>lanes, gate.mjs, adaptive.mjs, dsp.mjs"]
  end
  subgraph core["sdk/fx-core + fx-inference"]
    BP["backend-picker.mjs"] --- LOG["logger.mjs"]
    AVS["av-sync.mjs"] --- INSP["inspector.mjs"]
    MS["fx-inference/models.json + model-select.mjs"]
  end
  COMP --> OUT["processed video track"]
  WL --> AOUT["processed audio track"]
  VFX --- MS
  AFX --- AVS
  VFX --- AVS
```

- **fx-core**: backend picker (inference `auto|webgpu|wasm`, compositor `auto|webgpu|webgl2|cpu`, see `sdk/fx-core/BACKENDS.md`), logger,
  frame pump, frame rate, A/V sync (`av-sync.mjs`, BT.1359 window), inspector meters (from PixelLab), Firefox completion poll,
  cooperative / subgroup-matrix detection, video-source release rules (see `sdk/COMPATIBILITY.md`).
- **fx-inference**: `models.json` (segmentation manifest, schema 1, see `MANIFEST.md`), `models.mjs` (builds PixelLab's `MODELS` table from it),
  `model-select.mjs` (family/size/precision selection, per-model defaults), face session/tracking, tract CPU host.
- **fx-video**: the public video entry (`index.mjs`), `video-effects.mjs` (our wrapper), and PixelLab's `worker.js`, `compositor.js`, `gpu-client.js`, `motion.js` (adapted, see PIXELLAB-CHANGES).
- **fx-compositor**: blur plan, overlay, props + `prop-pass.mjs`, GLB reader, WGSL/GLSL shaders, mask hold, pairing; a WebGL2/CPU session used by `sdk/demo` only (PixelLab's compositor has no WebGL2 path).
- **fx-audio**: see section 9.
- **Workers / worklet**: segmentation worker(s) (one per model during a switch), face worker, audio worker, AudioWorklet.

## 3. Folder map

| path | what |
|---|---|
| `HANDOFF.md`, `AGENTS.md` | this doc; the short rules file for Cursor's agent |
| `TRACT_IMPROVEMENTS.md` | Tract improvement requests for Cursor's agent (local patches only; no PRs unless the owner asks) |
| `run.sh`, `test.sh` | serve the page; run unit tests (added for the handoff) |
| `CHANGES-BATCH.md` | full change history (Mac copy, newest at the bottom) |
| `sdk/README.md`, `sdk/COMPATIBILITY.md` | SDK overview (partly stale), browser workaround matrix |
| `sdk/fx-core/` | backends (`BACKENDS.md`), logger, av-sync, inspector, frame pump, video source |
| `sdk/fx-inference/` | segmentation manifest (`models.json`, `MANIFEST.md`), model selection, face session/track |
| `sdk/fx-video/` | `index.mjs` public API, `video-effects.mjs`, PixelLab worker/compositor/motion/gpu-client, `pkg/` (prebuilt tract-wgpu wasm), `adaptations/*.diff`, `PIXELLAB-CHANGES.md`, `write-build-json.mjs`, `README.md` |
| `sdk/fx-compositor/` | overlay, props, prop pass, blur plan, shaders |
| `sdk/fx-audio/` | audio SDK, `models.json` (schema 2), `README.md`, `NOTICE-THIRD-PARTY.md`, `tools/`, `test-fixtures/`, `tract-pulse-wasm/` and `earshot-wasm/` Rust crates |
| `sdk/vendor/pixellab/` | **unchanged** PixelLab sources (reference for the diffs) |
| `sdk/public/` | sample call videos (`samples/manifest.json`), props (GLB + stickers, CC0), fixtures, a background |
| `sdk/demo/` | older standalone compositor demo (`node demo/server.mjs`, port 8734) |
| `prototype/` | **the sample/test page**: `index.html`, `js/app.js` (video), `js/audio-panel.js`, `js/audio-scope.js`, `js/model-state.js`, `js/side-handle.js`, `serve.py` |
| `prototype/wasm/` | `fx_tract_wasm.wasm` (tract CPU, face + audio), `fx_tract_pulse.wasm` (tract-pulse, DeepFilterNet3), `fx_earshot.wasm` |
| `prototype/weights/` | segmentation ONNX (served as `/fx-video/models/*`), `face/` (+ `PROVENANCE.md`), `audio/` |
| `prototype/audio-samples/` | noisy/clean test clips, `samples.json`, `README.md`, `src/` generators |
| `prototype/backgrounds/` | still and video backgrounds |
| `prototype/test-audio/` | headless Chrome checks + `shots/` |
| `prototype/js/fx/`, `prototype/js/workers/seg-worker.js`, `tools-extract.py`, `PIXELLAB-PORT.md`, `index.html.audio.patch` | legacy / historical, not loaded by the current page |
| `build/rust/fx-tract-wasm/` | source of `prototype/wasm/fx_tract_wasm.wasm` (copied from the build box, was not in `~/fx-demo3`) |
| `reference/unified-controls-mockup/` | design mockups only (not wired into the page): unified Off+options blocks, status pills beside dropdowns, red "live" pill |

## 4. Run the sample page

```sh
./run.sh 8745            # any free port; 8735 is the usual one (the old ~/fx-demo3 server may already hold it)
open http://localhost:8745/prototype/
```

`run.sh` sets `FX_SDK_ROOT` to `./sdk` and starts `prototype/serve.py` (Python 3, stdlib only, binds 127.0.0.1). Without `FX_SDK_ROOT`,
`serve.py` defaults to `/workspace/fx-sdk-main` (a build-box path) and the SDK modules will 404. The server sends COOP `same-origin`,
COEP `require-corp`, CORP `same-origin` (cross-origin isolation), supports single-range HTTP 206 for video backgrounds, maps
`/fx-video/models/*` to `prototype/weights/*`, and refuses `mezon*` and `weights/local-only/`.

Browser: Chrome or Edge with **WebGPU** (also in workers) for video; `shader-f16` for the Longpipe models and the fp16 RVM (without it, `rvm` resolves to `rvm-fp32`).
Audio needs an `AudioContext({sampleRate: 48000})` (the page creates it) and AudioWorklet. Camera/mic need localhost or HTTPS.
Firefox/Safari: see `sdk/COMPATIBILITY.md`; not walked end to end. Hard-refresh after changing files (`Cache-Control: no-cache` is sent, but workers can be sticky).
Segmentation models with a full `https://` URL in `models.json` (MediaPipe, RVM fp32) are fetched from Hugging Face on first use and cached in the Cache API `pixel-lab-models`.
Every wasm (video `pkg/pixel_lab_web_bg.wasm`, `fx_tract_wasm.wasm`, `fx_tract_pulse.wasm`, `fx_earshot.wasm`) loads through `sdk/fx-core/load-wasm.mjs` and is kept in Cache Storage `fx-wasm` (see section 14, "Wasm loading"); clear it in DevTools > Application > Cache storage.

## 5. Tests

```sh
./test.sh                # = cd sdk && node --test */*.test.mjs
```

| suite | last known result | where / when |
|---|---|---|
| unit, same (Tract Istft/state switch) | **326 / 326 pass** (box replica of this folder; 321 / 321 with the previous code) | build box, Node 24.22.1, 30 Nov 2026 |
| `headless-models.mjs` (Tract Istft/state switch) | **13 / 13 checks**, all 15 enabled NS models active, no load error | build box headless Chrome, 30 Nov 2026 |
| unit, `sdk/*/*.test.mjs` | **296 tests: 290 pass, 6 skipped, 0 fail** (run in this handoff folder, after the wasm-cache delta; was 282 / 276) | owner's Mac, Node 24.18.0, 29 Nov 2026 |
| unit, same | **296 / 296 pass** (with research references and ffmpeg present; box replica, after the wasm-cache delta; was 282 / 282) | build box, 29 Nov 2026 |
| `prototype/test-audio/headless-ns-panel.mjs` | **14 / 14 checks** (re-run against a box replica of this handoff layout served by `serve.py` with `FX_SDK_ROOT=./sdk`) | build box headless Chrome, 29 Nov 2026 |
| `headless-models.mjs` | 13 / 13 checks (every enabled NS model became active) | build box, 29 Nov 2026 (load-note delta); updated since, not re-walked |
| `headless-audio.mjs` | all checks except the flaky `suppressAlwaysSkipsNothing` race check (later replaced by `nsRunsWhileVadOn` / `suppressAlwaysStillRuns`) | build box, 29 Nov 2026 (finish / nsgate deltas); updated since, not re-walked |
| `headless-finish.mjs` | 19 / 19 | build box, 29 Nov 2026 (finish delta) |

The 6 skips on the Mac: two tract-vs-native parity tests (research references live on the build box in `/workspace/fx-audio-check`),
DPDFNet vs StreamEnhancer (needs `/tmp/parity`, from `tools/make-parity-input.py` + `tools/ref-dpdfnet.py`), Earshot vs native crate
(needs `tools/parity-earshot` inputs), two face-tracking tests (need `ffmpeg`).

**Headless page checks** (`node prototype/test-audio/<name>.mjs [port] [outDir]`, default port 8747) start a server separately (`./run.sh 8747`).
They currently hard-code build-box paths: `createRequire('/workspace/fx-mockup/pptr/package.json')` for `puppeteer-core` and
`executablePath: '/usr/bin/google-chrome'`. On a Mac: `npm i puppeteer-core` somewhere, point those two lines at it and at
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. The box runs them with SwiftShader (software WebGPU), so video
timings there are not representative; the full live video page does not start on SwiftShader ("frame timed out").

## 6. Rebuilding the wasm

Video (`pixel_lab_web`) is stock sonos/tract. The two Tract CPU wasm binaries are plain sonos/tract **main `b6734741f`** (30 Nov 2026), pulled as a git dependency at that rev; there is no local patch. Nothing is pushed to sonos/tract. `sdk/fx-audio/tract-pulse-wasm/BUILD.json` records the commit, toolchain, sizes and hashes.

That commit includes [#3576](https://github.com/sonos/tract/pull/3576) (Istft with Vorbis / sqrt-Hann / Hann OLA, core + pulse) and [#3584](https://github.com/sonos/tract/pull/3584) (`SimpleState::export_state` / `import_state` / `reset_state`). [#3585](https://github.com/sonos/tract/pull/3585) (`run_reuse`, reset guard) is still open and is **not** used: `fx_run` uses `SimpleState::run` (2 small allocations per hop for a 5-input model, measured in `tests/steady_hop.rs`), and the wrapper drops a never-run session instead of calling `reset_state` on it (that call panics on main). `tract-pulse-wasm/patches/` is history only.

New C ABI (both binaries): `fx_load_istft(nfft, hop, window, norm)` (window 0 rect / 1 Hann / 2 sqrt-Hann / 3 Vorbis; norm 0 none / 1 window-product / 2 scale-N; a pulsed session that takes one onesided `[F, 2]` frame and returns `hop` samples), `fx_spawn` (another session of the same plan), `fx_state_export` / `fx_state_import` / `fx_state_free` (in-memory blob ids, same wasm instance only; another plan's blob is rejected). `fx_reset` is `reset_state`. A prepared-plan load (`fx_load_prepared`) is not in this build: `fx_load` / `fx_load_pulsed` still optimise on the calling thread.

Host tests (`cd sdk/fx-audio/tract-pulse-wasm && cargo test --profile alloc-test -- --test-threads=1`; the allocation counter is process-wide): `tests/steady_hop.rs` (3) and `tests/tractapi.rs` (4: Istft vs a reference, state round trip + plan check + reset, pulsed delay round trip, reset before the first run).

**Video `sdk/fx-video/pkg/`** (`pixel-lab-web`, tract-wgpu `Segmenter`, wasm-bindgen). `pkg/BUILD.json` records tract `0.23.12-pre`, commit **`7585828`** (main as of 27–28 Nov 2026), built 28 Nov 2026 17:53 UTC.

```sh
git clone https://github.com/sonos/tract && cd tract && git checkout 7585828
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version <the version Cargo.lock pins>   # build.sh checks this
cargo build --release -p pixel-lab-web --lib --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir <handoff>/sdk/fx-video/pkg target/wasm32-unknown-unknown/release/pixel_lab_web.wasm
node <handoff>/sdk/fx-video/write-build-json.mjs /path/to/tract      # or --tract 0.23.12-pre --commit 7585828
```

`examples/pixel-lab/web/build.sh` does the cargo + wasm-bindgen steps for PixelLab's own `dist/` (and fetches models with `prepare-models.py`); for the SDK only the `pkg/` output is needed.
**Quirk:** `sdk/fx-video/worker.js` imports `use_cooperative_matrices`, but the shipped `pkg/` was built before that export existed
(it is not in `pixel_lab_web.js`). Harmless today because cooperative/subgroup matrices are off unless requested; a rebuild at `7585828` adds it.
`pkg/snippets/` holds two `tract-wgpu-*` snippet dirs from two builds; only the one the current `pixel_lab_web.js` imports is used.
A crates.io `tract 0.23.11` has the Rust APIs but not the `pixel-lab-web` wrapper (it lives only in the git example). Older than 0.23.11 will not work for video.

**Audio / face CPU wasm** (C ABI, no wasm-bindgen; JS writes f32 into wasm memory and calls `fx_run`):
- `prototype/wasm/fx_tract_wasm.wasm` (tract-onnx + tract-core, simd128, single-threaded): source in `build/rust/fx-tract-wasm/`.
  `cargo build --release --target wasm32-unknown-unknown` with `RUSTFLAGS="-C target-feature=+simd128 --cfg getrandom_backend=\"custom\""` (same flags as the pulse build). Built from tract main `b6734741f` (git dependency); includes tract-pulse for the streaming Istft. Slots are allocated at load; `fx_run` reads them in place and `fx_reset` does not reallocate them. `fx_bind_input` / `fx_bind_output` confirm a pointer is that slot.
- `prototype/wasm/fx_tract_pulse.wasm` (adds `fx_load_pulsed`, tract-pulse, for DeepFilterNet3): `sdk/fx-audio/tract-pulse-wasm/build.sh`, same tract commit.
- `prototype/wasm/fx_earshot.wasm`: `sdk/fx-audio/earshot-wasm/build.sh` (crate `earshot = "=2.0.0"`). Unchanged by the in-place run path.
- **Both tract Cargo.toml files are git dependencies** on `https://github.com/sonos/tract` rev `b6734741fe97c4277a86a4b9451d8688867dc031` (`tract-onnx`, `tract-core`, `tract-pulse`); Cargo fetches it read-only. `build.sh` uses `sha256sum`, or `shasum -a 256` on macOS.
- Shipped SHA-256 (rebuilt 30 Nov 2026 on the build box, tract `b6734741f`): `fx_tract_wasm.wasm` 71f7fb51…3484 (18025050 bytes; was 16018417, +2.0 MB for tract-pulse), `fx_tract_pulse.wasm` 19eb035c…12f5 (18031338 bytes; was 17394966), `fx_earshot.wasm` 9ed82df2…a9a9 (unchanged); video `pixel_lab_web_bg.wasm` 11a98017…6e3f.
- **After any wasm rebuild, put the new SHA-256 in the manifests** (`sdk/fx-audio/models.json` `wasmSha256` / `dfn3-48k.wasmSha256` / `earshot-v2.sha256`, `sdk/fx-inference/models.json` `wasm`): `load-wasm.mjs` refuses a file whose hash does not match, and the hash is also the cache key.

## 7. Tract APIs relied on (all merged upstream)

- **PR #3180** (merged 28 Oct 2026): `tract::wgpu_device()` (share the browser's GPU device with inference), `WgpuMask` (mask stays on the GPU, no readback), `Tensor::from_canvas_normalized` (frame → normalised tensor on the GPU in one pass; also NV12 / RGB565 ingest).
- **Pixel Lab example** (`examples/pixel-lab/web`, PR #3520): the `Segmenter` wasm wrapper: `create`, `create_rvm`, `device()`, `mask_texture()`, `run(canvas)`, later `use_cooperative_matrices()`. Shared-device mode is JS in `worker.js` on top of these.
- **Follow-ups**: RVM ratio/motion and keeping the file's dtype (#3452), f16 options (#3507, #3521), Resize scales not rounded under f16 (#3358), Resize axis fix `b4d723d` (stops the matting models splitting at every resize).
- **Audio (30 Nov 2026):** [#3576](https://github.com/sonos/tract/pull/3576) Istft (merged 29 Nov 13:26 UTC) does all inverse STFT + overlap-add; [#3584](https://github.com/sonos/tract/pull/3584) export / import / reset of OpState (merged 30 Nov 11:29 UTC) backs `fx_reset`, `clearState()` / `resetOla()` and same-instance `saveState()` / `loadState()`. Audio CPU wasm uses tract-onnx / tract-core / tract-pulse at main `b6734741f`, no local patch. Earshot does not use Tract.
Proposed next Tract work for this SDK (items 1 and 2 are now merged upstream; the rest are local proposals): [TRACT_IMPROVEMENTS.md](TRACT_IMPROVEMENTS.md).

## 8. Model catalogue

### Video segmentation (`sdk/fx-inference/models.json`)
| id | input | precision | source | licence (per PixelLab README) |
|---|---|---|---|---|
| `mediapipe`, `mediapipe-landscape` | 256×256, 256×144 | fp32 + f16 option | Hugging Face `onnx-community` (fetched at runtime; no sha256 in PixelLab) | Apache-2.0 |
| `pp-humanseg-v2` | 256×144 | fp32 | PaddleSeg, local | Apache-2.0 |
| `modnet` | 512×288 | fp32 + f16 option | yakhyo/modnet `modnet_webcam.onnx`, local | Apache-2.0 |
| `lp-xs`, `lp-small`, `lp-medium`, `lp-large`, `lp-xl` | 384×240 … 1280×768 | f16 body (needs `shader-f16`) | Longpipe (HF), local | MIT |
| `rvm` (**default**) | follows the camera | fp16 | RobustVideoMatting v1.0.0, local | **GPL-3.0** |
| `rvm-fp32` (owner: keep) | follows the camera | fp32 | same bytes via a pinned HF copy (release host lacks CORS) | **GPL-3.0** |

The local copies in `prototype/weights/` also include `mediapipe_selfie_256.onnx` / `_landscape.onnx`. `performance` fields are `null` until measured on named hardware.
Selection rules (family, size fit, precision, closest input) are in `sdk/fx-video/README.md`.
Face (props): `blaze_face_short_range.onnx`, `face_landmark_192.onnx` (`fast`, default, 468 points), `face_landmarks.onnx` (`accurate`, 256 px, 478 points), `canonical_face_model.obj` — Google MediaPipe, Apache-2.0, provenance and parity in `prototype/weights/face/PROVENANCE.md`.

### Audio (`sdk/fx-audio/models.json`, schema 2)
| id | type | rate | execution default | load | licence |
|---|---|---|---|---|---|
| `fastenhancer-t-48k` (**default**) | ns | 48 kHz | auto | bundled | code MIT; **weights licence not stated** (owner accepted) |
| `fastenhancer-b-48k` | ns | 48 kHz | auto | bundled | as above |
| `gtcrn-16k` | ns | 16 kHz | worker (heavy) | bundled | MIT |
| `dtln-16k` | ns | 16 kHz | auto | bundled | MIT |
| `dpdfnet-baseline-16k`, `dpdfnet2-16k`, `dpdfnet4-16k` | ns | 16 kHz | auto | lazy | Apache-2.0 (Ceva) |
| `dpdfnet8-16k` | ns | 16 kHz | worker (heavy) | lazy | Apache-2.0 |
| `dpdfnet2-48k-hr`, `dpdfnet8-48k-hr` | ns | 48 kHz | worker (heavy) | lazy | Apache-2.0 |
| `dpdfnet2-8k` / `dpdfnet8-8k` | ns | 8 kHz | auto / worker (heavy) | lazy | Apache-2.0 |
| `ulunas-16k` | ns | 16 kHz | auto | lazy | MIT |
| `dfn3-48k` (DeepFilterNet3, 3 graphs, pulsed tract) | ns | 48 kHz | worker (heavy) | lazy | MIT OR Apache-2.0 |
| `silero-v6.3-16k` (default detector) / `-adaptive` | vad | 16 kHz | — | bundled | MIT (adaptive gate logic ours) |
| `energy-adaptive-16k` | vad | 16 kHz | — | no model | ours (design after go-mediatoolkit, MIT) |
| `earshot-v2` | vad | 16 kHz | — | own wasm | MIT OR Apache-2.0 (approved exception) |

Per-model latency, parity figures, hop sizes, controls and the measured timings (all labelled with where they were measured) are in `sdk/fx-audio/README.md`
and `sdk/README.md` (DPDFNet table). Notices: `sdk/fx-audio/NOTICE-THIRD-PARTY.md`.

## 9. Audio pipeline, resampling and latency

- Threads: AudioWorklet (I/O, adaptive jitter buffer `jitter.mjs`, fails open to delayed dry input) ↔ Worker (tract wasm, engines, pipeline). Execution per model: `worker`, `worklet` (model + VAD run inline in the worklet, buffer slides to 0, automatic fallback on late quanta) or `auto` (worklet when not heavy and the load-time bench p95 < 0.5 × 2.667 ms). Fallback limits are design settings (`INLINE_DEFAULTS`).
- Always 48 kHz in and out. One shared **`Decimator3`** (193-tap Kaiser FIR, 48→16, `dsp.mjs`, run from `pipeline.mjs`) feeds the VAD, compare VAD and any 16 / 8 kHz lane; 16 kHz models reuse it. Wet and dry 16→48 interpolators keep dry on the same band/delay for attenuation and gate mixing. 8 kHz models add a 2:1 stage (65-tap, ≈3.7 kHz cut) each way. 48 kHz models skip resampling. 16 kHz models remove content above 8 kHz; 8 kHz models above 4 kHz.
- **Resample fixes (29 Nov 2026)**: (1) the decimator is **skipped** when nothing consumes 16 kHz (48 kHz model or None, VAD off, no compare VAD); `n16` keeps lockstep, a new consumer resets it in phase (~4 ms settle). (2) **None** (`setModel(null)`) drops the leftover 16/8 kHz lane. (3) While the worklet runs inline, the worker's standby keeps VAD and model-rate preroll history but skips the interpolators after the model tail; they rebuild on fallback.
- **None policy**: the passthrough lane **keeps the previous model's algorithmic delay** so the audible delay and A/V offset do not jump (e.g. 1023 samples / 21.3 ms after FastEnhancer-B); starting on None has 0 delay; picking a model uses its own delay and the normal switch fade. Easy to change if the owner prefers dropping the delay.
- Latency model: each model at its own minimum (`minLatencySamples`): FastEnhancer 21.3 ms, GTCRN / DTLN / UL-UNAS 36.0 ms, DPDFNet 64.0 ms (16 kHz) / 60.0 ms (48 kHz HR), DFN3 40.0 ms, DPDFNet 8 kHz 70.0 ms, plus the adaptive jitter buffer, plus device I/O (not measured). Optional "match A/V" delays audio only, within BT.1359 +45 / −125 ms.
- Gate: with an NS model the model **always runs**; the VAD only gates its output (passthrough / attenuate / suppress-always; `fixed` or `adaptive` gate mode).
- CPU (build box only, Node, identity model, 1 s of audio): default path 2.439 ms/s with the decimator skipped vs 5.957 ms/s with the VAD on. Not a Mac measurement.

## 10. Video model switching

`fx.setModel(idOrFamily)` loads the new model in a second, unchanged PixelLab worker while the current model keeps producing frames; the swap happens only once the new worker has produced a mask **and** a composited frame; then the old worker is terminated. Latest call wins (`AbortError` for earlier ones). Camera-frame grab for the pending model is retried **3 times, 25 ms apart** (`PENDING_GRAB_ATTEMPTS`, `PENDING_GRAB_RETRY_MS`, `video-effects.mjs` ~lines 79–86 and 310–330); if still unusable the switch stays pending until the next delivered frame instead of aborting. A switch fails only on a real error (download/init/worker fatal) or after 15 s (`SWITCH_FIRST_FRAME_MS`); the old model keeps running. `switchable: true` (default) costs one 2D `drawImage` per composited frame (not measured on a real GPU).

## 11. Status pills and defaults

- Pills (`prototype/js/model-state.js`, shared CSS): video `#mState` — idle, downloading N%, preparing, switching, ready, error; audio `#fxaState` — loading, ready, error, off (None or NS off). The audio pill follows the model actually running, not just the dropdown.
- Defaults: RVM fp16 video model; RVM refine (Smooth mask edges) **off** (owner decision, departure from PixelLab), hold hidden for RVM (`supportsHold === false`), refine on for others; **VAD / voice gate off** (`VAD_DEFAULTS.enabled = false`, `#fxaVad` unchecked); NS default FastEnhancer-T; light NS models `auto`, heavy ones `worker`; subgroup matrices off; log level `warn`.
- The unified-controls mockup in `reference/` proposes a red "live" pill and pills beside every dropdown; it is **not** implemented in the page.

## 12. Assets and licences

- `prototype/audio-samples/`: VCTK p225 (CC BY 4.0), LibriVox (public domain), freesound #573577 (CC0), synthetic fan/hum noise; `samples.json` holds measured bandwidths; details in its `README.md`.
- **Hard-case benchmark clip** (see audio-samples PROVENANCE): being added to `prototype/audio-samples/` by a separate job after this folder was created (new files, a `samples.json` entry and a `CLIP_LABEL` line in `audio-panel.js`).
- `sdk/public/samples/`: two 720p 50 fps call videos, owner-provided, filenames match Pexels ids (Pexels licence; author not recorded). `prototype/backgrounds/video/`: Pexels videos (Pexels licence). Props and stickers: CC0 placeholders.
- **Prop pack `sdk/public/props/packs/neon-abstract/`** (v1.3.0, see its README/LICENSE): 6 procedural props are CC0, including the flame (WGSL shader + 48-frame sheet). All 7 load live through `loadPropPack` on face anchors.
  - **`tract-logo` is NOT CC0 and is FLAGGED.** It is the official sonos/tract logo: MIT OR Apache-2.0 artwork plus a trademark. See `stickers/tract-logo/NOTICE.md`.
  - Do not ship `tract-logo` publicly without the tract maintainers' OK.
  - The previous pack is in `neon-abstract.bak-flamepalm/`.
- Weight licences before any **external** redistribution: RVM is GPL-3.0; FastEnhancer weights have no stated licence (48 kHz training data includes CC BY-NC material); DPDFNet has no legal review of training data. Everything here was already served by the owner's local page.

## 13. Owner rules

See `AGENTS.md` (same list): tract only (Earshot v2 the one approved exception); reuse PixelLab code minimally, list every change in `sdk/fx-video/PIXELLAB-CHANGES.md` + `adaptations/*.diff`; keep PixelLab cache keying and SHA-256 checks; unbacked controls greyed and labelled; RVM fp32 stays; never invent numbers, label estimates; no pushes/PRs to sonos/tract; Mezon weights never shipped.

## 14. Known issues and open items

- `sdk/README.md` is partly stale: says FastEnhancer is not supported (it is the default now) and links `docs/blur-strength.md`, `examples/*.mjs`, `fx-audio/DESIGN.md`, which are not in this tree. `sdk/fx-audio/README.md` mentions `/workspace/fx-audio-check` research that is on the build box only.
- `sdk/.gitignore` ignores `fx-video/pkg/`: if you `git init`, add the 27 MB `pkg/` explicitly or rebuild it.
- `use_cooperative_matrices` export missing from the shipped `pkg/` (section 6).
- Headless tests hard-code build-box paths (section 5). Build scripts hard-code `/workspace/tract` (section 6).
- Comments in `fx-tract-wasm` / `tract-pulse-wasm` `lib.rs` still mention Mezon-NS as a historical use; no Mezon code or weights are present.
- Worklet model load runs tract's optimiser on the audio thread: 49–60 ms stall for FastEnhancer-T (headless Chrome, box); GTCRN 225 ms, hence heavy.
- Not done (fx-audio README): DeepFilterNet2, shadow-run (pre-warmed) switching, `lookaheadMs`, CPU auto-fallback, SNR `null`. Video: behind-the-person prop occlusion, multiple faces, GPU timing of the prop pass, WebGL2 path for PixelLab's compositor, real-GPU numbers for the switch copy.
- **Wasm loading** (`sdk/fx-core/load-wasm.mjs`, wasm-cache delta): IndexedDB cannot store a compiled `WebAssembly.Module` (Chrome 156: `DataCloneError ... can not be serialized for storage`), so verified wasm bytes go in Cache Storage `fx-wasm` as `/__fx-wasm/<file>@<sha256>`; a new hash evicts the old entry. Miss: streaming compile of the body relabelled `application/wasm` (works on CDNs sending `application/octet-stream`, no MIME warning; Vonage PR #85/#86 approach) while a tee'd copy is SHA-256 checked; mismatch throws, nothing instantiated. Non-MIME streaming failure: logged, falls back to compiling the bytes. No Cache Storage (file:, insecure, private mode), QuotaExceeded or low `storage.estimate()`: warn once, plain download. Measured on the box (headless Chrome, medians, 127.0.0.1): warm 48 / 56 / 80 ms vs cold 167 / 240 / 317 ms for the 15.9 / 19.3 / 27.1 MB files; at an emulated 100 Mbit/s cold 1.5 / 1.9 / 2.5 s, warm unchanged. Cold is ≈60–200 ms slower than the previous buffer-then-compile loader on the box (tee + cache write). `prototype/js/workers/seg-worker.js` (not used by the page) passes no hash, so its wasm is not cached. Not walked on Safari / Firefox or a real CDN.
- Not checked by ear on real mic/speakers: None after a 16 kHz model, default path after the resample fix. Safari/Firefox not walked.
- Optional from the resampling audit: direct 48↔8 kHz for 8 kHz models with the VAD off (small saving), a unit test for the 2:1 filter, request 48 kHz from the mic.

- **Prop packs (face props batch, 29 Nov):** `loadPropPack(url)` / `listProps()` (`fx-compositor/prop-pack.mjs`) read fx-props/1 `props.json`; animated sprite-sheet stickers are live; `render: 'flame'` draws `fx-compositor/shaders/flame.wgsl` via `flame-pass.mjs` inside `PropPass` (no PixelLab change) above the forehead, with the sprite sheet as fallback (`getStats().props.flame`). Limits: one shader flame per frame; placement tuned on the sample clip only; timings are software-GPU (lavapipe) only; not walked in the Mac browser.
- **Hand tracking: dropped by the owner (29 Nov).** `palm` blocks in the pack are a proposal only (`neon-abstract/palm/HAND-TRACKING.md`); flame and tract-logo draw on the forehead. The playground no longer shows the greyed "Props on the palm" row (removed 3 Dec 2026). The flame follows the call audio level (audio flame batch): `fx.followAudioLevel(track)` (`fx-core/audio-level.mjs`, read-only AnalyserNode tap, 40 ms attack / 350 ms release) + prop option `audioReactive`; page toggle "Flame follows audio level" + sensitivity. Gains are design choices; not yet tried on a real mic or a real GPU.
- **Playground stubs removed (3 Dec 2026).** The Provider select (`fx-adapters: backlog`, disabled LiveKit / Vonage / Twilio / Agora options, and an unwired "Local loopback" option) is gone. `prototype/PATCHES.md` (a one-line placeholder, not loaded) is gone. Call SDKs still stay page-side: publish `fx.track` yourself. No zero-copy `importExternalTexture` toggle was on this tree.

**Backlog / tract improvement ideas** (ideas, not commitments): the nine items requested for the SDK (iSTFT + OLA and streaming-state get/set/reset are **merged upstream** as [#3576](https://github.com/sonos/tract/pull/3576) / [#3584](https://github.com/sonos/tract/pull/3584) and used since 30 Nov; state blobs cannot cross wasm instances, so model switches still use preroll replay; allocation-free AudioWorklet run (upstream `run_reuse` is [#3585](https://github.com/sonos/tract/pull/3585), still open and not used), publish `pixel-lab-web`, GPU mask post-processing in `WgpuMask`, browser stats/profiling API, zero-copy `VideoFrame` / `GPUExternalTexture` in, automatic f16/f32 with per-model override, device-loss recovery) are specified in [TRACT_IMPROVEMENTS.md](TRACT_IMPROVEMENTS.md). Also still open, not in that brief: a polyphase resampler op so 16/8 kHz models are 48 in / 48 out; non-stalling load (async optimise or serialised optimised model — discussed with item 3 in that file).

## 15. Change history (summary of `CHANGES-BATCH.md`)

1. **Test-page batch (28 Nov)**: page rebuilt (model/source menus, model-state pill, views, GPU-busy meter, log panel, video backgrounds, logo overlay, unbacked rows greyed); `video-effects.mjs` startup fix; `serve.py` HTTP 206; PixelLab `pkg/`, manifest docs and sample videos added.
2. **Props (28 Nov)**: head-locked stickers and GLB props, face worker on tract CPU, one GPU pass before the overlay; 189 unit tests.
3. **Audio (28 Nov)**: new `sdk/fx-audio`, panel, scope, Silero gate, FastEnhancer/GTCRN/DTLN; 203 unit tests.
4. **Props speed (28 Nov)**: 192-px landmarker (default), adaptive tracking rate.
5. **Audio latency/models/VAD (28 Nov)**: per-model latency, adaptive jitter buffer, A/V sync, DPDFNet, UL-UNAS, Earshot, Energy VAD, adaptive gate; 264 tests.
6. **Audio finish (29 Nov)**: DeepFilterNet3 (pulsed tract), manifest-driven controls, execution modes, DPDFNet 8 kHz; 275 tests.
7. **NS always runs with the VAD (29 Nov)**: gate only gates the denoised output; model-switch reliability; 276 tests.
8. **Load-status note (29 Nov)**: note follows the active model; native-rate wording.
9. **Switch retry, NS pill, layout, None, VAD off (29 Nov)**: 279 tests, ns-panel 12/12.
10. **Skip unused resampling (29 Nov)**: section 9; 282 tests, ns-panel 14/14.
11. **Wasm cache + MIME-resilient load (29 Nov)**: `fx-core/load-wasm.mjs` wired into every wasm loader, manifest hashes for all wasm files; 296 tests, ns-panel 14/14.

12. **Palm flame + Tract logo props (29 Nov)**, pack-only, no SDK or PixelLab code changed:
    - `neon-abstract` v1.1.0: shader flame with a sheet fallback, glowing `tract-logo` (flagged), `palm` anchor blocks, palm/audio helpers.
    - Tests: +8 pack tests (`node --test palm/*.test.mjs`); SDK suite unchanged at 296; `validate.mjs` passes.

13. **Face props batch (29 Nov)**: all 7 pack props live on face anchors, `loadPropPack`/`listProps`, animated sheets, WGSL flame wired with sheet fallback, pack picker on the test page, hand tracking dropped; 309 SDK tests (+8 pack); no PixelLab change. Preview `reference/faceprops-live/`.

14. **Audio flame (29 Nov)**: flame follows the processed call audio (shader: height/width, brightness/glow, core, embers; sheet fallback: size and playback rate), `followAudioLevel`/`setPropLevel`, pack v1.3.0 `audioReactive`, page toggle + sensitivity; 318 SDK tests (+8 pack); no PixelLab change. Preview `reference/audioflame-live/`.

15. **Tract Item 3 (29 Nov)**: allocation-free synchronous run (local `run_reuse` patch, since replaced).

16. **Tract Istft and state APIs (30 Nov)**: merged sonos/tract #3576 / #3584 at main `b6734741f`, no local patch; inverse STFT + OLA moved from JS into Tract Istft sessions, `fx_state_export` / `import` / `reset`; JS `irfft` deleted; real-audio A/B max |diff| ≤ 4.47e-7, SNR ≥ 123 dB; 326 tests on the box.

17. **Playground stubs removed (3 Dec 2026)**: the greyed "Props on the palm (hand tracking)" row, the Provider backlog select, and the one-line `prototype/PATCHES.md` placeholder. Working controls and owner defaults are unchanged.

18. **Prop blend multiply (3 Dec)**: face paint and 3D mesh (not stickers, not fur). Fixed-function `src * dst` with shader factor `mix(1, colour, alpha)` (same as the logo overlay's multiply; no scene copy). Angine yarn hair (`angine-white-braids`, `angine-white-braids-back`) uses it; the white dotted mask stays alpha. Page control "Face paint blend", default alpha. `./test.sh` here (Node v22.23.5): 341 pass, 10 skip, 1 fail (missing `dfn3_enc.onnx`, not this change).

19. **Clown wig sway (3 Dec)**: outer strand tips lag a head turn or tilt (`props.mjs` `swayStep` / `swayOffset`, `shaders/prop-fur.wgsl`). The base vertex and the inner shells (shell height ≤ 0.5) do not move, and the mesh model stays the rigid head pose. Strands are drawn at 1.35× the glb length. Defaults: strength 1.6, damping 5.5, maxDeg 40. On by default for `clown-wig`; page checkbox "Hair sway", `?sway=0` off. No new model. PixelLab change is only `WORKER_BUST`. Not walked in a browser.

Patch folders `props-fix/` and `props-speed/` in `~/fx-demo3` were already applied and are not copied.
