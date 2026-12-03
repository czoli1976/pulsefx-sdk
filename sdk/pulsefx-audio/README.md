# pulsefx-audio (test-page SDK copy)

Noise suppression with a Silero VAD gate, track in / track out, on **Tract wasm only** (the page's
`sdk/pulsefx-video/fx_tract_wasm.wasm`, the same binary the face worker uses). Built 28 Nov 2026 from the research in
`$PULSEFX_RESEARCH_DIR` (REPORT.md, silero-vad.md, audio-stats-design.md, model-switching.md).

```js
import {createAudioEffects} from '/pulsefx-audio/index.mjs';
const ctx = new AudioContext({sampleRate: 48000});
const fx = await createAudioEffects({audioContext: ctx, wasmUrl: '/pulsefx-video/fx_tract_wasm.wasm', weightsUrl: '/samples/playground/weights/audio/',
  model: 'fastenhancer-t-48k', vad: {mode: 'passthrough'}});          // getUserMedia stays page-side. VAD gate default is off; pass vad: {enabled: true} to turn it on.
const out = await fx.process(micTrack);                               // MediaStreamTrack in -> MediaStreamTrack out
fx.setModel('gtcrn-16k'); fx.set({attenLimDb: 12, vad: {mode: 'attenuate', attenuateDb: -12}}); fx.setBypass(true);
fx.getStats().audio;   // model / vad / levels / latency / worklet
fx.addEventListener('speechstart', e => {}); // also speechend, gatechange, vaderror, stats, modelchange, modelloading, modelloaded, vadchange, error
fx.models({type: 'ns'});  fx.models({type: 'vad'});   // the same records as listAudioModels(), plus `loaded` (video: fx.models())
fx.setVad({enabled: true, engine: 'silero-v6.3-16k-adaptive'});     // VAD master (default: off) and/or the detector: any id of listAudioModels({type: 'vad'})
fx.setVadShadow('earshot-v2');                                      // run a second VAD for its probability only (never gates)
fx.set({vad: {gateMode: 'adaptive'}});                              // or set the gate logic directly: 'fixed' (default) | 'adaptive' (ours, see below)
fx.setVadParams({onDb: 8, absFloorDb: -50});                        // the current detector's own live parameters (Energy VAD)
fx.setModelParams({postFilterBeta: 0.02, attenLimDb: 18});          // the current model's own runtime controls (DeepFilterNet3)
fx.setControl('vad.hangoverMs', 300);                               // any `path` of a models.json control: vad.* -> set({vad}), detector.* -> setVadParams, model.* -> setModelParams
fx.setExecution('auto');                                            // 'worklet' | 'worker' | 'auto' | null (= the model's models.json value); stats: getStats().audio.execution
fx.setExecutionOptions({lateFraction: 0.75, lateCount: 3});         // tuning of the worklet's late-quantum fallback (INLINE_DEFAULTS)
// events: execution, modelparams, vadparams.   exports: ENERGY_DEFAULTS, DFN3_DEFAULTS, EXECUTION_MODES, CONTROL_TARGETS, resolveControls
```

## Threads
- **AudioWorklet** (`pulsefx-audio-worklet.js`): moves 128-sample quanta to the worker over a MessagePort and plays the processed samples
  after an **adaptive jitter buffer** (`jitter.mjs`): it starts one render quantum above the worker's turnaround, grows on late frames,
  shrinks slowly (bounds and steps are design settings, not measurements). If the worker is late it plays the input delayed by the same
  total latency (fails open) and counts the underrun. A one-off model load stall does not grow the buffer (`hold` message while a lazy
  model loads). By default no inference on the audio thread; with execution `worklet`/`auto` the model and the VAD run in the worklet (see Execution).
- **Worker** (`pulsefx-audio-worker.mjs`): Tract wasm, the enabled models (sha256-checked; `lazy` ones are fetched and instantiated on first
  selection), the VAD engines, and `pipeline.mjs`.
- **Page**: source, monitor, and the before/after scope (`samples/playground/js/audio-scope.js`).

## Latency (per model, no padding)
Each model runs at its own minimum: `minLatencySamples({rate, N, H, lag})` = N-1+lag at 48 kHz, 2*RS_DELAY+3*(N-1)+3+3*lag at 16 kHz (resampler
included), where `lag` is the model's look-ahead in model-rate samples (DPDFNet: 4 hops). A model switch crossfades lanes of different latency, so
it is smooth. Algorithmic latency before the jitter buffer: FastEnhancer 21.3 ms, GTCRN / DTLN / UL-UNAS 36.0 ms, **DPDFNet 64.0 ms (16 kHz) and 60.0 ms (48 kHz HR)** (4-hop look-ahead). The stats and the Audio budget show buffer ms; the panel shows an A/V
delay readout and an optional "match A/V" that delays only the audio, within BT.1359's +45/-125 ms window.

