// pulsefx-audio suppression engines and the Silero VAD runner, on Tract (sdk/pulsefx-video/fx_tract_wasm.wasm via tract-host.mjs).
// Spectral engines (`hopOut = true`: FastEnhancer, GTCRN, DPDFNet, UL-UNAS, DeepFilterNet3) map one time-domain frame of N samples
// to the H finished output samples it completes: analysis (window + rfft) stays in JS, the inverse STFT, synthesis window and
// overlap-add run in Tract's Istft op (sonos/tract#3576, streaming tail in OpState). DTLN and IdentityEngine still return the
// N-sample OLA contribution and ModelPath adds it up. STFT conventions follow the Python references in $PULSEFX_RESEARCH_DIR
// (gtcrn.py, fe_spec.py, dtln.py).
import {FFT, hannPeriodic, sqrtHannPeriodic, vorbisWindow} from './dsp.mjs';
import {Biquad} from './adaptive.mjs';
import {Dfn3Engine} from './dfn3.mjs';
import {loadWasm} from '../pulsefx-core/load-wasm.mjs';

const now = () => (globalThis.performance ? performance.now() : Date.now());
const size = s => s.reduce((a, b) => a * b, 1);

/** Caller-owned recurrent caches; tract's internal GRU/LSTM state is discarded every frame (fresh state, `reset()`),
 *  which REPORT.md / fastenhancer.md show is exact for these exports. */
class CarriedSession {
  /** init: optional Float32Array|number[] per state input (index 0 = first state); the default state is all zeros. */
  constructor(tract, bytes, shapes, init = null) {
    this.s = tract.load(bytes, shapes); this.shapes = shapes;
    this.states = shapes.slice(1).map(sh => new Float32Array(size(sh)));
    this.init = this.states.map((st, j) => { const v = init?.[j]; const a = new Float32Array(st.length); if (v) a.set(v); return a; });
    this.clearState();
  }
  run(input0) {
    const s = this.s; s.reset(); s.input(0).set(input0);
    this.states.forEach((st, j) => s.input(j + 1).set(st));
    s.run();
    for (let j = 0; j < this.states.length; j++) this.states[j].set(s.output(j + 1));
    return s.output(0);
  }
  clearState() { this.states.forEach((st, j) => st.set(this.init[j])); }
  /** The carried caches are model inputs/outputs, not Tract op state, so the snapshot is a JS copy. */
  saveState() { return this.states.map(st => st.slice()); }
  loadState(snap) { this.states.forEach((st, j) => st.set(snap[j])); }
  drop() { this.s.drop(); }
}

/** Spectral engine core: analysis window + rfft in JS, model on the spectrum, Istft + synthesis window + OLA in Tract.
 *  synth: {window, norm} for tract.istft. process(frame) -> H finished samples. */
class StftEngine {
  init(def, tract, win, synth, session) {
    this.def = def; this.rate = def.rate; this.N = def.nfft; this.H = def.hop; this.lag = def.lag || 0; this.hopOut = true;
    this.win = win; this.fft = new FFT(this.N); this.tmp = new Float32Array(this.N); this.spec = new Float32Array(this.N + 2);
    this.out = new Float32Array(this.H); this.sess = session; this.lastMs = 0;
    this.ola = tract.istft({nfft: this.N, hop: this.H, ...synth});
  }
  process(frame) {
    const N = this.N, w = this.win;
    for (let i = 0; i < N; i++) this.tmp[i] = frame[i] * w[i];
    this.fft.rfft(this.tmp, this.spec);          // interleaved [re,im] per bin == layout [1,F,1,2]
    const t0 = now(); const y = this.sess.run(this.spec); this.lastMs = now() - t0;
    this.out.set(this.ola.push(y));
    return this.out;
  }
  /** Drop the overlap-add tail (a hop that was not run). */
  resetOla() { this.ola.reset(); }
  clearState() { this.sess.clearState(); this.ola.reset(); }
  /** Model caches (JS) + the Istft tail (Tract export_state, sonos/tract#3584). Free with freeState. */
  saveState() { return {sess: this.sess.saveState(), ola: this.ola.saveState()}; }
  loadState(s) { this.sess.loadState(s.sess); this.ola.loadState(s.ola); }
  freeState(s) { this.ola.freeState(s.ola); }
  drop() { this.sess.drop(); this.ola.drop(); }
}

/** STFT spec2spec models (GTCRN, FastEnhancer spec2spec): rfft(frame*win) -> model -> Istft (synthesis win, OLA / sum w^2). */
class SpecEngine extends StftEngine {
  constructor(def, tract, files) {
    super(); const gt = def.kind === 'gtcrn';                    // gtcrn.py: sqrt-Hann; fe_spec.py: Hann (analysis = synthesis)
    this.init(def, tract, gt ? sqrtHannPeriodic(def.nfft) : hannPeriodic(def.nfft), {window: gt ? 'sqrt-hann' : 'hann', norm: 'window-product'}, new CarriedSession(tract, files[0], def.shapes));
  }
}

