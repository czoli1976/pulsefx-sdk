# pulsefx-audio

Noise suppression, track in / track out, on Tract wasm only (`sdk/pulsefx-audio/pulsefx_audio.wasm`).
DeepFilterNet3 at 48 kHz (`dfn3-48k`) is the default. The voice gate is not selectable in 1.0.0-rc.1.

```js
import {createAudioEffects} from '/pulsefx-audio/index.mjs';
const ctx = new AudioContext({sampleRate: 48000});
const fx = await createAudioEffects({audioContext: ctx, wasmUrl: '/pulsefx-audio/pulsefx_audio.wasm', weightsUrl: '/samples/playground/weights/audio/',
  model: 'dfn3-48k'});          // getUserMedia stays page-side. DeepFilterNet3 is the default.
const out = await fx.process(micTrack);                               // MediaStreamTrack in -> MediaStreamTrack out
await fx.setModel('gtcrn-16k'); fx.set({attenLimDb: 12}); fx.setBypass(true);
fx.getStats().audio;   // model / levels / latency / worklet
fx.models({type: 'ns'});
fx.setModelParams({postFilterBeta: 0.02, attenLimDb: 18});          // the current model's own runtime controls (DeepFilterNet3)
fx.setControl('model.postFilterBeta', 0.02);
fx.setExecution('auto');                                            // 'worklet' | 'worker' | 'auto' | null
fx.setExecutionOptions({lateFraction: 0.75, lateCount: 3});
// The voice gate is not in this release. setVad, setVadShadow, setVadParams, and vad controls throw.
```

## Threads
- **AudioWorklet** (`pulsefx-audio-worklet.js`): moves 128-sample quanta to the worker over a MessagePort and plays the processed samples
  after an **adaptive jitter buffer** (`jitter.mjs`): it starts one render quantum above the worker's turnaround, grows on late frames,
  shrinks slowly (bounds and steps are design settings, not measurements). If the worker is late it plays the input delayed by the same
  total latency (fails open) and counts the underrun. A one-off model load stall does not grow the buffer (`hold` message while a lazy
  model loads). By default no inference on the audio thread; with execution `worklet`/`auto` the model runs in the worklet (see Execution).
- **Worker** (`pulsefx-audio-worker.mjs`): Tract wasm, the enabled noise-suppression models (sha256-checked; `lazy` ones are fetched and instantiated on first
  selection), and `pipeline.mjs`. The voice gate is not selectable in this release.
- **Page**: source, monitor, and the before/after scope (`samples/playground/js/audio-scope.js`).

## Latency (per model, no padding)
Each model runs at its own minimum: `minLatencySamples({rate, N, H, lag})` = N-1+lag at 48 kHz, 2*RS_DELAY+3*(N-1)+3+3*lag at 16 kHz (resampler
included), where `lag` is the model's look-ahead in model-rate samples (DPDFNet: 4 hops). A model switch crossfades lanes of different latency, so
it is smooth. Algorithmic latency before the jitter buffer: FastEnhancer 21.3 ms, GTCRN / DTLN / UL-UNAS 36.0 ms, **DPDFNet 64.0 ms (16 kHz) and 60.0 ms (48 kHz HR)** (4-hop look-ahead). The stats and the Audio budget show buffer ms; the panel shows an A/V
delay readout and an optional "match A/V" that delays only the audio, within BT.1359's +45/-125 ms window.

## Models: one list, `models.json` (schema 2)
The shipped list is a showcase of Tract wasm noise suppression. An application can edit `models.json` and keep only the entries it uses. `audio: 'denoise'` loads the entry marked `"default": true`. Keep the `wasmSha256` fields.
`listAudioModels({type, includeDisabled, manifest})` (synchronous, bundled models.json) returns the list; the page builds the model select from it.
An entry with `enabled: false` is listed with its `reason` and can not be selected; it is enabled only after parity with its reference. The loader
still accepts the earlier `{suppression, vad}` shape (`normalizeManifest`). This release ships noise-suppression entries only. The voice gate is not selectable.