## Models: one list, `models.json` (schema 2), each entry has `type: 'ns' | 'vad'`
`listAudioModels({type, includeDisabled, manifest})` (synchronous, bundled models.json) returns the list; the page builds both selects from it.
An entry with `enabled: false` is listed with its `reason` and can not be selected; it is enabled only after parity with its reference. The loader
still accepts the earlier `{suppression, vad}` shape (`normalizeManifest`).

| id | type | rate, frame/hop | notes | licence |
|---|---|---|---|---|
| `fastenhancer-t-48k` (default) | ns | 48 kHz, 1024/512 | full band; auto default (worklet on the box: p95 0.83 ms per hop < 1.33 ms; load stall 49-60 ms) | code MIT, **weights licence not stated** (owner accepted) |
| `fastenhancer-b-48k` | ns | 48 kHz | larger; auto default (worker hop 1.35-1.48 ms of 10.67 ms in an earlier Chrome worker measurement, above the 1.33 ms auto budget, so auto stays on the worker on the box) | as above |
| `gtcrn-16k` | ns | 16 kHz | heavy (worker): worklet load stall 225 ms and a forced-worklet fallback from a 14 ms quantum (headless Chrome, box); like the other 16 kHz models, output stays 48 kHz but content above 8 kHz is removed | MIT |
| `dtln-16k` | ns | 16 kHz | auto default | MIT |
| `dpdfnet-baseline-16k`, `dpdfnet2-16k`, `dpdfnet4-16k`, `dpdfnet8-16k` | ns | 16 kHz, 320/160 | lazy; parity vs the official StreamEnhancer 1.8e-7 to 4.7e-7; 8 is heavy | Apache-2.0 |
| `dpdfnet2-48k-hr`, `dpdfnet8-48k-hr` | ns | 48 kHz, 960/480 | lazy, heavy (worker) | Apache-2.0 |
| `ulunas-16k` | ns | 16 kHz, 512/256 | lazy; parity vs the repo's shipped PyTorch outputs 1.3e-4 | MIT |
| `dfn3-48k` | ns | 48 kHz, 960/480 | DeepFilterNet3, official 3-graph ONNX on the pulsed Tract build (`pulsefx_audio.wasm`, second wasm, ≈19 MB); lazy, heavy (worker); 40.0 ms own latency; parity vs deep-filter 0.5.6 worst 1.73 LSB (PCM16) / -69.4 dB over 2 clips x 6 control settings; native controls (below) | MIT OR Apache-2.0 |
| `dpdfnet2-8k`, `dpdfnet8-8k` | ns | 8 kHz, 160/80 | lazy; output stays 48 kHz; 48 → 16 → 8 kHz (2:1 stage, 65-tap, ≈3.7 kHz cut: narrowband, content above 4 kHz is removed); 70.0 ms own latency; parity vs the official StreamEnhancer 1.5e-7 / 2.1e-7; 8 is heavy | Apache-2.0 |
| `silero-v6.3-16k` (default) | vad | 16 kHz, 512 + 64 context, 32 ms | label "Silero v6.3 (fixed threshold)"; Tract wasm | MIT |
| `silero-v6.3-16k-adaptive` | vad | same | label "Silero v6.3 (adaptive)": `instanceOf` the entry above (same model and state, no second copy), gate `gateMode: 'adaptive'` | MIT; gate logic ours |
| `energy-adaptive-16k` | vad | 16 kHz, 160 samples, 10 ms | label "Energy VAD (adaptive noise floor, go-mediatoolkit-based)": pure DSP, no model, binary output; not a speech model (tones and music fire it) | ours; design MIT, see NOTICE-THIRD-PARTY.md |
| `earshot-v2` | vad | 16 kHz, 256, 16 ms | Rust crate `earshot =2.0.0` compiled to its own wasm (`earshot-wasm/`), owner-approved exception to "Tract only"; parity vs the native crate 1.2e-4, 0 flips | MIT OR Apache-2.0 |

Each `vad` entry carries its own `gate` defaults (`gateMode`, thresholds, hangover or minSpeech / minSilence / speechPad); choosing an engine loads them. An entry with `instanceOf` shares another entry's detector.

Mezon-NS is never used, shipped or served. Recurrent state: caller-owned caches and a fresh tract state per frame (`reset()`); DPDFNet starts from its
non-zero initial state.