/** DPDFNet (Ceva-IP, Apache-2.0): one streaming graph, spec [1,1,F,2] + flat state -> enhanced spec + state. Vorbis window for analysis and
 *  synthesis, hop = N/2 (power-complementary, so the overlap-add needs no further normalisation: Istft norm none). The state starts from the
 *  model's own metadata (erb_norm_init / spec_norm_init, copied into models.json as `stateInit`), not zeros. The model looks `lag` samples
 *  ahead (conv_lookahead 2 + df_lookahead 2 = 4 hops), see models.json. */
class DpdfnetEngine extends StftEngine {
  constructor(def, tract, files) {
    super(); this.init(def, tract, vorbisWindow(def.nfft), {window: 'vorbis', norm: 'none'}, new CarriedSession(tract, files[0], def.shapes, def.stateInit));
  }
}

/** UL-UNAS streaming ONNX (16 kHz, FFT 512 / hop 256, periodic Hann for analysis and synthesis; three flat caches). */
class UlunasEngine extends StftEngine {
  constructor(def, tract, files) {
    super(); this.init(def, tract, hannPeriodic(def.nfft), {window: 'hann', norm: 'window-product'}, new CarriedSession(tract, files[0], def.shapes));
  }
}

/** DTLN: |rfft| -> model 1 mask -> irfft(mag*mask*e^{i phase}) -> model 2 -> 512 samples, plain overlap-add in ModelPath (dtln.py).
 *  The irfft is Tract's Istft with a rectangular window and hop = N (no overlap, so no state): numpy irfft, scaled 1/N. */
class DtlnEngine {
  constructor(def, tract, files) {
    this.def = def; this.rate = def.rate; this.N = def.nfft; this.H = def.hop;
    this.fft = new FFT(this.N); this.spec = new Float32Array(this.N + 2); this.mag = new Float32Array(this.N / 2 + 1);
    this.irfft = tract.istft({nfft: this.N, hop: this.N, window: 'rect', norm: 'none'}); this.out = new Float32Array(this.N);
    this.m1 = new CarriedSession(tract, files[0], def.shapes[0]); this.m2 = new CarriedSession(tract, files[1], def.shapes[1]);
    this.lastMs = 0;
  }
  process(frame) {
    const F = this.N / 2 + 1, sp = this.spec;
    this.fft.rfft(frame, sp);
    for (let k = 0; k < F; k++) this.mag[k] = Math.hypot(sp[2 * k], sp[2 * k + 1]);
    const t0 = now(); const m = this.m1.run(this.mag); let t = now() - t0;
    for (let k = 0; k < F; k++) { sp[2 * k] *= m[k]; sp[2 * k + 1] *= m[k]; }   // mag*mask*e^{i phase} == spec*mask
    const est = this.irfft.push(sp);
    const t1 = now(); const y = this.m2.run(est); t += now() - t1; this.lastMs = t;
    this.out.set(y.subarray(0, this.N));
    return this.out;
  }
  clearState() { this.m1.clearState(); this.m2.clearState(); }
  saveState() { return {m1: this.m1.saveState(), m2: this.m2.saveState()}; }
  loadState(s) { this.m1.loadState(s.m1); this.m2.loadState(s.m2); }
  freeState() {}
  drop() { this.m1.drop(); this.m2.drop(); this.irfft.drop(); }
}

/** Identity engine, for tests and alignment checks (no tract). */
export class IdentityEngine {
  constructor({rate = 48000, N = 1024, H = 512} = {}) { this.def = {id: 'identity', rate}; this.rate = rate; this.N = N; this.H = H; this.win = hannPeriodic(N); this.out = new Float32Array(N); this.lastMs = 0; }
  process(frame) { for (let i = 0; i < this.N; i++) this.out[i] = frame[i] * this.win[i] * this.win[i]; return this.out; }
  clearState() {} drop() {}
}

/** rt: other runtimes some kinds need: {pulse} = loadTractPulse() result (DeepFilterNet3, `runtime: 'tract-pulse'` in models.json). */
export function createEngine(def, tract, files, rt = {}) {
  if (def.kind === 'dfn3') { if (!rt.pulse) throw new Error(`${def.id}: needs the Tract pulse wasm (${def.wasm || 'pulsefx_audio.wasm'})`); return new Dfn3Engine(def, rt.pulse, files); }
  if (def.kind === 'dtln') return new DtlnEngine(def, tract, files);
  if (def.kind === 'dpdfnet') return new DpdfnetEngine(def, tract, files);
  if (def.kind === 'ulunas') return new UlunasEngine(def, tract, files);
  if (def.kind === 'gtcrn' || def.kind === 'spec2spec') return new SpecEngine(def, tract, files);
  throw new Error(`unknown model kind ${def.kind}`);
}