| id | type | rate, frame/hop | notes | licence |
|---|---|---|---|---|
| `fastenhancer-t-48k` | ns | 48 kHz, 1024/512 | full band; auto default (worklet on the box: p95 0.83 ms per hop < 1.33 ms; load stall 49-60 ms) | code MIT, **weights licence not stated** (owner accepted) |
| `fastenhancer-b-48k` | ns | 48 kHz | larger; auto default (worker hop 1.35-1.48 ms of 10.67 ms in an earlier Chrome worker measurement, above the 1.33 ms auto budget, so auto stays on the worker on the box) | as above |
| `gtcrn-16k` | ns | 16 kHz | heavy (worker): worklet load stall 225 ms and a forced-worklet fallback from a 14 ms quantum (headless Chrome, box); like the other 16 kHz models, output stays 48 kHz but content above 8 kHz is removed | MIT |
| `dtln-16k` | ns | 16 kHz | auto default | MIT |
| `dpdfnet-baseline-16k`, `dpdfnet2-16k`, `dpdfnet4-16k`, `dpdfnet8-16k` | ns | 16 kHz, 320/160 | lazy; parity vs the official StreamEnhancer 1.8e-7 to 4.7e-7; 8 is heavy | Apache-2.0 |
| `dpdfnet2-48k-hr`, `dpdfnet8-48k-hr` | ns | 48 kHz, 960/480 | lazy, heavy (worker) | Apache-2.0 |
| `ulunas-16k` | ns | 16 kHz, 512/256 | lazy; parity vs the repo's shipped PyTorch outputs 1.3e-4 | MIT |
| `dfn3-48k` (default) | ns | 48 kHz, 960/480 | DeepFilterNet3, official 3-graph ONNX on the pulsed Tract build (`pulsefx_audio.wasm`); lazy, heavy (worker); 40.0 ms own latency; parity vs deep-filter 0.5.6 worst 1.73 LSB (PCM16) / -69.4 dB over 2 clips x 6 control settings; native controls (below) | MIT OR Apache-2.0 |
| `dpdfnet2-8k`, `dpdfnet8-8k` | ns | 8 kHz, 160/80 | lazy; output stays 48 kHz; 48 → 16 → 8 kHz (2:1 stage, 65-tap, ≈3.7 kHz cut: narrowband, content above 4 kHz is removed); 70.0 ms own latency; parity vs the official StreamEnhancer 1.5e-7 / 2.1e-7; 8 is heavy | Apache-2.0 |

Recurrent state: caller-owned caches and a fresh tract state per frame (`reset()`); DPDFNet starts from its
non-zero initial state.

