# Tract improvements for the FX SDK

Instructions for Cursor’s coding agent (and anyone working in the Tract-related parts of this tree). These are **local Tract change proposals** that would make FX SDK developers’ lives easier. They are not a commitment that any of them will land upstream, and they are **not** authorisation to open a pull request.

Prepared 29 Nov 2026 (Europe/London) from the SDK as installed in this folder and the box mirror of `~/fx-demo3`. Line numbers cite that tree. Tract source citations are from the box checkout of sonos/tract (the same tree `pkg/BUILD.json` records as `0.23.12-pre`, commit `7585828`).

A shorter backlog line also lives in [HANDOFF.md](HANDOFF.md) §14. When the two disagree, this file is the working brief.

---

## Agent instructions

**Who this is for.** Cursor’s agent (and a human doing the same work) when the task is in, or should be solved in, Tract rather than by adding more JavaScript around it.

**When to prioritise these items.** While working in any Tract-related part of the SDK, treat the nine items below as the preferred direction instead of deepening the current workarounds:

- Audio Tract host, engines, pipeline and worklet: `sdk/fx-audio/tract-host.mjs`, `engines.mjs`, `dfn3.mjs`, `dsp.mjs`, `pipeline.mjs`, `fx-audio-worker.mjs`, `fx-audio-worklet.js`, `tract-pulse-wasm/`
- CPU Tract glue (face + shared wasm): `sdk/fx-inference/tract-cpu.mjs`
- Video Tract / PixelLab glue: `sdk/fx-video/worker.js`, `sdk/fx-video/pkg/` (`pixel-lab-web`), `sdk/fx-video/compositor.js` (only where a Tract-side mask API would replace JS/WGSL)
- Wasm loading: `sdk/fx-core/load-wasm.mjs`
- Rebuild notes: [HANDOFF.md](HANDOFF.md) §6–7

**Owner rules (non-negotiable).** Same list as [AGENTS.md](AGENTS.md):

1. **Tract (sonos/tract) is the only inference runtime.** No onnxruntime, TF.js, MediaPipe runtime, and so on. ONNX is only a file format Tract loads. The single approved exception is **Earshot v2** (its own wasm, used only as the optional VAD).
2. **Do not rewrite PixelLab code.** `sdk/vendor/pixellab/` stays the unchanged upstream copy. Adapt PixelLab-derived files minimally, list every change one line each in `sdk/fx-video/PIXELLAB-CHANGES.md`, and regenerate the diff in `sdk/fx-video/adaptations/` (`fx-video.test.mjs` fails otherwise). **Keep PixelLab’s Cache API keying** (`pixel-lab-models`, keyed by model file name) and SHA-256 checks.
3. Unbacked controls are greyed and labelled. Never show a control that does nothing as if it worked.
4. **RVM stays fp32** in the model list (`rvm-fp32`), next to the fp16 default. Any automatic-precision policy must allow a per-model override so this entry is never dropped or silently remapped.
5. **Never invent numbers.** Every timing, score or size must be measured (say where: box, Mac, browser, Node) or labelled as an estimate or a design setting.
6. **No pushes, PRs, issues or comments to sonos/tract** (or any remote) unless the owner explicitly asks for that specific action. Propose patches in a local tract checkout and, if useful, a patch folder in this handoff tree. No new GitHub repos.
7. **Vonage/noise-suppression is strictly read-only:** do not push, branch, or modify it. Mezon-NS weights are never shipped, served or committed. No Vonage noise-suppression or ml-transformers code goes in this tree.
8. Defaults chosen by the owner stay as they are (RVM refine off and hold hidden; VAD off; light NS models `auto`, heavy ones `worker`) unless the owner changes them.

**How to land a Tract change in the SDK.** Patch Tract locally → rebuild the relevant wasm (`pixel_lab_web_bg.wasm`, `fx_tract_wasm.wasm`, and/or `fx_tract_pulse.wasm`) as in HANDOFF §6 → put the new SHA-256 in the manifests (`load-wasm.mjs` will refuse a mismatch; the hash is also the cache key) → run the SDK test suite (see “How to validate” at the end) → record behaviour in `CHANGES-BATCH.md` and HANDOFF.md. Do not bump `pkg/` by copying an unreviewed PixelLab rebuild.

---

## 1. Inverse STFT with overlap-add as an op (Vorbis and sqrt-Hann windows)