/** Overlap-add normalisation for the engines ModelPath still adds up (`hopOut` false: DTLN, IdentityEngine, test engines):
 *  1 / sum_k w[p+kH]^2 for the H samples that complete each hop when the engine windows (analysis = synthesis = `win`), else 1. */
export function olaNorm(engine) {
  const {N, H} = engine, n = new Float32Array(H), w = engine.win;
  for (let p = 0; p < H; p++) { let sum = 0; for (let k = p; k < N; k += H) sum += w ? w[k] * w[k] : 1; n[p] = w ? 1 / Math.max(sum, 1e-8) : 1; }
  return n;
}

/** Silero VAD v6.3 16 kHz with `sr` folded: input [context 64 | chunk 512], state [2,1,128] carried. */
export class SileroVad {
  constructor(tract, bytes, def) {
    this.def = def; this.chunk = 512; this.chunkMs = 32;                       // 512 samples at 16 kHz
    this.s = tract.load(bytes, def.shapes); this.ctx = new Float32Array(64); this.state = new Float32Array(256); this.lastMs = 0;
  }
  /** chunk: 512 samples at 16 kHz -> speech probability */
  run(chunk) {
    const inp = this.s.input(0); inp.set(this.ctx, 0); inp.set(chunk, 64); this.s.input(1).set(this.state);
    const t0 = now(); this.s.run(); this.lastMs = now() - t0;
    const p = this.s.output(0)[0]; this.state.set(this.s.output(1)); this.ctx.set(chunk.subarray(448, 512));
    return p;
  }
  reset() { this.state.fill(0); this.ctx.fill(0); }
  drop() { this.s.drop(); }
}

/** Earshot v2 (pykeio/earshot 2.0.0, MIT OR Apache-2.0): a ~19 KB fixed-point net + its own mel front-end, compiled to a 112 KB wasm module
 *  (sdk/pulsefx-audio/earshot-wasm, built with simd128). Owner-approved exception to the Tract-only rule, used only as the optional VAD.
 *  16 kHz, 256-sample (16 ms) frames, same `run(chunk) -> probability` contract as SileroVad. */
export class EarshotVad {
  static async load(source, def, opts = {}) {     // URL: pulsefx-core/load-wasm.mjs (cache + MIME-resilient), sha256 from def.sha256[0]
    const {instance} = typeof source === 'string' || source instanceof URL ? {instance: await WebAssembly.instantiate(await loadWasm(source, {sha256: def?.sha256?.[0], ...opts}), {})} : await WebAssembly.instantiate(source, {});
    return new EarshotVad(instance, def);
  }
  constructor(instance, def) {
    this.def = def; this.x = instance.exports; this.chunk = 256; this.chunkMs = 16; this.lastMs = 0;
    this.h = this.x.earshot_new(); this.buf = this.x.fx_alloc(256 * 4);
  }
  run(chunk) {
    const x = this.x; new Float32Array(x.memory.buffer, this.buf, 256).set(chunk.length === 256 ? chunk : chunk.subarray(0, 256));
    const t0 = now(); const p = x.earshot_predict(this.h, this.buf); this.lastMs = now() - t0; return p;
  }
  /** offline helper for the parity check: n frames at once */
  runFrames(frames) {
    const x = this.x, n = frames.length / 256, pi = x.fx_alloc(frames.length * 4), po = x.fx_alloc(n * 4);
    new Float32Array(x.memory.buffer, pi, frames.length).set(frames); x.earshot_run(this.h, pi, n, po);
    const out = new Float32Array(x.memory.buffer, po, n).slice(); x.fx_free(pi, frames.length * 4); x.fx_free(po, n * 4); return out;
  }
  reset() { this.x.earshot_reset(this.h); }
  drop() { this.x.earshot_drop(this.h); this.x.fx_free(this.buf, 256 * 4); }
}

/** Energy VAD: pure DSP, no model. Design after the Energy detector in go-mediatoolkit's vad README (MIT, Copyright (c) 2026 Daniel Sullivan; see
 *  NOTICE-THIRD-PARTY.md). JavaScript written from that description, no Go code copied. Band-limited (200 Hz to 4 kHz, 4th-order Butterworth high-pass + low-pass)
 *  mono 16 kHz in non-overlapping 10 ms frames, E = 10 log10(mean x^2 + 1e-12) dBFS; an adaptive floor F clamped to [-90, 0] dBFS, initialised from the first
 *  frame, falling with a 200 ms and rising with a 4 s time constant, FROZEN while raw-voiced; raw-voiced when E > F + 6 dB and E > -55 dBFS, and it stays raw-voiced until
 *  E < F + 3 dB; a 30 ms onset debounce. The hangover (200 ms) is the gate's. Output is binary (0 or 1), like the upstream detector's Probability().
 *  Not a speech model: sustained in-band tones or music fire it (as upstream says). Defaults below are upstream's documented ones. */