Inverse STFT and overlap-add run in Tract (`Istft`, sonos/tract #3576), not JS: each STFT engine owns a pulsed Istft session
(GTCRN sqrt-Hann, FastEnhancer and UL-UNAS Hann, all window-product normalised; DPDFNet Vorbis, unnormalised; DFN3 Vorbis, scale-N; DTLN
rectangular with hop = N) and returns one finished hop. Its tail lives in the session's OpState, so `resetOla()` / `clearState()` use
`reset_state` and `saveState()` / `loadState()` use Tract's `export_state` / `import_state` (#3584). Snapshots stay inside one wasm instance
(Tract's state blob is in memory, tied to its plan; it is not bytes), so a worklet ↔ worker move still uses preroll replay.

## Pipeline (pipeline.mjs)
48 kHz in/out: the output stream always stays 48 kHz. 16 kHz models use a 193-tap Kaiser FIR 48↔16 kHz, so content above 8 kHz is removed. 8 kHz models go 48 → 16 → 8 kHz and back, so content above 4 kHz is removed (the 16 → 8 kHz stage low-passes at ≈3.7 kHz). The voice gate is not in this release. `setVad`, `setVadShadow`, `setVadParams`, and `vad` controls throw.

`attenLimDb` is an SDK-side mix (enhanced*(1-a) + input*a) for every model except DeepFilterNet3, where it goes to the model's own (mask-domain, libDF) limit and the SDK mix is off (`stats.model.nativeAttenLim`).

## Controls (models.json `controls`, rendered generically by the page)
Top-level `controls` holds groups of slider descriptors `{path, label, min, max, step, unit, note, showIf}`; an entry lists the groups it uses.
`listAudioModels()` returns them resolved (`resolveControls`: target, key, default from the entry's params). Ranges are UI limits (design choices).
- `dfn3` (`model.*`): attenuation limit (mask domain), post-filter beta, min / max-ERB / max-DF dB thresholds. Stats: `model.report` = `{kind: 'dfn3', lsnr, stage, stageCounts, params}`.

## Resampling
48 kHz in and out. One shared `Decimator3` (48→16, `pipeline.mjs`) feeds any 16 kHz / 8 kHz lane; 16 kHz models reuse that tap (no second 48→16 stage). It is skipped when nothing consumes it. `n16` still advances in lockstep. Turning a 16 kHz consumer on resets the filter (phase = `n % 3`, empty delay line); the first ~4 ms are settle. "None" (`setEngine(null)` / `setModel(null)`) drops the leftover lane so 16k/8k interpolators stop, and keeps the previous model's algorithmic delay so the audible delay and A/V offset do not jump; picking a model later uses that model's own delay and the existing switch fade.

## Execution (`execution` per model: `worker` | `worklet` | `auto`)
- Light (non-heavy) models default to `auto`. Heavy models default to `worker` (`gtcrn-16k`, `dfn3-48k`, `dpdfnet8-16k`, `dpdfnet8-8k`, `dpdfnet2-48k-hr`, `dpdfnet8-48k-hr`).
- `worker`: as in Threads. `worklet`: the worker hands the compiled Tract module and the weights to the worklet,
  which builds its own pipeline and crossfades to it (10 ms); the jitter buffer slides to 0, the worker keeps framing in standby
  (model-rate preroll only; the 16k/8k interpolators are not run, and are rebuilt on fallback).
- Fallback: a quantum whose processing exceeds 0.75 x 2.667 ms three times within 375 quanta, or once 4 x 2.667 ms, sends it back to the worker
  (the buffer slides back; dry input fills the gap). 100 ms grace while warming. These limits are design settings (`INLINE_DEFAULTS`, `setExecutionOptions`).
- `auto`: worklet when the model is not `heavy` and its measured p95 per hop on this device (worker bench at load) is < 0.5 x 2.667 ms, else worker. The same late-quantum fallback applies if the worklet overruns.
- Caveat (remaining): loading a model into the worklet runs Tract's optimiser on the audio thread: measured stall 49-60 ms (FastEnhancer-T) in headless Chrome on the box, i.e. one audible gap on the first worklet load / model switch onto a worklet-bound model. GTCRN is marked heavy so auto never attempts that path (measured load stall 225 ms, and a forced worklet run fell back from a 14 ms quantum). Chrome's AudioWorkletGlobalScope has no `performance`, so the worklet's timing
  uses Date.now (1 ms resolution; labelled in the stats). Measured (headless Chrome, box): FastEnhancer-T in the worklet, buffer 0 ms, total 21.3 ms vs 32.7-59.3 ms in the worker; auto bench p95 0.83 ms per hop (< 1.33 ms) → worklet.

## DeepFilterNet3 (`dfn3.mjs`, `tract-host.mjs`, `tract-pulse-wasm/`)
libDF ported to JS from `tract.rs` / `lib.rs` (Rikorose/DeepFilterNet 7b14b89; silence handling as in the released 0.5.6 binary: a hop with mean square < 1e-7
outputs zeros and does not update state; `silenceSkipFrames > 0` gives HEAD's behaviour, not parity-checked). Vorbis window 960/480, 32 ERB bands
(mean-norm, alpha from tau 1 s), 96 complex DF bins (unit-norm), encoder -> ERB decoder (gains) + DF decoder (order-5 coefs), stage by lsnr
(< min: zero, > maxErb: no processing, > maxDf: ERB only, else ERB + DF), optional post-filter, attenuation limit mixed with the delayed noisy spectrum.
The three graphs run as tract pulsed models (S axis, pulse 1) from `pulsefx_audio.wasm` (Tract v0.23.12, commit `0a2327ccc9747ff19729e57322647a4ad85d3044`, simd128; `tract-pulse-wasm/build.sh`, `tract-pulse-wasm/BUILD.json`). Synthesis is a Tract Vorbis Istft (scale-N); its OLA tail is part of the snapshot.
`tools/parity-dfn3.mjs <wav> <refdir> ...` compares with deep-filter CLI outputs (pass: <= 4 LSB and <= -60 dB). Timing: ≈1.0 ms median per 10 ms hop (node, box).

## Not done
DeepFilterNet2 (libDF HEAD rejects it; needs the v0.3.1 glue and a 0.3.1 reference binary). Removing the worklet load stall. Shadow-run model switching: a switch is a crossfade between lanes, not a pre-warm. `lookaheadMs` (always 0). CPU auto-fallback to suppress-always. SNR is `null`.

## Tests and tools
`cd sdk && node --test */*.test.mjs` (pulsefx-audio: `pulsefx-audio.test.mjs`, `jitter.test.mjs`, `adaptive.test.mjs`, `finish.test.mjs` (DFN3 parity on a short fixture in `test-fixtures/`, controls, execution, 8 kHz); the parity tests skip without their reference files in /tmp/parity or $PULSEFX_RESEARCH_DIR).
`tools/`: `pipeline-e2e.mjs` (every enabled model end to end), `parity-engine.mjs`, `parity-ulunas.mjs`, `adaptive-compare.mjs`, `offline.mjs`, `ref-dpdfnet.py`, `parity-dfn3.mjs`, `verify-install.mjs`.
`samples/playground/test-audio/headless-audio.mjs` (headless Chrome), `popout.mjs` (pop-out view at 1280x800 and 1440x900), `headless-finish.mjs` (execution modes, DFN3 + controls, manifest sliders, 8 kHz), `headless-models.mjs` (every enabled NS model is selected and must become the active model).