> **Status: merged upstream and used by the SDK (30 Nov 2026).** [sonos/tract#3576](https://github.com/sonos/tract/pull/3576) (Istft core / NNEF / pulse with Vorbis, sqrt-Hann and Hann OLA) merged 29 Nov 2026 13:26 UTC. The audio wasm is built from tract main `b6734741f` with no local patch, exposes it as `fx_load_istft`, and every STFT engine plus DFN3 now synthesises through it; the JS `irfft` and OLA buffers are deleted. Real-audio A/B against the old JS path: max |diff| 2.98e-8 to 4.47e-7, SNR 123.0 to 143.5 dB (CHANGES-BATCH.md, "Tract Istft and state APIs"). The analysis side (window + rfft) is still JS. The text below is the original request, kept for history.

**Priority / effort (estimate):** highest of the nine (HANDOFF §14 already calls this “the top one”). Medium-to-large Tract work (new core + pulse + NNEF op, window helpers, tests) plus a focused SDK glue swap. Not measured as a calendar estimate.

### Current SDK workaround

STFT, inverse STFT and overlap-add live entirely in JavaScript, outside the Tract graphs.

- **FFT / irFFT:** `sdk/fx-audio/dsp.mjs` `FFT` (`rfft` at lines 64–69, `irfft` at 71–80, numpy `irfft` convention scaled `1/n`). Power-of-two and mixed-radix 2/3/5 plans (320 and 960 for DPDFNet / DeepFilterNet3). Pre-sized scratch buffers; the class itself is not the leak. Engines call this every hop.
- **Windows:** `hannPeriodic` (line 84), `vorbisWindow` (line 86, DeepFilterNet / DPDFNet: `sin(π/2 · sin²(π(i+0.5)/n))`), `sqrtHannPeriodic` (line 87).
- **Per-engine analysis / synthesis:** `sdk/fx-audio/engines.mjs`
  - `SpecEngine.process` (34–52): `rfft(frame*win) → model → irfft * win`. GTCRN uses sqrt-Hann, FastEnhancer spec2spec uses periodic Hann (line 38).
  - `DpdfnetEngine.process` (57–79): Vorbis analysis and synthesis, hop = N/2, power-complementary so OLA needs no extra normalisation.
  - `UlunasEngine.process` (81–100): periodic Hann both ways.
  - `DtlnEngine.process` (102–124): unwindowed `rfft`, mask, `irfft`, then model 2; **plain** overlap-add (`synthWin = null`).
- **OLA normalisation:** `olaNorm` in `engines.mjs` 143–150 (`1 / Σ_k a[p+kH]·s[p+kH]` for the H samples that complete each hop; 1 when the engine has no windows).
- **OLA accumulator:** `pipeline.mjs` `ModelPath` (66–128): `_accumulate`, `_shift`, emit `acc[i] * norm[i]` for hop `H`.
- **DeepFilterNet3:** `dfn3.mjs` uses the same Vorbis window and `FFT.irfft` (lines 60–61, 116, 141, 173–182). `_ola` only repairs a silent-hop tail (`owing` / `owed`); the caller’s `ModelPath` still does the hop OLA. Synthesis scaling is `N * w[i]` because “our irfft is scaled 1/N, realfft’s inverse is not” (line 173).

Tract already has a **forward** `Stft` (`tract-core::ops::fft::Stft`, pulsified in `pulse/src/ops/fft.rs`, ONNX `STFT`, NNEF `tract_core_stft`) and a complex `Fft` with an `inverse` flag. It has ONNX `HannWindow` / `HammingWindow` / `BlackmanWindow`. A read-only survey (`/workspace/fx-audio-check/tract-dsp.md`, 28 Nov 2026) found **no `Istft` op**, no Vorbis or sqrt-Hann generator, and no general ISTFT overlap-add (OLA appears only on the pulsed `DeconvDelay` / ConvTranspose path; `examples/nemotron-voicechat/export.py` composes ISTFT that way). There is **no wgpu STFT kernel** in that survey. Isolated CPU milliseconds for the JS `irfft` / OLA path were **not measured**; `engine.lastMs` in `engines.mjs` times only `sess.run()`, not the FFT.

### Proposed Tract change

Add a first-class inverse STFT + overlap-add op, with built-in Vorbis and periodic sqrt-Hann (and Hann) windows, usable both as a graph node (pulsed wav-out) and from the C ABI the AudioWorklet already calls.

Sketch (Rust):

```rust
// tract-core/src/ops/fft.rs, alongside Stft
pub enum IstftWindow { HannPeriodic, SqrtHannPeriodic, Vorbis, Custom(Arc<Tensor>) }
pub enum IstftNorm { None, WindowProduct, ScaleN } // WindowProduct = 1/sum a[k]*s[k] per hop sample

pub struct Istft {
    pub axis: usize,
    pub frame: usize,      // N
    pub stride: usize,     // hop H
    pub window: IstftWindow,          // synthesis (and, if wanted, matching analysis)
    pub onesided: bool,               // n/2+1 bins, numpy/ONNX style
    pub norm: IstftNorm,
}
// Pulsify like Stft: keep an overlap tail of length N-H inside OpState.
```

Sketch (C ABI / JS, `fx_tract_wasm` / `tract-host.mjs`):

```js
// host.istft({nfft, hop, window: 'vorbis'|'sqrt-hann'|'hann', norm: 'window-product'|'none'|'n'})
// session.processSpec(spec) -> Float32Array of N (synthesis-windowed OLA contribution)
// or session.emitHop() -> Float32Array of H (normalised, ready to play)
```

Files it would touch in Tract (if the current layout holds): `core/src/ops/fft.rs`, `pulse/src/ops/fft.rs`, `nnef/src/ops/core/fft.rs`, `test-rt/suite-pulse/src/stft.rs`. No official ONNX `ISTFT` schema (as of the 28 Nov survey, onnx 1.23.2); prefer a NNEF `tract_core_istft` plus the C ABI rather than a fake ONNX op. Optional later: wgpu kernel (none exists today).

Tests in Tract: invert `Stft`+`Istft` on a sine / noise at N∈{320,512,960,1024}, H=N/2, each window, within a tight error (the SDK’s `fx-audio.test.mjs` uses `1e-5` for `rfft`/`irfft` alone). Pulse test: hop-by-hop matches a buffered offline ISTFT. Window unit tests against the formulas in `dsp.mjs` 84–87.

### Benefit

Removes a large, easy-to-drift chunk of JS DSP (`FFT.irfft`, three window functions, `olaNorm`, `ModelPath` OLA) that every NS engine except the identity path goes through. A rustfft wasm-SIMD inverse (tract already enables rustfft `wasm_simd`) should be at least as accurate as the mixed-radix JS FFT; **speed-up is an estimate — not measured**. Lets a future wav-in/wav-out pulsed graph include ISTFT instead of composing ConvTranspose OLA. Does not by itself move the **models** (they remain spec-in/spec-out); the SDK would call the op from glue, the same place it calls `FFT.irfft` today.

### Acceptance criteria

- Vorbis, periodic sqrt-Hann and periodic Hann match the SDK formulas bit-close enough that existing engine parity tests still pass (see “How to validate”).
- Hop OLA with `WindowProduct` matches `olaNorm` + `ModelPath` for FE / GTCRN / UL-UNAS; Vorbis N/2 needs no extra norm (DPDFNet / DFN3).
- DTLN plain OLA (`synthWin == null`) still works (`norm = None`).
- DFN3’s silent-hop tail repair (`dfn3.mjs` `_ola`) remains correct if the op owns the overlap tail, or stays in glue with that contract documented.
- Pulsed and offline paths agree. No new per-hop allocations on the bound-buffer path (item 3).

---

## 2. Streaming state as a first-class API (get / set / reset)

> **Status: merged upstream and used by the SDK (30 Nov 2026), within one wasm instance.** [sonos/tract#3584](https://github.com/sonos/tract/pull/3584) (`SimpleState::export_state` / `import_state` / `reset_state`) merged 30 Nov 2026 11:29 UTC. The ABI exposes it as `fx_state_export` / `fx_state_import` / `fx_state_free` (blob ids) and `fx_spawn` (a second session of the same plan); `fx_reset` uses `reset_state`; a blob from another plan is rejected. Limits of the merged shape: the blob is an in-memory object holding a weak link to its plan, with no byte form, so state cannot cross from the worklet's wasm instance to the worker's, and a model switch still uses preroll replay. Upstream `reset_state` panics on a session that never ran (the guard is in the still-open #3585); the wrapper drops such a session instead. `CarriedSession` and Silero state are model inputs/outputs, not Tract OpState, so their snapshots stay JS copies. The text below is the original request, kept for history.

**Priority / effort (estimate):** high — HANDOFF §14 lists “shadow-run (pre-warmed) switching” as not done, and this is what would make it honest. Medium effort: `OpState::save_to` / `load_from` already exist in Tract; the wasm ABI and the SDK switch path do not use them.

### Current SDK workaround

Two different state stories, neither of which can snapshot pulse/recurrent state out of Tract and load it into another session.

- **Caller-owned caches (most NS models, Silero).** `engines.mjs` `CarriedSession` (lines 13–32): “tract’s internal GRU/LSTM state is discarded every frame (fresh state, `reset()`)”. JS holds `this.states`, copies them into `s.input(j+1)` each `run()`, copies outputs back. `clearState()` restores `this.init` (zeros, or DPDFNet `stateInit` from `models.json`). `tract-host.mjs` / `tract-cpu.mjs` expose `reset()` → `fx_reset` only. `SileroVad` (152–166) carries `state` and `ctx` the same way, with `reset()` zeroing both.
- **Pulse state kept inside Tract (DeepFilterNet3).** `dfn3.mjs` loads three pulsed graphs via `pulse.loadPulsed` (`tract-host.mjs` 44–49, `fx_load_pulsed`). `sdk/fx-audio/tract-pulse-wasm/src/lib.rs`: `Model.state: Option<TypedSimpleState>` is created on first `run` (lines 68–73) and **cleared only** by `fx_reset` (line 126: `m.state = None`). There is no `fx_state_get` / `fx_state_set`. JS-side DFN3 also keeps its own buffers (`ybuf`, `xbuf`, `meanNorm`, `unitNorm`, `amem`, `tail`) in `clearState()` (82–89).
- **Model switch / crossfade.** `pipeline.mjs` `AudioPipeline.setEngine` (263–288): a new engine is `clearState()`’d (line 276, “a model swap is a real discontinuity: start that model from zero state”) and a new `Lane` is built. The previous lane keeps running on the live input and is crossfaded out over `switchFadeMs` (default 50 ms, `PIPELINE_DEFAULTS` line 130). Switching **back** to an engine still in `this.fading` revives that lane (state never stopped). A cold model otherwise fades in through its gate ramp “until its first frames are valid”.
- **Re-warm without a state API.** `ModelPath.push` (103–113) on resume after standby / NS-off **replays preroll frames** (outputs discarded) to re-warm kept state. `fx-audio-worker.mjs` `warmEngine` (around lines 64–68, 96–107, 227–236) runs silence through a freshly loaded model, then `clearState()`, so the first real frames do not pay wasm/JIT — it does **not** copy state onto a second instance. HANDOFF §14: “shadow-run (pre-warmed) switching” is explicitly not done.

Inside Tract, `SimpleState` is `Clone` (`core/src/plan.rs`) and `OpState` has `save_to` / `load_from` (`core/src/ops/mod.rs` 89–100), but that is not exposed on the C ABI or in the JS host.

### Proposed Tract change

First-class get / set / reset of pulse and recurrent session state, stable enough to load into another runnable of the **same** optimised model (same plan / same pulsed shapes).

Sketch (Rust):

```rust
// On TypedSimpleState / SimpleState
fn export_state(&self) -> TractResult<StateBlob>;     // op_states via OpState::save_to, versioned
fn import_state(&mut self, blob: &StateBlob) -> TractResult<()>;
fn reset_state(&mut self) -> TractResult<()>;         // already approximated by dropping state
```

Sketch (C ABI, both `fx_tract_wasm` and `fx_tract_pulse.wasm`):

```c
size_t fx_state_len(uint32_t h);
int    fx_state_get(uint32_t h, uint8_t *dst, size_t len);
int    fx_state_set(uint32_t h, const uint8_t *src, size_t len);
void   fx_reset(uint32_t h);   // already present
```

Sketch (JS, `tract-host.mjs`):

```js
session.getState()  // Uint8Array (opaque, same-plan only) or a documented list of tensors
session.setState(buf)
session.reset()
```

Tests in Tract: run K hops, `export_state`, new `SimpleState` on the same plan, `import_state`, next hop matches the original session; `reset` matches a fresh session; a blob from a different plan is rejected; pulse (S = 1) and ordinary carried-IO models both work. SDK tests: `setEngine` can optionally `setState` from a shadow session that has been fed the same recent audio; DFN3 parity still holds after a get/set round-trip.

### Benefit

Enables a true pre-warm / shadow-run model switch: the new model can be warmed on recent audio (or handed a compatible snapshot) **before** the crossfade, instead of starting from zeros and waiting for preroll + overlap to become valid. Reviving a fading lane would still be the cheap path when the same JS object is alive; get/set matters when the worklet loads a **new** instance (today that costs a measured 49–60 ms optimiser stall for FastEnhancer-T in headless Chrome on the box — see item 3 — and a cold recurrent state on top). Different models still cannot share state; preroll replay remains the fallback.

### Acceptance criteria

- Get / set / reset on pulsed DFN3 graphs and on `CarriedSession`-style models, with a rejected-blob error on plan mismatch.
- A shadow session warmed on the last `preRollMs` of audio, then `setState` into the audible session, produces the same next hop as a single session that ran those hops (within the existing parity tolerances).
- `fx_reset` / `session.reset()` still matches today’s “drop TypedSimpleState” / `clearState()` behaviour, including DPDFNet `stateInit`.
- No get/set in the per-hop path unless the SDK asks.

---

## 3. Allocation-free, synchronous run path for the AudioWorklet (pre-sized buffers)

> **Note (30 Nov 2026):** the local `run_reuse` patch (`tract-pulse-wasm/patches/`) is no longer applied; the wasm now builds from plain tract main. Until [sonos/tract#3585](https://github.com/sonos/tract/pull/3585) (still open, not used) lands, `fx_run` uses `SimpleState::run`, which takes and returns a `TVec`: the measured steady-hop count is 2 small allocations per hop for a 5-input model (`tests/steady_hop.rs`, `SPILLS = 2`); input tensors themselves are still not cloned.

**Priority / effort (estimate):** high for worklet reliability; medium effort (stop cloning in the wasm `Model::run`, bind pre-sized buffers, then tidy the JS worklet quantum path).

### Current SDK workaround

The worklet already runs inference **synchronously** per 128-sample quantum (`fx-audio-worklet.js` `inlineProcess`, lines 111–128, calling `AudioPipeline.process`). That part of the request exists. What is not allocation-free:

- **Every quantum allocates a transferable input block:** `process()` at lines 151–162 does `const block = new Float32Array(len)` and `this.worker.postMessage({i: n0, d: block}, [block.buffer])`. The inline path also writes that same `block` into the pipeline first.
- **Default output alloc in the pipeline:** `pipeline.mjs` 357: `process(input, output = new Float32Array(input.length))`. The worklet does pass `inl.out` (pre-sized at line 43, reallocated only if `len` changes, line 114), so this default is not hit on the inline path; other callers can still allocate.
- **New typed-array views into wasm memory on every I/O:** `tract-host.mjs` 21–23 and `tract-cpu.mjs` 26–28: `input(i)` / `output(i)` are `new Float32Array(x.memory.buffer, ptr, len)` each call. If `memory.buffer` detaches after a grow, that is necessary; on a steady heap it is still a view allocation per input/output per hop.
- **The wasm host clones inputs every `fx_run`:** `tract-pulse-wasm/src/lib.rs` `Model::run` 68–80 builds a new `ArrayD` from `d.clone()` each run and `clear()` + `extend_from_slice` on the output `Vec`s. The same pattern is the C ABI used by the non-pulse wasm.
- **Load-time stall (related, not an alloc issue):** loading a model into the worklet runs Tract’s optimiser on the audio thread. Measured in headless Chrome on the box (fx-audio README / HANDOFF §14): **49–60 ms** for FastEnhancer-T (one audible gap); **225 ms** for GTCRN (marked `heavy`; a forced worklet run fell back from a 14 ms quantum). Chrome’s `AudioWorkletGlobalScope` has no `performance`; timing uses `Date.now` (1 ms resolution, labelled in the stats). **Per-quantum allocation cost is not measured.** FastEnhancer-T in the worklet: buffer 0 ms, total 21.3 ms vs 32.7–59.3 ms in the worker (headless Chrome, box).

The rest of the hop path is already careful: `dsp.mjs` header says “no allocation in the per-sample paths”; engines preallocate `tmp` / `spec` / `out`.

### Proposed Tract change

A bound-buffer, allocation-free, synchronous `run` on a prepared session.

Sketch (C ABI):

```c
int fx_bind_input(uint32_t h, size_t i, float *ptr, size_t len);   // or index into a pre-sized slot
int fx_bind_output(uint32_t h, size_t i, float *ptr, size_t len);
int fx_run(uint32_t h);    // no Vec clone / grow; writes bound outputs; 0 ok
```

`Model::run` should use the bound slices in place (or a once-allocated `TValue` wrapping them), not `d.clone()`. `fx_reset` must not reallocate the bound slots.

Sketch (JS):

```js
const s = tract.load(bytes, shapes);          // allocates slots once
s.input(0).set(frameSpec);                    // reused view, documented to be valid until the next memory grow
s.run();                                      // sync, no alloc in the steady state
use(s.output(0));
```

Optional but valuable for the 49–60 ms stall (separate from per-run allocs): an **async optimise** or a way to serialise an already-optimised plan on the worker and `fx_load_prepared` on the worklet so the audio thread never runs the optimiser. Label any expected stall reduction as an estimate until it is measured in an AudioWorklet.

SDK follow-up (once Tract is alloc-free): reuse one worklet input `Float32Array` (or a `SharedArrayBuffer` ring) instead of `new Float32Array(len)` every quantum; keep passing a pre-sized `output`.

### Benefit

Stops GC and wasm-heap churn on the audio thread, which is the difference between a stable worklet path and a late-quantum fallback (design limits: 0.75 × 2.667 ms three times in 375 quanta, or once at 4 × 2.667 ms — `INLINE_DEFAULTS`, not measured as “caused by allocs”). A prepared-plan load would address the **measured** 49–60 ms FastEnhancer-T stall; that is the user-audible win if it lands. Steady-state alloc removal is still worth doing; do not claim a millisecond number for it until it is measured.

### Acceptance criteria

- A hop on a warmed session (`CarriedSession` and a pulsed DFN3 graph) allocates no wasm `Vec` and no new JS heap buffers in the host, except after a memory grow (documented). A test can hook `ArrayBuffer` / a custom allocator in the wasm tests.
- `fx_run` stays synchronous and safe to call from an AudioWorklet (no promises, no locks that can block on the worker).
- Existing engine parity tests still pass. Worklet late-quantum fallback tests in `finish.test.mjs` still pass.
- If a prepared-plan load is included: measure worklet load stall again in headless Chrome (box and, if possible, the Mac) and publish the new figures with the same labels as the 49–60 ms baseline.

---

## 4. Make `pixel-lab-web` a real published crate or npm package with versioned exports

**Priority / effort (estimate):** medium priority, small-to-medium effort (packaging, versioning, CI). Best cut a public version after items 5–8 have a stable API, or publish a 0.x now and bump when those land. The npm/crates.io name and org are not decided here.

### Current SDK workaround

The Segmenter is a **vendored wasm-bindgen build**, not a package the SDK can depend on by version.

- Upstream crate: `sonos/tract` `examples/pixel-lab/web/Cargo.toml` — `name = "pixel-lab-web"`, `version = "0.1.0"`, **`publish = false`**. It depends on the in-tree `tract` API crate (`api/rs`) with `onnx`, `profile`, `wgpu`, `unstable-wgpu-async`.
- SDK copy: `sdk/fx-video/pkg/` (`pixel_lab_web.js`, `pixel_lab_web.d.ts`, `pixel_lab_web_bg.wasm` ≈ 27.1 MB, `snippets/`, `BUILD.json`). `BUILD.json` is the only version record: `{ "tract": "0.23.12-pre", "commit": "7585828", "builtAt": "2026-11-28T17:53:19.221Z" }` (times as stored, UTC). Written by `sdk/fx-video/write-build-json.mjs` (reads Tract; never writes to it).
- Load path: `sdk/fx-video/worker.js` `wasm()` (lines 38–48) imports `./pkg/pixel_lab_web.js` and passes a `WebAssembly.Module` from `load-wasm.mjs` into the **unchanged** glue (`loaded.default({module_or_path})`). Public typings: `Segmenter.create`, `create_rvm`, `device()`, `graph()`, `mask_texture()`, `run(canvas: OffscreenCanvas)`, `set_ratio` (`pixel_lab_web.d.ts`).
- HANDOFF §6 notes a crates.io `tract 0.23.11` has the Rust APIs but **not** the `pixel-lab-web` wrapper (“it lives only in the git example”). The shipped `pkg/` is also missing `use_cooperative_matrices` (worker.js imports it; harmless today because cooperative matrices stay off unless requested). `sdk/.gitignore` ignores `fx-video/pkg/`.
- There is no `package.json`, no npm name, and no versioned export map beyond the wasm-bindgen default + `Segmenter`.

### Proposed Tract change

Publish `pixel-lab-web` as a real crate and, for the browser SDK, a versioned npm package (for example `@sonos/pixel-lab-web` — name TBD with the owner) whose exports are stable across the wasm-bindgen glue churn.

Sketch of the published surface (JS):

```js
export { Segmenter, initSync } from './pixel_lab_web.js';
export default init;
export const BUILD = { tract: '0.23.x', commit: '...', pkgVersion: '0.2.0' };
export function use_cooperative_matrices() { /* always present, even if a no-op */ }
```

Rust: set `publish = true` (or move the crate out of `examples/` into a first-class package), feature-gate browser APIs, CI that builds the wasm target and publishes the npm tarball with `BUILD.json` embedded. Semver: glue-only changes are patches; new `Segmenter` methods are minor; removals / `run()` contract changes are major.

SDK follow-up: depend on the versioned package (or vendor a **named version** tarball) instead of an unlabelled `pkg/` tree. Keep PixelLab cache keying. List any worker.js import-path change in `PIXELLAB-CHANGES.md`.

### Benefit

SDK developers can pin, upgrade and diff Tract/PixelLab wasm like any other dependency, instead of rebuilding from a git SHA and hoping `BUILD.json` was written. Removes the “export missing from this build” class of bug (HANDOFF §6 `use_cooperative_matrices`). Does not by itself change runtime performance.

### Acceptance criteria

- A version number is on both the crate and the npm tarball; `Segmenter` + `init` + `use_cooperative_matrices` + `BUILD` are documented exports.
- The SDK (or a thin fork in this tree) builds and `./test.sh` passes against that published artefact.
- A rebuild still updates wasm SHA-256 in `sdk/fx-inference/models.json`.
- No PixelLab rewrite; the published crate remains the example wrapper, not a new segmenter.

---

## 5. Mask post-processing on the GPU inside Tract (`WgpuMask`)

**Priority / effort (estimate):** medium priority, large effort (port three compositor passes, match visuals, API design). Do this without rewriting PixelLab; ideally the compositor only samples an already-finished mask.

### Current SDK workaround

Temporal smoothing, guided upsampling and contour cleanup all run in the **JS compositor’s WGSL**, after Tract has written a raw mask texture. `WgpuMask` (`tract/api/rs/src/wgpu_web.rs` 47–91) only allocates an RGBA8 texture and `write()`s a contiguous f32 tensor onto it.

- **Guided upsample / “Smooth mask edges” (`refine`):** `sdk/fx-video/compositor.js` `refinedAlpha` (lines 73–76 comment, 143–159, used at 168). 5×5 neighbourhood of the **model-resolution** mask, each tap weighted by spatial Gaussian and how close the **frame colour** is to the centre pixel, so the edge follows the image rather than the low-resolution grid. Owner default: **off for RVM**, on for every other model (`model-select.mjs` 24–29, `refinesByDefault`).
- **Temporal smoothing / “Hold uncertain mask”:** compositor `HOLD` shader (lines 200–222) and `settleHold` / `drawHold` / `ensureHoldTextures` (342–401). Mixes the new score toward the previous blended score by uncertainty around 0.5 (`BLEND_KEEP = 0.9`, `SHOW_BACKGROUND = 0.1`, `SHOW_PERSON = 0.7` from `sdk/fx-compositor/mask-hold.mjs`). Ping-pong textures at mask resolution. Hidden / unsupported for RVM (`holdsUncertainMask`). CPU helper `holdMask()` in `mask-hold.mjs` is the same rule for tests.
- **Contour cleanup:** `nearEdge` / `regionAgrees` / one-pixel crack fill in the `COMPOSITE` shader (lines 107–139, 171–179): drop coverage that no longer matches the key frame under motion, fill a 1-pixel crack only inside a patch that matched.
- The worker (`worker.js` 195–198, 344–365) still asks the compositor to `draw(refine, view, {hold, motion})` every frame. Refinement and hold are compositor concerns, not Segmenter concerns.

### Proposed Tract change

Optional post-process chain on `WgpuMask` (or a sibling type), run on the inference device after the matte is written, before JavaScript samples `mask_texture()`.

Sketch (Rust / wasm-bindgen):

```rust
pub struct MaskPostProcess {
    pub temporal_smooth: bool,   // HOLD / holdMask rule
    pub guided_upsample: bool,   // refinedAlpha, needs the camera texture or a view of it
    pub contour_cleanup: bool,   // near-edge agree + crack fill; needs motion key if used
}
impl WgpuMask {
    pub fn set_post_process(&mut self, cfg: MaskPostProcess) -> Result<()>;
    // guided upsample may need a handle to the frame texture on the same device
    pub fn set_guide_frame(&mut self, frame: /* GPUTexture or imported frame */) -> Result<()>;
}
```

Sketch (JS):

```js
segmenter.setMaskPostProcess({ temporalSmooth: true, guidedUpsample: true, contourCleanup: true });
```

Port the existing WGSL constants and formulas unless a measured improvement is documented. Tests: golden masks (or a shader-level unit test) against `holdMask` and a recorded `refinedAlpha` neighbourhood; a flag to disable all three must produce today’s raw `WgpuMask` output.

SDK follow-up: once this is correct, `compositor.js` can sample the post-processed texture and skip its copies of those passes. That **is** a PixelLab-derived edit — list it in `PIXELLAB-CHANGES.md` and regenerate `adaptations/compositor.js.diff`. Do not “clean up” the rest of the compositor while you are there.

### Benefit

Keeps mask cleanup next to inference on the same queue (no extra JS bookkeeping, one place to feature-detect). Opens the door to doing guided upsample at mask rate rather than re-running a 5×5 at every output pixel of every composited frame. **Latency/memory wins are estimates — not measured on a real GPU.** Visual behaviour can stay identical if the ports are faithful.

### Acceptance criteria

- Each of the three stages can be toggled independently and is a no-op when off (bit-identical to today’s raw mask write, modulo documented format).
- With all three on, a still-frame and a short motion clip match the current compositor look within a documented tolerance (or a screenshot test).
- RVM still starts with refine off and hold unsupported; explicit `refine: true` still works.
- Shared-device and two-device (`MaskRelay`) worker paths both work. PixelLab diffs stay minimal and listed.

---

## 6. Browser stats and profiling API

**Priority / effort (estimate):** medium priority, medium effort (timestamp-query feature detection is the delicate part; adapter/backend/fallback are smaller).

### Current SDK workaround

Timings are **wall-clock around `queue.onSubmittedWorkDone()`**, not GPU timestamp queries. There is no Tract-provided adapter/backend snapshot, and no Tract-level “we fell back to CPU” signal.

- **Inference ms:** `worker.js` `SharedMask.infer` (170–184): `performance.now()` around `segmenter.run(modelCanvas)` then `await tractPoll.track(tractDevice.queue.onSubmittedWorkDone())`, posted as `{mask}`. This includes JS submit time and whatever Firefox completion-poll work `firefox-poll.mjs` adds, not a shader timestamp.
- **Composite ms:** `present()` (202–211): `performance.now()` from submit to `device.queue.onSubmittedWorkDone()`, posted as `{compositeMs}`. `video-effects.mjs` stores that on `stats.compositeMs` (199) and `getStats()` (444–446) returns `{sent, drops, mask, compositeMs, outputFrames, gpuFrames, liveSince, delay, props}`.
- **Inspector:** `sdk/fx-core/inspector.mjs` `inspectorView` (82–126) plots `compositeMs` as the “composite” sparkline (detail “GPU textures …”), and `latencies` as inference. It does not know GPU vs CPU.
- **Backend / fallback (SDK, not Tract):** `sdk/fx-core/backend-picker.mjs` `getStats()` / `fallbackReason` (`'webgpu unavailable'`, …). `host.js` `createDevices` returns `backend` and subgroup-matrix status, with **no** `device.lost` handler and no `adapter.requestAdapterInfo()` / `adapter.info` export to the page. `video-effects.mjs` `adapterHasF16()` (41–43) only checks `adapter.features.has('shader-f16')`.
- Audio already has richer hop timing (`pipeline.mjs` `stats()`, `index.mjs` `getStats()`), still from `performance.now` / `Date.now` in the worklet (1 ms resolution, labelled).

A search of the Tract tree for `timestamp_query` / `writeTimestamp` found **no** use.

### Proposed Tract change

A stats API on the browser wgpu path.

Sketch (JS / wasm-bindgen):

```js
segmenter.profilerEnable({ timestampQueries: 'auto' }); // 'auto' | 'off' | 'on' (throws if on and unsupported)
const s = segmenter.stats(); // last run or running totals, documented
// s = {
//   inferenceGpuMs: number | null,     // timestamp-query delta when available
//   inferenceMethod: 'timestamp-query' | 'queue-done' | 'unmeasured',
//   adapter: { vendor, architecture, device, description, backend }, // from requestAdapterInfo / adapter.info
//   features: { shaderF16, subgroups, timestampQuery },
//   cpuFallback: false,
//   cpuFallbackReason: null | string,
//   precision: 'f16' | 'f32' | 'mixed',
// }
```

Feature-detect timestamp queries; if the adapter lacks them or a query set fails, return `inferenceGpuMs: null` and `inferenceMethod: 'queue-done'` — never invent a GPU time from wall-clock without labelling it. CPU-fallback detection should flip when Tract actually ran a CPU path, not only when the SDK’s picker chose `wasm` up front.

Tests: unit tests with a mock device that has / lacks timestamp queries; a browser e2e that asserts `adapter.backend` is populated and that `inferenceGpuMs` is either a finite number or null with the matching method.

SDK follow-up: `getStats()` and the inspector sparkline should prefer `inferenceGpuMs` when `inferenceMethod === 'timestamp-query'`, and should show `cpuFallback` explicitly.

### Benefit

Developers can tell GPU time from queue-wait and from JS, and can see which adapter/backend actually ran — the gap that today makes the inspector’s “GPU” figures easy to misread. Needed to validate items 5, 7 and 8 with honest numbers. No claimed millisecond saving.

### Acceptance criteria

- Timestamp-query path measured on a browser that supports it (say which browser and machine).
- On a browser without timestamp queries, stats still return adapter info and a labelled wall-clock fallback; no thrown error in the default `'auto'` mode.
- CPU fallback is true only when Tract ran on CPU for that session or run.
- Does not regress the Firefox completion poll.

---

## 7. Zero-copy video in (`VideoFrame` and `GPUExternalTexture`)

**Priority / effort (estimate):** high for video latency, medium effort to expose the `VideoFrame` path that already exists in Tract’s wgpu ingest; `GPUExternalTexture` is blocked on wgpu (see below).

### Current SDK workaround

A camera frame is copied several times before Tract sees it, and Tract will only ingest an `OffscreenCanvas`.

1. `video-effects.mjs` `launch` / `grabCameraFrame` (310–341): `createImageBitmap(video)` on the page, transferred to the worker as the `frame` payload (`sendFrame` at 301). Backgrounds and logos take the same bitmap path.
2. `worker.js` `command('frame')` (344–365): `frameContext.drawImage(bitmap, …)` onto `frameCanvas` (a full-size `OffscreenCanvas` 2D context, created at 266–269), then `composer.uploadFrame(frameCanvas)` (`compositor.js` 444–451: `copyExternalImageToTexture` onto a ring texture) and, for inference, `modelContext.drawImage(frameCanvas, 0, 0, modelW, modelH)` (line 221) onto `modelCanvas`.
3. `segmenter.run(modelCanvas)` (`worker.js` 174). The published typings only accept `OffscreenCanvas` (`pixel_lab_web.d.ts` 39). Upstream, `Tensor::from_canvas` / `from_canvas_normalized` (`tract/api/rs/src/wgpu_web.rs` 14–42) wrap `wgpu::ExternalImageSource::OffscreenCanvas` only.

Already in Tract but **not** on `Segmenter.run`: `tract/wgpu/src/kernels/ingest.rs` documents wasm ingest via `copy_external_image_to_texture` for `VideoFrame` / `ImageBitmap`, and implements `tensor_from_video_frame` (line 341). The same file says wgpu 30 web **`create_external_texture` is unimplemented**, so a true `GPUExternalTexture` path is not available there today. PixelLab’s own example page still uses `createImageBitmap(video)` (`examples/pixel-lab/web/site/main.js`).

Cost of the switch-time extra `drawImage` is “not measured on a real GPU” (HANDOFF §10). The rest of this copy chain is also **unmeasured** on a real GPU.

### Proposed Tract change

Accept a `VideoFrame` (and, when wgpu supports it, a `GPUExternalTexture`) directly on the Segmenter / `Tensor` ingest path, including optional in-GPU resize + normalisation so the SDK can skip the 2D `modelCanvas`.

Sketch:

```rust
impl Tensor {
    pub fn from_video_frame(frame: web_sys::VideoFrame) -> Result<Self> { /* already in wgpu ingest */ }
    pub fn from_video_frame_normalized(frame, mean, std) -> Result<Self> { /* new thin wrapper */ }
    // later, when wgpu implements it:
    // pub fn from_external_texture(tex: GpuExternalTexture, width, height) -> Result<Self>;
}
impl Segmenter {
    pub fn run_video_frame(&self, frame: web_sys::VideoFrame) -> Result<()>;
    pub fn run_video_frame_at(&self, frame, src_rect) -> Result<()>; // crop/scale in the ingest shader
}
```

Document clearly that `GPUExternalTexture` is a follow-up gated on wgpu, not a stub that pretends to work. Tests: a fixture `VideoFrame` (or a canvased I420/NV12 frame) produces the same NCHW tensor as `from_canvas_normalized` on the same picture, within a tight error; closed frames error cleanly.

SDK follow-up (minimal PixelLab worker change, listed): transfer a `VideoFrame` (or ImageBitmap, already copy-on-write in some browsers) to the worker and call `run_video_frame`, keeping `uploadFrame` for the compositor until it can take the same handle. Do not break the `createImageBitmap` retry path for looping sample clips (`PENDING_GRAB_ATTEMPTS`).

### Benefit

Drops the page `createImageBitmap` + worker 2D `drawImage` + second `drawImage` into `modelCanvas` in front of inference. That is the main ingest cost today; **milliseconds saved are an estimate until measured** with item 6’s GPU timers on a real camera. Colour conversion can stay on the GPU (Tract already has NV12 / RGB565 ingest kernels for the native path).

### Acceptance criteria

- `Segmenter.run_video_frame` is documented and covered by a test against the canvas path.
- Shared-device and separate-device workers still composite correctly.
- `GPUExternalTexture` is either implemented or explicitly “not supported” (no dummy that fails at runtime without a feature check).
- PixelLab worker changes are listed; vendor/pixellab copy unchanged.

---

## 8. Automatic precision (per-device policy picking f16 or f32)

**Priority / effort (estimate):** medium priority, small-to-medium effort — the SDK already does most of the policy in JS. The Tract-side piece is a reusable policy object plus an override so **RVM can stay fp32**.

### Current SDK workaround

Precision is chosen in **JavaScript**, by picking a model file and a `f16_body` flag, not by Tract inspecting the device and converting a single graph.

- **Family / file pick:** `model-select.mjs` `resolveVariant` (57–63) and `selectModel` (72–93). Rule 2: when variants differ (`fp16` in `file`/`url` via `isFp16`, line 39), prefer fp16 if `shaderF16 !== false` (treat unknown as “maybe yes”), otherwise the non-fp16 variants. Soft: if none match, nothing is dropped. **Exact ids are never remapped** (line 19, 83–86) — `rvm-fp32` stays `rvm-fp32`. Asking for the family `'rvm'` applies the precision rule (without `shader-f16`, `'rvm'` → `rvm-fp32`; README / tests).
- **Adapter probe:** `video-effects.mjs` `adapterHasF16()` (41–43) is only `adapter.features.has('shader-f16')`.
- **Run flag:** `models.mjs` `runsF16(entry, requested)` (113–115): always on for `f16Body` (Longpipe), on request for `f16Option` (MediaPipe, MODNet). `worker.js` 236: `Segmenter.create(..., runsF16(m, payload.f16))`. RVM uses `Segmenter.create_rvm` (file dtype kept; recurrent state follows the file — HANDOFF §7 / PixelLab README).
- **Owner rule:** `rvm-fp32` stays in the list next to the fp16 default (`rvm`). `features.fp16` is `unsupported` for `rvm-fp32`.

Tract already supports mixed dtypes and f16 body options (HANDOFF §7, PRs #3507 / #3521 / #3452). What it does not expose is a single “pick f16 or f32 for this device, with per-model overrides” policy the SDK can call.

### Proposed Tract change

A per-device policy, with an explicit per-model (or per-session) override.

Sketch:

```rust
pub enum Precision { F16, F32, Auto }
pub struct PrecisionPolicy {
    pub default: Precision,          // Auto = shader-f16 ? F16 : F32
    pub overrides: HashMap<String, Precision>, // e.g. "rvm" => F32
}
impl PrecisionPolicy {
    pub fn resolve(adapter: &AdapterInfo, model_id: &str) -> Precision;
}
impl Segmenter {
    pub fn create_with_policy(..., policy: &PrecisionPolicy) -> Result<Self>;
}
```

JS:

```js
const policy = Tract.precisionPolicy({ default: 'auto', overrides: { rvm: 'f32', 'rvm-fp32': 'f32' } });
// createVideoEffects({ precision: policy }) or Segmenter.create(..., { precision: 'f32' })
```

**`overrides` must win.** The owner rule “RVM stays fp32” means: the `rvm-fp32` weights and a fp32 run must remain selectable, and a family-level `'rvm'` request may still default to fp16 when `shader-f16` is present — but Auto must not quietly convert a session that asked for fp32, and must not hide `rvm-fp32` from `listModels()`.

Tests: adapter with and without `shader-f16`; override forces f32; exact id `rvm-fp32` never remapped; Longpipe still requires f16 (or fails clearly if the adapter cannot).

### Benefit

Gives SDK developers one place to ask “what should this device run?” instead of re-implementing file-name heuristics. Safer upgrades when new fp16 variants appear. No measured speed number is attached; Longpipe already requires f16 and RVM fp16 vs fp32 has not been re-measured for this brief.

### Acceptance criteria

- Auto + override behaviour documented and unit-tested, including the RVM rule above.
- `listModels()` still returns both `rvm` and `rvm-fp32` when the source size fits (it always does).
- A session created with `precision: 'f32'` never enables an f16 body, even on a `shader-f16` adapter.
- No invented timings in logs or `getStats()`.

---

## 9. Device-loss recovery (rebuild models onto a new GPU device)

**Priority / effort (estimate):** medium-to-high for a production SDK, medium effort (a hook is small; rebuilding without dropping the output track is the real work, mostly on the SDK side once Tract can rebind).

### Current SDK workaround

A lost GPU device is **fatal**. There is no rebuild hook.

- `sdk/fx-video/worker.js` 251–253: for each of `tractDevice` and `device`, `uncapturederror` and `d.lost.then(info => post({fatal: \`WebGPU device lost: ${info.message}\`}))`.
- `sdk/fx-video/video-effects.mjs` 185–186: if the active pipeline gets `message.fatal`, it fires `onEvent({type: 'fatal', ...})` and `stop()`. A pending (loading) worker fails its switch instead. `stop()` tears down the pump, workers and the output track (363+).
- `sdk/fx-core/host.js` `createDevices` (48–77) requests one or two devices and **never** attaches a `lost` handler.
- Tests cover a `createImageBitmap` throw of `'GPU lost'` as a fatal stop (`video-effects.test.mjs` around 551–559), not a recovery path.

Tract’s `Segmenter` / `WgpuMask` are bound to the device created at init (`segmenter.device()`). There is no `rebind` / `recreate_on` in `pixel_lab_web.d.ts`.

### Proposed Tract change

A device-loss hook and a way to rebuild the runnable (and `WgpuMask`) on a new `GPUDevice` without the JS side having to know Tract’s internal allocations.

Sketch:

```rust
impl Segmenter {
    /// Fires when the underlying wgpu device is lost (reason + message).
    pub fn on_device_lost(&self, cb: js_sys::Function);
    /// Rebuild pipelines, buffers and the mask texture on `device`.
    /// Recurrent state (RVM) is cleared unless a state blob is passed (see item 2).
    pub async fn rebind(&mut self, device: JsValue) -> Result<()>;
}
```

Alternatively `Segmenter.recreate(model_bytes, new_device, opts)` if in-place rebind is too hard; the hook is still required so the SDK finds out before the next `run()` throws a generic error.

Tests: simulate device loss in the wgpu web tests (or a JS unit test with a fake `lost` promise); after `rebind`, `run()` / `run_video_frame()` succeed on the new device; a lost device without a handler still surfaces a clear error.

SDK follow-up: `video-effects.mjs` should request a new adapter/device, `rebind` or spin a replacement worker (the existing `setModel` second-worker path is a credible template), and **keep the output `MediaStreamTrack`** if at all possible. Do not call this “recovered” until a camera frame has been composited on the new device. Audio wasm (CPU) is not WebGPU-device-bound; leave it alone.

### Benefit

A tab that loses the GPU (driver reset, TDR, another tab claiming the adapter) can return to a live cutout instead of a dead output track and a “fatal” pill. Recovery latency is an **estimate** until measured. Essential for long calls.

### Acceptance criteria

- Device loss is observable without killing the wasm module.
- `rebind` or `recreate` on a fresh `requestDevice()` produces a valid mask and `mask_texture()` on the new device.
- The SDK path (once wired) does not `stop()` the output track on the first `lost` event; if recovery fails it may then fatal as today.
- RVM recurrent state is documented as cleared on rebind unless item 2’s state blob is used (and even then, only if the spatial size is unchanged).
- PixelLab worker changes listed; no vendor rewrite.

---

## Suggested order of work

Do these as local Tract patches, then SDK wiring. Later items should not block earlier ones.

1. **Item 3 — allocation-free synchronous `run`** (and, if practical in the same pass, a prepared-plan load so the worklet does not optimise on the audio thread). This is the foundation the audio thread needs, and it simplifies the bindings for 1 and 2.
2. **Item 2 — get / set / reset of streaming state.** Unlocks shadow-run switching, which is already on the SDK “not done” list.
3. **Item 1 — iSTFT + OLA + Vorbis / sqrt-Hann.** Highest-stated backlog item; can proceed in parallel with 2 because it touches `fft.rs`, not the session ABI.
4. **Item 6 — stats / timestamp queries.** Put honest GPU timers in place before taking more video-path bets.
5. **Item 7 — `VideoFrame` ingest** (ship `GPUExternalTexture` only when wgpu can).
6. **Item 9 — device-loss hook + rebind.** Uses the same device lifetime as 7.
7. **Item 8 — precision policy with per-model override.** Mostly packaging the policy the SDK already implements; do it once 6 can report the chosen precision.
8. **Item 5 — `WgpuMask` post-process.** Touches the compositor contract; land when 6 can measure it and after 7 so the guide frame can be a `VideoFrame`/texture rather than a 2D canvas.
9. **Item 4 — publish `pixel-lab-web`.** Packaging can start in parallel, but a first *stable* public version should wait until 5–8 have settled so the export surface does not churn immediately. A 0.x that at least versions today’s `Segmenter` + `BUILD` + `use_cooperative_matrices` is useful at any time.

HANDOFF §14 also mentions a **polyphase resampler op** (48↔16 and 16↔8 live in `dsp.mjs` today) and a **non-stalling load**. The latter belongs with item 3. The resampler is out of this nine-item brief; do not start it from this file unless the owner asks.

---

## How to validate against the SDK test suite

From this handoff folder:

```sh
./test.sh                # = cd sdk && node --test */*.test.mjs
./run.sh 8745            # then http://localhost:8745/prototype/ in Chrome/Edge with WebGPU
```

Last known result in this folder, after the wasm-cache delta: **296 tests, 290 pass, 6 skipped, 0 fail**, owner's Mac, Node 24.18.0, 29 Nov 2026 (Europe/London). Skips are mostly missing weights / research fixtures / vendor tree (see `finish.test.mjs`, `fx-audio.test.mjs`, `fx-video.test.mjs`, `face-track.test.mjs`, `load-wasm.test.mjs`). A change that alters the skip set should say so.

After a Tract wasm rebuild, update SHA-256 in `sdk/fx-audio/models.json` and `sdk/fx-inference/models.json` **before** running tests; `load-wasm.mjs` will refuse a mismatch.

| Area | What to run | What would fail if the item is wrong |
|---|---|---|
| Item 1 (iSTFT) | `sdk/fx-audio/fx-audio.test.mjs` (FFT invert); `finish.test.mjs` DFN3 + DPDFNet (needs weights); `tools/parity-engine.mjs`, `tools/parity-dfn3.mjs` if fixtures exist | Engine parity vs official / Python references; DFN3 silent-hop tail |
| Item 2 (state) | New unit tests on the host + `setEngine` / preroll tests in `adaptive.test.mjs` / `finish.test.mjs`; DFN3 parity after get/set | Clicks or a longer invalid stretch on switch; DFN3 stage / lsnr drift |
| Item 3 (alloc-free run) | `finish.test.mjs` “worklet execution…”; manual worklet run of FastEnhancer-T | Late-quantum fallback, audible gaps, parity drift |
| Item 4 (package) | `./test.sh` against the published tarball; `fx-video.test.mjs` adaptation check | Missing export, worker init failure |
| Item 5 (mask post) | `sdk/fx-compositor/mask-hold.test.mjs`; video-effects refine/hold tests; listed compositor diff | Refine/hold visuals, RVM defaults |
| Item 6 (stats) | Inspector / `getStats()` tests if added; do not assert invented GPU ms | Fatal on browsers without timestamp queries |
| Item 7 (VideoFrame) | `video-effects.test.mjs` frame / unusable-frame retries; a new ingest parity test | Dropped frames, colour shift, switch grab retries |
| Item 8 (precision) | `video-effects.test.mjs` `selectModel` / `resolveVariant` / `rvm-fp32` cases; `manifest.test.mjs` | Hidden `rvm-fp32`, silent f16 on an f32 session |
| Item 9 (device loss) | New tests; existing fatal path must still work if recovery is not configured | Output track ends on the first `lost`; leaked devices |

Do not treat a green `./test.sh` as a substitute for a real Chrome run on the Mac with WebGPU, or for an AudioWorklet listen-through of a model switch. Label any new timings with machine, browser, and whether they are box or Mac.

---

## What this brief could not find in the code

- **Isolated CPU ms** for the JS `FFT.irfft` / OLA path (engines time only `sess.run()`). Do not invent a “JS FFT costs X ms” figure.
- **A wgpu STFT/ISTFT kernel** in sonos/tract as of the 28 Nov 2026 survey (`tract-dsp.md`). Forward `Stft` exists on CPU (and CUDA/Metal GPU); not wgpu.
- **A public session-state blob API** — only `SimpleState: Clone` and `OpState::save_to` / `load_from`, unused by `fx_reset`.
- **`GPUExternalTexture` ingest** — explicitly unimplemented in wgpu 30 web (`ingest.rs` header). `tensor_from_video_frame` exists but is not wired to `Segmenter.run`.
- **GPU timestamp queries** — unused in Tract and in the SDK.
- **A `device.lost` handler** in `sdk/fx-core/host.js` (only `worker.js`, and it fatals).
- **Mac measurements** of the worklet load stall (the 49–60 ms / 225 ms figures are headless Chrome on the box).
- **The exact tract commit** used to build shipped `prototype/wasm/fx_tract_wasm.wasm` (HANDOFF §6: not recorded). Pulse wasm was built at `b4d723d`. Video `pkg/` is `7585828`. Rebuilds should record the commit.
- **An official ONNX `ISTFT`** (survey used onnx 1.23.2).
- **Package name / org** for a published `pixel-lab-web`. Do not invent a public name without the owner.

Background only (not in this folder): `/workspace/fx-audio-check/tract-dsp.md` is a 28 Nov 2026 read-only survey of what Tract already provides for this DSP. It suggested keeping ISTFT in JS glue for the current spec2spec models; this brief still asks for a first-class op because the owner listed it as the top Tract improvement — the op can be called from glue without re-exporting the models as wav-in/wav-out.