export const ENERGY_DEFAULTS = Object.freeze({hpHz: 200, lpHz: 4000, frameMs: 10, onDb: 6, offDb: 3, absFloorDb: -55, onsetMs: 30, fallMs: 200, riseMs: 4000, floorMinDb: -90, floorMaxDb: 0});
export class EnergyVad {
  constructor(def = {}) {
    this.def = def; this.p = {...ENERGY_DEFAULTS, ...(def.params || {})}; const p = this.p;
    this.chunk = Math.round(p.frameMs * 16); this.chunkMs = this.chunk / 16; this.lastMs = 0;
    this.aFall = 1 - Math.exp(-this.chunkMs / p.fallMs); this.aRise = 1 - Math.exp(-this.chunkMs / p.riseMs); this.onsetFrames = Math.max(1, Math.round(p.onsetMs / this.chunkMs));
    // 4th-order Butterworth high-pass and low-pass (two sections each, Q 0.5412 and 1.3066): the upstream README gives the band (200 Hz to 4 kHz, Butterworth) but not the order; the order is our choice
    this.sec = [new Biquad('hp', p.hpHz, 16000, 0.5412), new Biquad('hp', p.hpHz, 16000, 1.3066), new Biquad('lp', p.lpHz, 16000, 0.5412), new Biquad('lp', p.lpHz, 16000, 1.3066)]; this.reset();
  }
  /** Live-settable (thresholds, floor times, onset); the band edges are fixed at construction. */
  set(o = {}) {
    const live = ['onDb', 'offDb', 'absFloorDb', 'onsetMs', 'fallMs', 'riseMs', 'floorMinDb', 'floorMaxDb'];
    for (const k of live) if (o[k] != null && Number.isFinite(+o[k])) this.p[k] = +o[k];
    const p = this.p; p.fallMs = Math.max(1, p.fallMs); p.riseMs = Math.max(1, p.riseMs); this.aFall = 1 - Math.exp(-this.chunkMs / p.fallMs); this.aRise = 1 - Math.exp(-this.chunkMs / p.riseMs); this.onsetFrames = Math.max(1, Math.round(p.onsetMs / this.chunkMs)); }
  reset() { for (const b of this.sec) b.x1 = b.x2 = b.y1 = b.y2 = 0; this.floorDb = null; this.frameDb = null; this.raw = false; this.run_ = 0; this.active = false; this.frames = 0; }
  /** chunk: 160 samples at 16 kHz -> 1 (voiced) or 0 */
  run(chunk) {
    const t0 = now(), p = this.p; let acc = 0;
    for (let i = 0; i < chunk.length; i++) { const s = this.sec; const y = s[3].run(s[2].run(s[1].run(s[0].run(chunk[i])))); acc += y * y; }
    const E = 10 * Math.log10(acc / chunk.length + 1e-12); this.frameDb = E; this.frames++;
    const clampF = v => Math.max(p.floorMinDb, Math.min(p.floorMaxDb, v));
    if (this.floorDb === null) this.floorDb = clampF(E);
    this.raw = this.raw ? !(E < this.floorDb + p.offDb) : (E > this.floorDb + p.onDb && E > p.absFloorDb);
    if (!this.raw) this.floorDb = clampF(this.floorDb + (E < this.floorDb ? this.aFall : this.aRise) * (E - this.floorDb));    // frozen while raw-voiced
    this.run_ = this.raw ? this.run_ + 1 : 0; this.active = this.raw && this.run_ >= this.onsetFrames;
    this.lastMs = now() - t0; return this.active ? 1 : 0;
  }
  report() { const p = this.p; return {kind: 'energy', floorDb: this.floorDb, frameDb: this.frameDb, voiced: this.raw, onDb: p.onDb, offDb: p.offDb, absFloorDb: p.absFloorDb, onsetMs: p.onsetMs, fallMs: p.fallMs, riseMs: p.riseMs}; }
  drop() {}
}

/** Another manifest entry on the same detector instance (e.g. 'Silero v6.3 (adaptive)' shares Silero v6.3's model and state with the fixed entry):
 *  its own `def` (id, gate defaults), the base's chunking and state. Only one of the aliases of a base should be running at a time. */
export class VadAlias {
  constructor(base, def) { this.base = base; this.def = def; }
  get chunk() { return this.base.chunk; } get chunkMs() { return this.base.chunkMs; } get lastMs() { return this.base.lastMs; }
  run(c) { return this.base.run(c); }
  reset() { this.base.reset(); }
  set(p) { return this.base.set?.(p); }
  report() { return this.base.report?.() ?? null; }
  drop() {}
}
