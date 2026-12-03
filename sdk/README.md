# PulseFX SDK

Browser compositor for head-locked effects, built from the PixelLab compositor in [sonos/tract](https://github.com/sonos/tract/tree/main/examples/pixel-lab/web/site) (MIT OR Apache-2.0). PixelLab sources are in `vendor/pixellab/`.

## Inference

Tract is the only inference runtime for face models, selfie segmentation, and the noise-suppression models. Those run through tract on WASM SIMD or WebGPU (tract-wgpu). No other runtime is supported for them. ONNX files are a model format that tract loads. They are not a second engine. Earshot v2 is an owner-approved exception to that rule: a tiny self-contained Rust voice detector compiled into the pulsefx-audio wasm module, not a tract model. It is the optional gate before suppression.

Inference and the compositor are chosen separately. `auto` probes features and may fall back. An explicit backend that is missing throws. See [pulsefx-core/BACKENDS.md](pulsefx-core/BACKENDS.md) and `node examples/backends.mjs`.

```js
await picker.select({
  inference: { backend: 'auto' },   // webgpu (tract-wgpu), else wasm (tract SIMD)
  compositor: { backend: 'auto' },  // webgpu, else webgl2, else cpu
});
picker.getStats().backends;
// { inference: { requested, resolved, fallbackReason }, compositor: { ... } }
```

GRU/LSTM audio models stay on wasm even when inference resolved to webgpu. DPDFNet (Ceva) always runs on wasm simd128 in `auto`. The four graphs that contain `Pad` (both 8 kHz, both 48 kHz) fail on tract-wgpu and are forced to wasm. A WebGL2-only browser can run inference on wasm and the compositor on webgl2. The model list and the resampling stage are under [pulsefx-audio](#pulsefx-audio).

## Blur strength

`backgroundBlur` takes `'low'`, `'high'`, or a finite sigma in full-resolution pixels. The numeric range is **20–48**, the PixelLab low and high presets. Details, the sample, and the clamp rules are in [docs/blur-strength.md](docs/blur-strength.md).

```js
import { createPipeline, BLUR_SIGMA_RANGE } from './pulsefx-compositor/pipeline.mjs';

const pipeline = createPipeline();
pipeline.capabilities.blurSigmaRange; // { min: 20, max: 48 }
pipeline.update('backgroundBlur', { strength: 'low' }); // effective sigma 20
pipeline.update('backgroundBlur', { strength: 34 });
pipeline.getStats().backgroundBlur.effectiveSigma;
```

`node examples/blur-strength.mjs` prints a plan. `node --test pulsefx-compositor/blur-plan.test.mjs` checks presets, clamping, the one-time warning, and `TypeError`.

## Demo

From the repo root:

```bash
node demo/server.mjs
```

Open http://127.0.0.1:8734/demo/

The left panel selects the backend (`auto`, `gpu`, `cpu`, `webgpu`, `webgl2`), the background (blur, still image, video loop, colour), and blur sigma from 20 to 48. Effects off shows the camera. Effects on composites with the recorded mask. A failed mask uses the blur privacy cover. Query examples: `?backend=cpu&bg=image&sigma=34&frame=20`.

## Tests

```bash
node --test pulsefx-core/*.test.mjs pulsefx-compositor/*.test.mjs fx-inference/*.test.mjs
```

## pulsefx-audio

Supported noise-suppression models, all through tract: DeepFilterNet3 (48 kHz, 10 ms hop), GTCRN (16 kHz, 16 ms hop, with the GRU reset fix), UL-UNAS (16 kHz, 16 ms hop), DTLN (16 kHz, 8 ms hop), and DPDFNet (Ceva), all eight published variants, hop 10 ms, window 20 ms, algorithmic latency 60 ms. FastEnhancer Tiny (`fastenhancer-t-48k`) is the default noise-suppression model. The weights licence is not stated; see MODEL-LICENCES.md.

> **High-end machines only.** `dpdfnet4`, `dpdfnet8`, `dpdfnet8-8khz` and all 48 kHz models (`dpdfnet2-48khz-hr`, `dpdfnet8-48khz-hr`) need a lot more CPU than the standard models. On our test box (shared Intel Xeon VM, tract WebAssembly SIMD, Node/V8, per 10 ms audio hop) they used 39–63% of the hop budget, and `dpdfnet8-48khz-hr` used **90–97%** (median; occasionally over 100%). That leaves almost nothing for video inference, resampling and the browser, so on ordinary laptops and phones they can drop audio. Start with `dpdfnet2` (26–28%) or `dpdfnet-baseline` (11–12%). Use `fx.audio.benchmark()` to check your hardware and watch `getStats().audio.deadlineMisses`. Timings are not browser measurements; yours will differ.

DPDFNet (Ceva) weights are ONNX from [huggingface.co/Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet), path `onnx/<name>.onnx`, served locally. Code and weights are Apache-2.0; ship the licence and attribution. The model card's licence heading is blank; the Hub tag is `license:apache-2.0`. Training-data provenance (DNS4, MLS, DPCRN-cleaned speech) is not stated on the model, and there has been no legal review. The paper is CC BY-NC-ND and covers the text only. The caller's "Cheva" is Ceva. No variant under any other "Cheva" name exists.

Timings below are an Intel Xeon VM (8 vCPU, shared, load about 2), tract single-thread, wasm32+simd128 in node 24/V8, not a browser, per 10 ms hop. They exclude STFT/ISTFT, resampling, worker messaging, and concurrent video inference. Re-measure in Chrome before shipping thresholds. Tier is `standard` or `high-end`.

| model id | rate | params M | MACs G | ONNX MB | tier | wasm simd128 median ms (budget use) | notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `dpdfnet-baseline` | 16k | 2.31 | 0.36 | 8.7 | standard | 1.06–1.21 (11–12%) | no ONNX GRU (no reset flag); fully offloaded on tract-wgpu |
| `dpdfnet2` | 16k | 2.49 | 1.35 | 10.2 | standard (recommended default) | 2.65–2.79 (26–28%) | |
| `dpdfnet2-8khz` | 8k | 2.51 | 1.29 | 10.2 | standard, narrowband | 2.59–2.79 (26–28%) | telephony bandwidth only; no speed gain vs dpdfnet2 |
| `dpdfnet4` | 16k | 2.84 | 2.36 | 11.6 | **high-end** | 3.86–4.06 (39–41%) | |
| `dpdfnet8` | 16k | 3.54 | 4.37 | 14.5 | **high-end** | 6.21–6.34 (62–63%) | gain over dpdfnet4 small in Ceva's metrics |
| `dpdfnet8-8khz` | 8k | 3.56 | 3.99 | 14.6 | **high-end** | 6.12–6.33 (61–63%) | |
| `dpdfnet2-48khz-hr` | 48k | 2.58 | 2.42 | 10.5 | **high-end** | 3.88–4.03 (39–40%) | full-band, no resampling; wgpu unsupported (bug) |
| `dpdfnet8-48khz-hr` | 48k | 3.63 | 7.17 | 14.9 | **high-end, tight margin** | 9.01–9.70 (90–97%) | p95 over budget on the test box; opt-in only; wgpu unsupported (bug) |

Every variant is one ONNX graph (`spec[1,1,F,2]` + `state_in[S]` → `spec_e` + `state_out`). Inference is wasm simd128 on the CPU. Outside the graph, pulsefx-audio only runs STFT/ISTFT (Vorbis window, causal `center=False`, overlap-add). Algorithmic latency is 60 ms for every variant: 40 ms of model content lag (4 hops, `conv_lookahead=2` + `df_lookahead=2`) plus the 20 ms window wait. Ceva's StreamEnhancer note ("~20 ms, then ~10 ms") describes buffering only. The 16 kHz and 8 kHz paths add the resampler. Rubato's measured 48 kHz ↔ 16 kHz round trip is about 5.25 ms, 65.25 ms total. The 8 kHz resampler delay was not measured. Native tract on the largest 48 kHz variant (`dpdfnet8-48khz-hr`) is 6.36 ms, 64% of the hop. Quality figures are Ceva-published and vendor-run, and only for baseline, 2, 4, and 8: low-SNR PESQ 3.04 / 3.14 / 3.18 / 3.20, against DeepFilterNet3 at 2.76. VoiceBank+DEMAND PESQ is lower for DPDFNet than for DeepFilterNet3: 2.62–2.71 against 2.80. Going from 4 blocks to 8 adds about +0.02 PESQ for 1.85× the MACs. No published metrics exist for the 8 kHz or 48 kHz variants. 16 kHz and 8 kHz outputs are band-limited (8 kHz and 4 kHz). Only the `_hr` models are full-band. IO, state, tiers, and the warning API are in [pulsefx-audio/README.md](pulsefx-audio/README.md).

The optional gate before suppression is Earshot v2, a plain-Rust voice detector compiled into the pulsefx-audio wasm module, not a tract model. Pin `earshot = "=2.0.0"`. Its weights are about 19 KiB embedded in the crate. A frame costs about 2 µs in wasm, measured on our dev Xeon and not on user hardware. The author's accuracy claim is unverified here. Crate 2.0.0 ([docs.rs](https://docs.rs/earshot/2.0.0/earshot/)) requires 16 kHz (`SAMPLE_RATE` = 16_000) and frames of 256 samples (`FRAME_SIZE`, 16 ms). `getStats().audio.vad` reports the engine and the per-frame cost.

UL-UNAS is the GTCRN successor: 171k parameters, code MIT, weights licence unstated (the owner accepts that). The 48 kHz variants have training-data restrictions and are not the target. Streaming ONNX loads in tract and matches onnxruntime to 2e-5. It needs the same GRU reset flag as GTCRN (`reset_every_turn`). On a single-thread VM, not in a browser, one 16 ms hop is about 1.4 ms native and about 1.0 ms wasm-simd128 (tract in node). Integration uses pulsefx-audio's own STFT/ISTFT and overlap-add glue, one state cache per stream, and the 16 kHz resample path. Reported algorithmic delay is about 21–32 ms; verify that against the model config when implemented, and include it in `getStats().sync` audio latency for lip-sync. Published PESQ is 2.96–3.09 against GTCRN 2.87 for the released checkpoint trained on DNS3 only; that figure is unreproduced here.

The source rate is detected from `AudioWorklet` `sampleRate` or `AudioData.sampleRate`. When it differs from the model rate, pulsefx-audio DSP glue resamples in (source to model) before inference and out (model to source) after, so audio leaves at the rate it arrived. Equal rates bypass: no copy, and `resampleLatencyMs` is 0.

The first release resamples with rubato 5.1.0 (MIT OR Apache-2.0), pinned: `Async::new_sinc`, cubic interpolation, a BlackmanHarris2 window, and `FixedAsync::Input`, at chunk size 128. That choice is for maintainability and for behaviour that is already tested and maintained. Quality `'high'` (the default) uses `sinc_len` 128. `'low-latency'` uses `sinc_len` 64. `process_into_buffer` writes into pre-allocated buffers, and the reported delay comes from `output_delay()`. The down stage consumes 128-frame worklet quanta directly. The up stage, for model hops of 128, 160, 256, 480, or 512 frames, keeps a short input accumulator until `input_frames_next()` and does not add group delay. Leftovers flush through `Indexing.partial_len`. It builds for `wasm32`. Rubato's explicit SIMD is x86_64 and aarch64 only, so wasm uses LLVM auto-vectorisation with `+simd128`. `Fft` mode is not used for streaming at about a 10 ms round trip. `Async::new_poly` is never used for downsampling, because it does not anti-alias.

A later optimisation pass can swap in a custom fixed-ratio polyphase FIR (Kaiser-windowed sinc, ratio reduced by gcd, about 60 lines of Rust, no dependencies, written so LLVM auto-vectorises with `+simd128`). The reason to swap is performance. The swap stays behind the same `Resampler` trait inside pulsefx-audio, so the public API does not change. It waits on unit tests from the tone and impulse runs, and on delay reporting equivalent to `output_delay()`.

The pairs in scope are 44.1 kHz against 48 kHz (DeepFilterNet3 and the DPDFNet `_hr` models, which take 48 kHz capture with no resampler) and 48 kHz against 16 kHz plus 44.1 kHz against 16 kHz (GTCRN, UL-UNAS, DTLN, Earshot v2, and the 16 kHz DPDFNet variants). A 16 kHz source into DeepFilterNet3 uses that same 1:3 pair. The 8 kHz DPDFNet variants use 48 kHz ↔ 8 kHz. That resampler delay was not measured.

On a dev machine, in wasmtime and not in a browser, the median cost of a 10 ms down-and-up is 72.4 µs at high quality and 48.9 µs at low-latency for 44.1 against 48 (round-trip delay 2.74 ms and 1.35 ms). For 48 against 16 it is 41.6 µs / 5.25 ms high and 29.1 µs / 2.58 ms low-latency. For 44.1 against 16 it is 42.0 µs / 5.37 ms high and 28.7 µs / 2.64 ms low-latency. That is 0.29–0.72% of a 10 ms budget. The delay is added to the model delay and reported.

At `'high'`, 44.1 against 48 is flat to 18 kHz and −20.2 dB at 20 kHz. The 16 kHz path is −6.3 dB at 7 kHz, and a 9 kHz tone aliases at −68.9 dB. `'low-latency'` rolls off earlier (−21.3 dB at 18 kHz; alias −41.5 dB). A 16 kHz model outputs 0–8 kHz only. Energy above 8 kHz is dropped by default (`highBand: 'drop'`).

On a dev machine, in wasmtime, from tone tests and not in a browser:

| | Custom FIR (planned) | Rubato (first release) |
| --- | --- | --- |
| CPU per 10 ms round trip, wasm SIMD128 | 11–16 µs | 29–72 µs |
| Delay, 44.1 kHz and 48 kHz | 2.45 ms (1.43 ms low-latency) | 2.74 ms (1.35 ms low-latency) |
| Delay, 16 kHz path | about 5.0 ms (2.2 ms low-latency) | 5.25–5.37 ms (about 2.6 ms low-latency) |
| High frequency | flat to 20 kHz, alias about −91 dB | −20.2 dB at 20 kHz; −6.3 dB at 7 kHz on the 16 kHz path; alias −68.9 dB |

```js
const audio = await fx.audio({
  model: 'deepfilternet3',   // manifest sampleRate: 48000
  sourceRate: 'auto',        // or a number
  resample: { mode: 'auto',  // 'auto' | 'off' (throw if rates differ) | 'host' (app resamples; latency unknown)
              quality: 'high' }, // 'high' | 'low-latency'
});
audio.getStats().audio.resample;
// { active, sourceRate, modelRate, ratio, quality, inLatencyMs, outLatencyMs, resampleLatencyMs, passbandHz, stopbandDb }
```

`getStats().sync.audioLatencyMs.resampler` carries `resampleLatencyMs` (0 when bypassed, `null` in host mode). A source-rate change rebuilds the resampler and raises one sync-step event.

The resampler lives in the pulsefx-audio DSP glue and is driven by the model manifest. pulsefx-core only passes the source rate and the capture timestamps.

No browser run yet. Tone tests only, no listening test. The effect on model quality is untested. Detail is in [pulsefx-audio/README.md](pulsefx-audio/README.md).

## Layout

- `pulsefx-compositor/` — pass planning, PixelLab pairing and mask-hold, WGSL, and GLSL generated from the render shaders. The logo overlay lives in `pulsefx-compositor/`.
- `pulsefx-core/` — frame pump, frame rate, Firefox completion poll, cooperative-matrix detection, video restart, worker startup. See [COMPATIBILITY.md](COMPATIBILITY.md).
- `fx-inference/` — the PixelLab model catalog and the MediaPipe face mesh used as a temporary landmark source.
- `vendor/pixellab/` — unmodified PixelLab sources.

Frame submission, once the compositor draws, keeps PixelLab's limit unchanged: `MAX_GPU_FRAMES` is 3, a new camera frame is dropped instead of queued, completion is `queue.onSubmittedWorkDone` with the Firefox poll, and `requestVideoFrameCallback` still dedupes with `isNewSourceFrame`. That policy is not extended here.

## Roadmap

Proven first. Tract is the only inference runtime. `inference.backend: 'auto'` is WebGPU (tract-wgpu), then WASM SIMD. `compositor.backend: 'auto'` is WebGPU, then WebGL2, then the CPU compositor. WebGL2 stays in that chain as best-effort: `createWebGL2Session` in `demo/gpu-session.js` already compiles mask-mix, blur, crossfade, and present, and `pulsefx-core/backend-picker.test.mjs` covers the fallback. Headless Chrome with SwiftShader drew that session. Motion warp, mask hold, and mask refinement are not in that WebGL2 session; that remainder is deferred.

### Phase 1 — video core and the demo

Goal: a camera or recorded frame, tract inference for the face and the selfie mask on WASM SIMD or WebGPU, and the PixelLab compositor features that are already specified: blur, solid colour, image and video backgrounds, mask refinement, temporal mask hold, motion warp, and frame pairing. Added 28 Nov: a logo overlay as a built-in final pass, toggled with `fx.video.setEnabled('overlay', boolean)` on the same `passes` map as the other pass toggles, with no pipeline rebuild and no frame gap. The overlay implementation is in `pulsefx-compositor/`. Include the browser workarounds (Firefox completion probe, Chrome worker bootstrap, Chrome video `src` handling) and `getStats` for sync and latency. The demo page is part of this phase.

Exit: the demo shows those background modes with a real mask, effects off is raw and uncounted, effects on does not present a raw frame, and the unit tests stay green.

### Phase 2 — audio core

Goal: the rubato sinc resampler, and the noise models that have passed tract checks: DTLN, GTCRN with the GRU reset fix, UL-UNAS at 16 kHz (same `reset_every_turn` flag), DeepFilterNet3, and DPDFNet (Ceva), all eight published variants. `dpdfnet4`, `dpdfnet8`, `dpdfnet8-8khz`, and every 48 kHz variant are high-end only. `dpdfnet8-48khz-hr` is opt-in (`realtimeMargin: 'tight'`). Earshot v2 is the optional gate. Stats include resampler latency, `getStats().audio.vad`, UL-UNAS delay, and DPDFNet's 60 ms algorithmic latency in `getStats().sync` audio latency.

Exit: each of those models runs only at its manifest rate, audio leaves at the source rate, equal rates bypass, and `getStats().audio.resample` plus `getStats().sync.audioLatencyMs.resampler` match the API in the pulsefx-audio section. UL-UNAS uses the 16 kHz path only. DPDFNet's 48 kHz `_hr` models take 48 kHz capture with no resampler. The 16 kHz variants use the 16 kHz resample path. The 8 kHz variants use 48 kHz ↔ 8 kHz. High-end models warn, and the tight model throws `HighEndModelNotAcknowledged` until `acceptHighEndRisk` is set.

### Phase 3 — optimisation

Goal: swap the custom fixed-ratio polyphase FIR in behind the `Resampler` trait, once the tone and impulse tests exist and delay reporting matches `output_delay()`. Subgroup-matrix kernels stay opt-in and are not prioritised.

Exit: the public resample API is unchanged, the custom FIR is selected only inside pulsefx-audio, and `inference.subgroupMatrices` still defaults to false.

### Backlog

Deferred, not deleted from the tree if code already exists:

- WebNN, via tract only, after it ships stable in browsers. Until then, WASM SIMD and WebGPU.
- WebGL2 coverage beyond the best-effort session (motion warp and the rest of the PixelLab pass set).
- fx-adapters (LiveKit, Vonage, Twilio).
- pulsefx-audio extras: AEC and AGC models. Chrome's neural residual echo estimator (ML-REE, TFLite inside AEC3, default-on in desktop Google Chrome 154, September 2026) is internal-only, with no web API, constraint, or stats, and unlicensed weights, so pulsefx-audio cannot reuse it. Echo cancellation stays with the browser AEC.
- FastEnhancer Tiny and Base are supported. The weights licence is not stated; see the repo MODEL-LICENCES.md.
- Captioning and translation.
- On-device benchmark and automatic model-size selection.
- Back-pressure extensions beyond PixelLab’s three-frame drop. There is no pressure state machine, pressure event, or auto-downgrade.
- Turning subgroup matrices on by default. They stay opt-in.
- Future upstream proposal to sonos/tract: inverse STFT with overlap-add op. Future item, not immediate work. Tract already has forward FFT, streaming forward STFT (it pulsifies), and inverse FFT via the core Fft op's inverse flag (rustfft 6.4.1, wasm_simd). It has no ISTFT op (ONNX defines none; tract fails with `Unimplemented(ISTFT)`), no overlap-add primitive with hop-size stitching, and no Vorbis or square-root Hann window generators, so pulsefx-audio supplies ISTFT, overlap-add, and those windows in its Rust glue today. Overlap-add can be composed in-graph from inverse Fft plus `ConvTranspose(stride=hop)`, as tract's voicechat example does. The proposed op would build on the Fft inverse flag, be pulsable, and take window, hop, and length parameters mirroring Stft. Per the owner's standing rule, there are no pull requests or pushes to sonos/tract for now.