Inverse STFT and overlap-add run in Tract (`Istft`, sonos/tract #3576), not JS: each STFT engine owns a pulsed Istft session
(GTCRN sqrt-Hann, FastEnhancer and UL-UNAS Hann, all window-product normalised; DPDFNet Vorbis, unnormalised; DFN3 Vorbis, scale-N; DTLN
rectangular with hop = N) and returns one finished hop. Its tail lives in the session's OpState, so `resetOla()` / `clearState()` use
`reset_state` and `saveState()` / `loadState()` use Tract's `export_state` / `import_state` (#3584). Snapshots stay inside one wasm instance
(Tract's state blob is in memory, tied to its plan; it is not bytes), so a worklet ↔ worker move still uses preroll replay.

## Pipeline (pipeline.mjs, gate.mjs, adaptive.mjs)
48 kHz in/out: the output stream always stays 48 kHz. 16 kHz models and the VAD use a 193-tap Kaiser FIR 48↔16 kHz, so content above 8 kHz is removed. 8 kHz models go 48 → 16 → 8 kHz and back, so content above 4 kHz is removed (the 16 → 8 kHz stage low-passes at ≈3.7 kHz). The gate follows the VAD engine's frame (32 ms Silero, 16 ms Earshot):
`mode` (what happens to non-speech): `passthrough | attenuate | suppress-always` (`VAD_MODES`). With an NS model the model **always runs**;
the VAD only gates its output (passthrough = the denoised signal, attenuate = lower the denoised signal by `attenuateDb`, hangover / pre-roll /
crossfade applied to that). It never skips hops or passes the raw input through. Pre-roll replay is only used to re-warm a model that was frozen
in standby (worklet fallback) or while NS was off. With no NS model (VAD only), passthrough is still the dry input. Open until the first decision
and on any VAD error.

**`gateMode` (how speech is decided; `VAD_GATE_MODES`; set per VAD entry, or live with `fx.set({vad: {gateMode}})`):**
- `fixed` (default): enter at p >= threshold (0.5), stay while p >= threshold-0.15, leave after the 200 ms hangover.
- `adaptive` (**our own logic**, design after go-mediatoolkit's vad README, MIT, see `NOTICE-THIRD-PARTY.md`):
  1. decision layer after silero-vad `utils_vad.py`: `threshold`, `negativeThreshold` (default threshold-0.15, min 0.01), `minSpeechMs` (0), `minSilenceMs` (100),
     `speechPadMs` (30); all live-settable via `fx.set({vad: {...}})`. p below the negative threshold cancels a pending start; values in between leave a pending
     start or countdown as it is. The end pad keeps the gate open that much longer; at the start the pad (and minSpeech) only lengthens the model warm-up replay, because
     audio before the decision is already played.
  2. noise floor (`adaptive.mjs`): 10 ms frames of the 16 kHz VAD tap through a 2nd-order Butterworth 200 Hz high-pass and 4 kHz low-pass, E = 10 log10(mean x^2 + 1e-12)
     dBFS, floor clamped to [-90, 0], initialised from the first frame, falling with a 200 ms and rising with a 4 s time constant, frozen while the gate is in speech. A talker level
     is tracked the same way while voiced.
  3. threshold = base + shift, clamped to [0.2, 0.85]: shift = maxRaise (0.25) * clamp01((floor + 60) / 30) - maxLower (0.15) * clamp01((-30 - talker) / 30); the hysteresis gap is kept.
     **These mapping numbers (`ADAPTIVE_DEFAULTS`) are design choices, not measurements.** Stats: `vad.gateMode`, `vad.adaptive {floorDb, speechDb, threshold, negativeThreshold, shift, frozen}`.
  `tools/adaptive-compare.mjs` measures fixed vs adaptive with the real Silero on the VCTK clip at scaled noise levels (numbers in CHANGES-BATCH.md; a crude energy reference, one clip).

**Energy VAD** (`EnergyVad` in `engines.mjs`): after the Energy detector of the same README. 10 ms frames of the 16 kHz tap through a 4th-order Butterworth 200 Hz to 4 kHz band (the README gives the band, not the order; the order is our choice), E in dBFS, floor clamped to [-90, 0], from the first frame, fall 200 ms / rise 4 s, frozen while raw-voiced; raw-voiced when E > floor + 6 dB and E > -55 dBFS, stays so until E < floor + 3 dB; 30 ms onset; output 0 or 1; the 200 ms hangover is the gate's (fixed gate). Costs 1.28 us per frame (node, box CPU).

`attenLimDb` is an SDK-side mix (enhanced*(1-a) + input*a) for every model except DeepFilterNet3, where it goes to the model's own (mask-domain, libDF) limit and the SDK mix is off (`stats.model.nativeAttenLim`).

## Controls (models.json `controls`, rendered generically by the page)
Top-level `controls` holds groups of slider descriptors `{path, label, min, max, step, unit, note, showIf}`; an entry lists the groups it uses
(`controls: ['vad-prob', 'vad-common', 'vad-fixed']`). `listAudioModels()` returns them resolved (`resolveControls`: target, key, default from
the entry's gate / params). Ranges are UI limits (design choices). Groups:
- `vad-prob` (probability VADs only): stay threshold (`negativeThreshold`). `vad-common`: pre-roll, crossfade, attenuate dB (shown in attenuate mode).
- `vad-fixed` (Silero fixed, Earshot): hangover. `vad-adaptive`: min speech / silence, speech pad, floor rise / fall, threshold limits, max raise / lower.
- `energy-detector` (`detector.*`): on dB, off dB, absolute floor, onset, floor rise / fall.
- `dfn3` (`model.*`): attenuation limit (mask domain), post-filter beta, min / max-ERB / max-DF dB thresholds. Stats: `model.report` = `{kind: 'dfn3', lsnr, stage, stageCounts, params}`.

## Resampling
48 kHz in and out. One shared `Decimator3` (48→16, `pipeline.mjs`) feeds the VAD, the compare VAD, and any 16 kHz / 8 kHz lane; 16 kHz models reuse that tap (no second 48→16 stage). It is **skipped** when nothing consumes it (48 kHz model or no model, voice gate off, no compare VAD). `n16` still advances in lockstep. Turning a 16 kHz consumer on resets the filter (phase = `n % 3`, empty delay line); the first ~4 ms are settle. "None" (`setEngine(null)` / `setModel(null)`) drops the leftover lane so 16k/8k interpolators stop, and **keeps the previous model's algorithmic delay** so the audible delay and A/V offset do not jump; picking a model later uses that model's own delay and the existing switch fade.

## Execution (`execution` per model: `worker` | `worklet` | `auto`)
- Light (non-heavy) models default to `auto`. Heavy models default to `worker` (`gtcrn-16k`, `dfn3-48k`, `dpdfnet8-16k`, `dpdfnet8-8k`, `dpdfnet2-48k-hr`, `dpdfnet8-48k-hr`).
- `worker`: as in Threads. `worklet`: the worker hands the compiled Tract module, the weights and the VAD to the worklet,
  which builds its own pipeline and crossfades to it (10 ms); the jitter buffer slides to 0, the worker keeps framing + VAD in standby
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
The three graphs run as tract pulsed models (S axis, pulse 1) from `pulsefx_audio.wasm` (sonos/tract main `b6734741f`, no local patch, simd128; `tract-pulse-wasm/build.sh`, `tract-pulse-wasm/BUILD.json`). Synthesis is a Tract Vorbis Istft (scale-N); its OLA tail is part of the snapshot.
`tools/parity-dfn3.mjs <wav> <refdir> ...` compares with deep-filter CLI outputs (pass: <= 4 LSB and <= -60 dB). Timing: ≈1.0 ms median per 10 ms hop (node, box).

## Not done
DeepFilterNet2 (libDF HEAD rejects it; needs the v0.3.1 glue and a 0.3.1 reference binary). Removing the worklet load stall. Shadow-run model switching: a switch is a crossfade between lanes, not a pre-warm. `lookaheadMs` (always 0). CPU auto-fallback to suppress-always. SNR is `null`.

## Tests and tools
`cd sdk && node --test */*.test.mjs` (pulsefx-audio: `pulsefx-audio.test.mjs`, `jitter.test.mjs`, `adaptive.test.mjs`, `finish.test.mjs` (DFN3 parity on a short fixture in `test-fixtures/`, controls, execution, 8 kHz); the parity tests skip without their reference files in /tmp/parity or $PULSEFX_RESEARCH_DIR).
`tools/`: `pipeline-e2e.mjs` (every enabled model end to end), `parity-engine.mjs`, `parity-ulunas.mjs`, `parity-earshot.mjs`, `adaptive-compare.mjs`, `offline.mjs`, `ref-dpdfnet.py`, `parity-dfn3.mjs`, `verify-install.mjs`.
`samples/playground/test-audio/headless-audio.mjs` (headless Chrome), `popout.mjs` (pop-out view at 1280x800 and 1440x900), `headless-finish.mjs` (execution modes, DFN3 + controls, manifest sliders, 8 kHz), `headless-models.mjs` (every enabled NS model is selected and must become the active model).
