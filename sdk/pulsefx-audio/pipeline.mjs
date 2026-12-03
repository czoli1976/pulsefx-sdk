// pulsefx-audio pipeline (runs in the audio worker, never on the audio thread). 48 kHz mono in, 48 kHz mono out, one output
// sample per input sample at a FIXED latency `latencySamples` (A). Output sample k is the processed input sample k - A.
//
//   x48 ─┬─ dry ring ───────────────────────────────────────────────┐
//        ├─ Decimator3 ─ d16 ─┬─ Silero VAD (32 ms chunks) ─ VadGate ┤ want
//        │                    └─ [16 kHz model path] ─ Interp3 ─ wet ┤
//        └─ [48 kHz model path] ─────────────────────────────── wet ─┤
//                                                    crossfade mixer ┴─ out
//
// When an NS model is active it runs on every hop (the VAD never skips it). The gate only mixes the model's output:
// hangover / pre-roll / crossfade / attenuation are applied to the denoised signal, never by passing the raw input
// through. Pre-roll replay still re-warms a model that was frozen in standby (worklet fallback) or while NS was off.
// With no NS model (VAD only) the mixer is unchanged: passthrough is dry, attenuate lowers dry.
//
// The shared Decimator3 runs only while something consumes 16 kHz samples: a current or fading 16k/8k lane, the
// voice gate (VAD on), or the compare/shadow VAD. Otherwise it is skipped (the 48 kHz path and the dry ring do not
// need it). n16 still advances in 3:1 lockstep so a later 16 kHz lane lines up. When the tap starts again the filter
// is reset (zero delay line, phase = n % 3): the first ~4 ms are settle. VAD history simply resumes with the next
// full chunk (same as enabling the gate). 16 kHz dry already waits 65 samples for its own kernel.
//
// Dropping the NS model (setEngine(null), the panel's "None") tears the leftover lane down so 16k/8k interpolators
// stop. The new passthrough lane keeps the previous model's algorithmic delay A, so the audible delay and the A/V
// offset do not jump; picking a model later uses that model's own A and the existing switchFadeMs splice.
//
// Worklet standby: the worker must keep VAD + model-rate preroll history warm, but it must not run the wet/dry
// interpolators (those are rebuilt on fallback; ~4 ms settle is inside the worklet's workerWarmMs).
import {Decimator3, Interpolator3, Decimator2, Interpolator2, IndexedRing, levelDb, dbToGain, RS_DELAY, RS2_DELAY} from './dsp.mjs';
import {olaNorm} from './engines.mjs';
import {VadGate} from './gate.mjs';
import {AdaptiveThreshold} from './adaptive.mjs';

const now = () => (globalThis.performance ? performance.now() : Date.now());
export const SR = 48000;
const RING = 1 << 14;
const EIGHT_K_EXTRA = 102;

/** Minimal fixed latency (48 kHz samples) for a model with frame N, hop H at rate `rate`. The unit tests check it
 *  never under-runs and that dry and wet stay sample-aligned. */
export function minLatencySamples({rate, N, H, lag = 0}) {
  // A hop completes every H samples and releases H output samples; the oldest still-missing sample is N - 1 behind.
  // `lag` (model-rate samples) is the model's own content delay: some models (DPDFNet, DeepFilterNet) look ahead, so the
  // samples a frame emits belong to the input `lag` samples earlier, and the lane must wait that much longer to stay aligned.
  if (rate === SR) return N - 1 + lag;
  // the resampler pair (2 x RS_DELAY at 48 kHz) + (N - 1) samples at 16 kHz = 3 x (N - 1) at 48 kHz, + 3 (one 16 kHz sample)
  // because the validity flag of a 48 kHz sample looks one 16 kHz sample past the interpolation kernel (e + 33). Measured as the
  // exact minimum with an identity model at block sizes 1, 77 and 128 (tools/min-latency.mjs): one less and wet audio is
  // missing or the gate flickers.
  if (rate === 16000) return 2 * RS_DELAY + 3 * (N - 1) + 3 + 3 * lag;
  // 8 kHz: the 16 <-> 8 kHz pair on top (2 x RS2_DELAY at 16 kHz = 6 x RS2_DELAY at 48 kHz) and (N - 1) samples at 8 kHz = 6 x (N - 1) at 48 kHz;
  // + 102 for the validity margins of the two interpolation kernels (flag check +-66 samples at 16 kHz). Measured as the exact minimum like the 16 kHz formula (tools/min-latency.mjs).
  if (rate === 8000) return 2 * RS_DELAY + 6 * RS2_DELAY + 6 * (N - 1) + EIGHT_K_EXTRA + 6 * lag;
  throw new Error(`unsupported model rate ${rate}`);
}

class RollingStat {
  constructor(n = 200) { this.a = new Float64Array(n); this.n = 0; this.i = 0; this.max = 0; this.last = 0; }
  push(v) { this.a[this.i] = v; this.i = (this.i + 1) % this.a.length; this.n = Math.min(this.n + 1, this.a.length); this.last = v; if (v > this.max) this.max = v; }
  summary() {
    if (!this.n) return null;
    const s = Array.from(this.a.subarray(0, this.n)).sort((x, y) => x - y);
    return {last: this.last, median: s[s.length >> 1], p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: this.max, n: this.n};
  }
}

const MAX_PREROLL_MS = 1000;
/** One suppression model at its own rate: framing, preroll replay (standby / NS-off resume), run/skip, overlap-add.
 *  Spectral engines (`engine.hopOut`) return the H finished samples of each hop: their overlap-add is Tract's Istft (sonos/tract#3576),
 *  so here a hop that is not run only drops that tail (`engine.resetOla()`). DTLN / identity / test engines return the N-sample
 *  contribution and are added up here (`acc`, `olaNorm`). */
class ModelPath {
  constructor(engine, {preRollMs, crossfadeMs}) {
    this.engine = engine; this.rate = engine.rate; this.N = engine.N; this.H = engine.H;
    const {N, H} = this; this.overlap = N / H; this.hopOut = !!engine.hopOut; this.olaLive = false;
    this.ring = new Float32Array(N); this.wpos = 0; this.count = 0; this.hops = 0;
    this.norm = this.hopOut ? null : olaNorm(engine); this.acc = this.hopOut ? null : new Float32Array(N); this.emit = new Float32Array(H);
    this.maxPre = Math.max(this.overlap - 1, Math.ceil(MAX_PREROLL_MS * this.rate / 1000 / H));
    this.setPreRoll(preRollMs);
    this.tailFrames = Math.ceil(crossfadeMs * this.rate / 1000 / H) + this.overlap;
    this.hist = Array.from({length: this.maxPre + 1}, () => new Float32Array(N)); this.histN = 0; this.histPos = 0;
    this.running = false; this.tail = 0; this.streak = 0; this.replayedAt = -1;
    this.framesRun = 0; this.framesSkipped = 0; this.replays = 0; this.replayFrames = 0;
    this.frameMs = new RollingStat(); this.modelMs = new RollingStat(); this.replayMs = new RollingStat(50);
    this.errors = 0; this.lastError = null;
  }
  /** Frames replayed (outputs discarded) at an onset to re-warm the model's kept state; live-settable up to MAX_PREROLL_MS. */
  setPreRoll(ms) { this.preFrames = Math.min(this.maxPre, Math.max(this.overlap - 1, Math.ceil(ms * this.rate / 1000 / this.H))); }
  _accumulate(out) { const a = this.acc; for (let i = 0; i < this.N; i++) a[i] += out[i]; }
  _shift() { const a = this.acc, N = this.N, H = this.H; a.copyWithin(0, H); a.fill(0, N - H); }
  /** Forget the pending overlap (the hop before was not run, or a replay starts). */
  _clearOla() { if (!this.hopOut) this.acc.fill(0); else if (this.olaLive) { this.engine.resetOla(); this.olaLive = false; } }
  _run(frame) {
    try { return this.engine.process(frame); }
    catch (e) { this.errors++; this.lastError = String(e && e.message || e); return null; }
  }
  /** Push one sample at the model rate. `run` = infer this hop (the NS model always runs when it is enabled and not in
   *  standby; the VAD must not clear this). `want` = the gate is open, stored in flag bit 2 for the mixer. Returns
   *  emitted hop or null: {start (index in this rate's stream), data (H samples), flags (1 valid | 2 want)}. */
  push(v, want, run = want) {
    const N = this.N, H = this.H;
    this.ring[this.wpos] = v; this.wpos = (this.wpos + 1) % N; this.count++;
    if (this.count % H) return null;
    this.hops++;
    // frame = last N samples, oldest first
    const f = this.hist[this.histPos]; this.histPos = (this.histPos + 1) % this.hist.length; this.histN = Math.min(this.histN + 1, this.hist.length);
    for (let i = 0; i < N; i++) f[i] = this.ring[(this.wpos + i) % N];
    let infer = false;
    if (run) {
      if (!this.running) {                       // resume after standby / NS-off: replay preroll frames (outputs discarded) to re-warm kept state
        const t0 = now(); this._clearOla(); let r = 0;
        const avail = this.histN - 1, R = Math.min(this.preFrames, avail);
        for (let j = R; j >= 1; j--) {
          const fr = this.hist[(this.histPos - 1 - j + 2 * this.hist.length) % this.hist.length];
          const out = this._run(fr);
          if (this.hopOut) { if (out) this.olaLive = true; else this._clearOla(); } else { if (out) this._accumulate(out); this._shift(); }
          r++;
        }
        this.replays++; this.replayFrames += r; this.streak = r; this.replayedAt = this.hops; this.running = true;
        this.framesSkipped = 0;   // cumulative skips were from the standby / NS-off stretch that just ended
        this.replayMs.push(now() - t0);
      }
      this.tail = this.tailFrames; infer = true;
    } else if (this.running) {
      if (this.tail-- > 0) infer = true; else { this.running = false; this.streak = 0; }
    }
    let out = null;
    if (infer) {
      const t0 = now(); out = this._run(f);
      if (out) { if (this.hopOut) this.olaLive = true; else this._accumulate(out); this.streak++; } else { this.streak = 0; if (this.hopOut) this._clearOla(); }
      this.frameMs.push(now() - t0); this.modelMs.push(this.engine.lastMs || 0); this.framesRun++;
    } else { this.framesSkipped++; this._clearOla(); }
    const valid = infer && this.streak >= this.overlap;
    if (this.hopOut) { if (out) this.emit.set(out); else this.emit.fill(0); }
    else { for (let i = 0; i < H; i++) this.emit[i] = this.acc[i] * this.norm[i]; this._shift(); }
    return {start: this.count - N, data: this.emit, flags: (valid ? 1 : 0) | (want && valid ? 2 : 0)};
  }
}

export const PIPELINE_DEFAULTS = Object.freeze({enabled: true, bypass: false, attenLimDb: 100, crossfadeMs: 16, switchFadeMs: 50});

/** One model at its own latency. Indices on the rings are GLOBAL stream indices (48 kHz input index); the model path
 *  itself counts from 0 when the lane is created, so `b48` / `b16` translate (the lane starts mid-stream on a switch). */
class Lane {
  constructor(engine, n, n16, {preRollMs, crossfadeMs, latencySamples}) {
    this.engine = engine; this.b48 = n; this.b16 = n16;
    this.path = engine ? new ModelPath(engine, {preRollMs, crossfadeMs}) : null;
    this.is8 = !!engine && engine.rate === 8000; this.is16 = !!engine && (engine.rate === 16000 || this.is8); this.lag = engine?.lag || 0;
    if (this.is8) { this.dec2 = new Decimator2(); this.up2 = new Interpolator2(); this.dec2Dry = new Decimator2(); this.up2Dry = new Interpolator2(); this.u16 = new Float32Array(2); this.v16 = new Float32Array(2); this.n8in = 0; this.n8dry = 0; }
    const need = engine ? minLatencySamples(engine) : 0;
    if (latencySamples != null && latencySamples < need) throw new RangeError(`latencySamples ${latencySamples} < ${need} needed by ${engine.def?.id}`);
    this.A = latencySamples ?? need;
    this.up = new Interpolator3(); this.upDry = new Interpolator3(); this.u48 = new Float32Array(3); this.v48 = new Float32Array(3);
    this.wet = new IndexedRing(RING); this.dm = new IndexedRing(RING); this.flags16 = new IndexedRing(RING);
    this.dry16Count = 0; this.dmFrom = -1; this.g = 0; this.missingWet = 0;
    this.interpPushes = 0; this.historyOnly = false;   // historyOnly: standby — model-rate preroll only, no interpolators
  }
  /** Rebuild the wet/dry interpolators (and the 8 kHz dry 2:1 pair) after standby. Keeps dec2, which fed preroll at 8 kHz. */
  resetResamplers() {
    this.up = new Interpolator3(); this.upDry = new Interpolator3(); this.u48 = new Float32Array(3); this.v48 = new Float32Array(3);
    this.dry16Count = 0; this.dmFrom = -1;
    if (this.is8) {
      this.dec2Dry = new Decimator2(); this.up2 = new Interpolator2(); this.up2Dry = new Interpolator2();
      this.u16 = new Float32Array(2); this.v16 = new Float32Array(2); this.n8dry = 0;
    }
  }
  feed16(d, want, run = want) {                  // one 16 kHz sample from the shared decimator
    if (!this.is16 || !this.path) return;
    if (this.is8) return this.feed8(d, want, run);
    // Standby: keep interpolators running through the model's tail so the audible path (or a just-paused one) does not snap from wet to dry.
    // Once the tail has ended, skip them; preroll history still accumulates via path.push.
    const render = !this.historyOnly || this.path.running;
    if (render) {
      this.upDry.push(d, this.v48, 0); this.interpPushes++;
      // the band-matched dry copy is valid only once its interpolator has seen a full kernel (65 samples at 16 kHz); a lane that starts
      // mid-stream (model switch) falls back to the exact dry input until then instead of playing the filter's cold start
      if (this.dry16Count >= 65) for (let p = 0; p < 3; p++) { const i = 3 * (this.dry16Count + this.b16) + p - 2 * RS_DELAY; if (i >= 0) { if (this.dmFrom < 0) this.dmFrom = i; this.dm.write(i, this.v48[p]); } }
      this.dry16Count++;
    }
    const em = this.path.push(d, want, run);
    if (!em || (this.historyOnly && !this.path.running && !(em.flags & 1))) return;
    for (let h = 0; h < em.data.length; h++) {
      const e = em.start + h - this.lag; if (e < 0) continue;       // content lag: this output belongs to input sample e
      this.flags16.write(e, 0, em.flags);
      this.up.push(em.data[h], this.u48, 0); this.interpPushes++;
      for (let p = 0; p < 3; p++) { const i = 3 * (e + this.b16) + p - 2 * RS_DELAY; if (i >= 0) this.wet.write(i, this.u48[p], 0); }
    }
  }
  /** 8 kHz lane: 16 kHz -> Decimator2 -> model at 8 kHz -> Interpolator2 -> the same 16 -> 48 kHz path as the 16 kHz lanes. Indices: lane-relative 8 kHz
   *  sample m is 16 kHz sample 2m; each 2:1 stage delays by RS2_DELAY 16 kHz samples. */
  feed8(d, want, run = want) {
    const render = !this.historyOnly || this.path.running;
    if (render) {
      const y8d = this.dec2Dry.push(d);                                // band-matched dry copy (same two 2:1 stages and the same 16 -> 48 kHz interpolator)
      if (!Number.isNaN(y8d)) {
        this.up2Dry.push(y8d, this.v16, 0); this.interpPushes++;
        for (let q = 0; q < 2; q++) {
          const i16 = 2 * this.n8dry + q - 2 * RS2_DELAY; if (i16 < 0) continue;
          this.upDry.push(this.v16[q], this.v48, 0); this.interpPushes++;
          if (i16 >= 65) for (let p = 0; p < 3; p++) { const i = 3 * (i16 + this.b16) + p - 2 * RS_DELAY; if (i >= 0) { if (this.dmFrom < 0) this.dmFrom = i; this.dm.write(i, this.v48[p]); } }
        }
        this.n8dry++;
      }
    }
    const y8 = this.dec2.push(d); if (Number.isNaN(y8)) return;
    this.n8in++;
    const em = this.path.push(y8, want, run);
    if (!em || (this.historyOnly && !this.path.running && !(em.flags & 1))) return;
    for (let h = 0; h < em.data.length; h++) {
      const e = em.start + h - this.lag; if (e < 0) continue;
      this.up2.push(em.data[h], this.u16, 0); this.interpPushes++;
      for (let q = 0; q < 2; q++) {
        const i16 = 2 * e + q - 2 * RS2_DELAY; if (i16 < 0) continue;
        this.flags16.write(i16, 0, em.flags);
        this.up.push(this.u16[q], this.u48, 0); this.interpPushes++;
        for (let p = 0; p < 3; p++) { const i = 3 * (i16 + this.b16) + p - 2 * RS_DELAY; if (i >= 0) this.wet.write(i, this.u48[p], 0); }
      }
    }
  }
  feed48(x, want, run = want) {
    if (this.is16 || !this.path) return;
    const em = this.path.push(x, want, run);
    if (!em) return;
    for (let h = 0; h < em.data.length; h++) { const e = em.start + h - this.lag; if (e >= 0) this.wet.write(this.b48 + e, em.data[h], em.flags); }
  }
  flagAt(i) {
    if (!this.is16) return this.wet.flag(i);
    const e = Math.floor((i + RS_DELAY) / 3) - this.b16, m = this.is8 ? 66 : 33;    // 8 kHz: the 2:1 interpolator's kernel (33 taps at 8 kHz) on top
    return this.flags16.flag(e - m) & this.flags16.flag(e + m);
  }
  /** Output sample k of this lane = f(input k - A). c: {dry, enabled, lam, att, applyAtt, xfStep, b} */
  mix(k, c) {
    const i = k - this.A; if (i < 0) return 0;
    const xi = c.dry.get(i), path = this.path;
    const dmi = this.is16 && this.dmFrom >= 0 && i >= this.dmFrom && this.dm.has(i) ? this.dm.get(i) : xi;
    const fl = path ? this.flagAt(i) : 0;
    if (path && path.running && !this.wet.has(i) && i >= this.b48 + this.A) this.missingWet++;
    const target = c.enabled && (fl & 3) === 3 ? 1 : 0;
    if (!(fl & 1)) this.g = 0; else this.g += target > this.g ? Math.min(c.xfStep, target - this.g) : -Math.min(c.xfStep, this.g - target);
    const wet = (fl & 1) ? this.wet.get(i) : dmi;
    const lam = this.engine?.nativeAttenLim ? 0 : c.lam;           // engines with their own (mask-domain) limit get attenLimDb routed to them instead
    const wetMix = wet * (1 - lam) + dmi * lam;
    // With an NS model the closed-gate path is the denoised signal (optionally attenuated), never the raw input.
    // Without a model (VAD only) or before the first valid wet hop, it stays the (band-matched) dry input.
    const closed = (path && (fl & 1)) ? wetMix : dmi;
    const out = this.g * wetMix + (1 - this.g) * closed * (c.applyAtt ? c.att : 1);
    return c.b * xi + (1 - c.b) * out;
  }
}

export class AudioPipeline {
  /** opts: {engine, vad (SileroVad | null), latencySamples (null = each model uses its own minimum), vadOptions, enabled, bypass, attenLimDb, switchFadeMs} */
  constructor({engine = null, vad = null, latencySamples = null, vadOptions = {}, ...rest} = {}) {
    this.settings = {...PIPELINE_DEFAULTS, ...rest};
    this.gate = new VadGate(vadOptions); this.adapt = new AdaptiveThreshold(this.gate.opts.adaptive); this.shadow = null; this.vadCounters(); this.setVad(vad, false);
    this.fixedLatency = latencySamples;
    this.dry = new IndexedRing(RING);
    this.dec = new Decimator3(); this.decOn = false; this.decimatorPushes = 0; this.n = 0; this.n16 = 0;
    this.b = this.settings.bypass || !this.settings.enabled ? 1 : 0;
    this.blockMs = new RollingStat();
    this.lvIn = {rmsDb: -120, peakDb: -120}; this.lvOut = {rmsDb: -120, peakDb: -120};
    this.events = [];
    this.lane = null; this.fading = []; this.fadeStep = 0; this.switches = 0; this.lastSwitch = null;   // fading: [{lane, w}] lanes still being faded out
    this.c = {dry: this.dry, enabled: true, lam: 0, att: 1, applyAtt: false, xfStep: 0, b: 0};
    this.setEngine(engine);
  }
  get latencySamples() { return this.lane.A; }
  get path() { return this.lane.path; }
  get engine() { return this.lane.engine; }
  get missingWet() { return this.lane.missingWet + this.fading.reduce((a, f) => a + f.lane.missingWet, 0); }
  get g() { return this.lane.g; }
  get interpPushes() { return (this.lane?.interpPushes || 0) + this.fading.reduce((a, f) => a + (f.lane.interpPushes || 0), 0); }
  /** Switch model. Each model keeps its own latency; when it differs from the old one, the output crossfades from the old
   *  lane (still running on the live input, at its own latency) to the new lane over `switchFadeMs`, so the delay change
   *  is a short splice (a skip forward or a repeat of up to the latency difference), never a hard jump. A cold model
   *  fades in through its own gate ramp (dry until its first frames are valid). Switching again inside a fade keeps every
   *  lane that is still audible and fades it out from its current weight; switching back to an engine that is still
   *  fading out revives that same lane (its state never stopped), so there is never a step. */
  setEngine(engine) {
    const prev = this.lane;
    if (prev && engine === prev.engine) return;
    const revive = engine == null ? -1 : this.fading.findIndex(f => f.lane.engine === engine);
    const w = revive >= 0 ? this.fading[revive].w : 0;
    if (revive >= 0) { this.lane = this.fading[revive].lane; this.fading.splice(revive, 1); }
    else {
      engine?.clearState?.();      // a model swap is a real discontinuity: start that model from zero state
      // No model: keep the previous lane's A so passthrough does not jump or change the A/V offset. A later
      // setEngine(model) uses that model's own A and the existing switchFadeMs splice. Constant-latency mode still wins.
      const latencySamples = this.fixedLatency != null ? this.fixedLatency : (engine ? null : (prev?.A ?? 0));
      this.lane = new Lane(engine, this.n, this.n16, {preRollMs: this.gate.preRollMs(), crossfadeMs: this.settings.crossfadeMs, latencySamples});
    }
    this.lane.w = w;
    if (prev) {
      this.fading.push({lane: prev, w: prev.w ?? 1});
      this.fadeStep = 1 / Math.max(1, Math.round(this.settings.switchFadeMs * SR / 1000)); this.switches++;
      this.lastSwitch = {fromSamples: prev.A, toSamples: this.lane.A, deltaMs: (this.lane.A - prev.A) / SR * 1000, fadeMs: this.settings.switchFadeMs};
    } else this.lane.w = 1;
  }
  /** A second VAD that only reports its probability (for the side-by-side strip); it never gates. null removes it. */
  setShadowVad(vad) {
    this.shadow = vad ? {vad, buf: new Float32Array(vad.chunk ?? 512), fill: 0, ms: new RollingStat(), hist: [], p: null} : null;
  }
  _shadowChunk() {
    const sh = this.shadow, t0 = now(); let p = null; try { p = sh.vad.run(sh.buf); } catch { p = null; }
    sh.ms.push(now() - t0); sh.p = p; sh.hist.push({i: this.n, p: p == null ? null : +p.toFixed(3)}); if (sh.hist.length > 64) sh.hist.shift();
  }
  /** (Re)initialise everything that depends on the VAD engine's frame size: 32 ms chunks of 512 (Silero) or 16 ms chunks of 256 (Earshot). */
  vadCounters() { this.vadMs = new RollingStat(); this.vadHistory = []; this.vadErrors = 0; this.vadFill = 0; }
  /** Swap the VAD engine (or remove it with null). The gate restarts open (fail open until the first decision); statistics restart. */
  setVad(vad, reset = true) {
    this.vad = vad; this.vadChunk = vad?.chunk ?? 512; this.vadChunkMs = this.vadChunk / 16;
    this.vadBuf = new Float32Array(this.vadChunk); this.vadCounters();
    const n = Math.round(10000 / this.vadChunkMs);                    // ~10 s of decisions for the speech ratio / model duty
    this.speechWin = new Uint8Array(n); this.speechWinPos = 0; this.speechWinN = 0; this.dutyWin = new Uint8Array(n);
    this.gate.chunkMs = this.vadChunkMs; if (reset) { this.gate.reset(); this.gate.lastP = null; }
  }
  set(opts = {}) {
    const {vad, detector, model, ...rest} = opts;
    const wasStandby = !!this.settings.standby;
    Object.assign(this.settings, rest);
    if (rest.attenLimDb != null && this.lane?.engine?.nativeAttenLim) this.lane.engine.set({attenLimDb: rest.attenLimDb});
    if (detector) this.setVadParams(detector);
    if (model) this.setModelParams(model);
    if (vad) { const was = this.gate.adaptive; this.gate.set(vad); this.adapt.set(this.gate.opts.adaptive); if (this.gate.adaptive && !was) this.adapt.reset(); this._applyPreRoll(); }
    if (wasStandby !== !!this.settings.standby) this._applyStandby(!!this.settings.standby);
  }
  /** Standby (worklet is the audible path): keep VAD + model-rate preroll, drop interpolators. Leaving standby rebuilds them. */
  _applyStandby(on) {
    const go = lane => { if (!lane) return; lane.historyOnly = on; if (!on) lane.resetResamplers(); };
    go(this.lane); for (const f of this.fading) go(f.lane);
  }
  /** The VAD detector's own live parameters (Energy VAD: onDb, offDb, absFloorDb, onsetMs, fallMs, riseMs). Returns the detector report. */
  setVadParams(p = {}) { this.vad?.set?.(p); return this.vad?.report?.() ?? null; }
  /** The current suppression engine's own runtime controls (DeepFilterNet3: attenLimDb, postFilterBeta, minDbThresh, maxDbErbThresh, maxDbDfThresh). */
  setModelParams(p = {}) { const e = this.lane?.engine; return e?.set ? e.set(p) : null; }
  _applyPreRoll() { const ms = this.gate.preRollMs(); this.lane.path?.setPreRoll(ms); for (const f of this.fading) f.lane.path?.setPreRoll(ms); }
  // standby: another pipeline instance (the AudioWorklet's, execution 'worklet') is producing the audio; keep framing, VAD and the pre-roll
  // history warm but do not run the model or the wet/dry interpolators, so a fallback only costs the onset replay plus interpolator settle
  // (inside the worklet's workerWarmMs). The VAD must not set standby or skip.
  _runModel() { return this.settings.enabled && !this.settings.standby && !!this.lane.path; }
  _gateOpen() { return !this.gate.opts.enabled || !this.vad || this.gate.wantModel(); }
  /** True when the shared 48→16 kHz tap has a consumer: a 16k/8k lane (current or fading), the voice gate, or the compare VAD. */
  _need16() {
    if (this.shadow) return true;
    if (this.gate.opts.enabled && this.vad) return true;
    if (this.lane?.is16) return true;
    for (const f of this.fading) if (f.lane.is16) return true;
    return false;
  }
  _vadChunk() {
    const t0 = now(); let p = null;
    try { p = this.vad.run(this.vadBuf); } catch (e) { p = null; this.vadErrors++; this.events.push({type: 'vaderror', message: String(e && e.message || e)}); }
    const ms = now() - t0; this.vadMs.push(ms);
    const ad = this.gate.adaptive; let shift = 0;
    if (ad) { this.adapt.voiced = this.gate.state === 'speech'; shift = this.adapt.shift(); }
    const r = this.gate.update(p, this.n, shift);
    if (ad) this.adapt.voiced = r.state === 'speech';
    if (r.type) this.events.push({type: r.type === 'start' ? 'speechstart' : 'speechend', captureIndex: this.n - 3 * this.vadChunk, probability: p});
    const path = this.lane.path;
    this.speechWin[this.speechWinPos] = r.state === 'speech' ? 1 : 0;
    this.dutyWin[this.speechWinPos] = this._gateOpen() && this.settings.enabled ? 1 : 0;
    this.speechWinPos = (this.speechWinPos + 1) % this.speechWin.length; this.speechWinN = Math.min(this.speechWinN + 1, this.speechWin.length);
    this.vadHistory.push({i: this.n, p: p == null ? null : +p.toFixed(3), s: r.state === 'speech' ? 1 : 0, run: this._runModel() ? 1 : 0, gate: r.state === 'speech' ? 1 : 0});
    if (this.vadHistory.length > 64) this.vadHistory.shift();
  }
  /** Process a block of 48 kHz samples; returns the same number of output samples (latency = this.latencySamples). */
  process(input, output = new Float32Array(input.length)) {
    const t0 = now(); const st = this.settings, c = this.c;
    const xfStep = 1 / Math.max(1, st.crossfadeMs * SR / 1000);
    const vadOn = this.gate.opts.enabled && !!this.vad, adaptiveOn = vadOn && this.gate.adaptive;
    const tap16 = this._need16();
    if (tap16 !== this.decOn) {
      if (tap16) { this.dec.reset(this.n % 3); this.decOn = true; }   // phase lock to the current 48 kHz index; delay line starts empty (~4 ms settle)
      else this.decOn = false;
    }
    c.enabled = st.enabled; c.lam = st.attenLimDb >= 100 ? 0 : dbToGain(-Math.max(0, st.attenLimDb)); c.att = dbToGain(this.gate.opts.attenuateDb);
    c.applyAtt = vadOn && st.enabled && this.gate.opts.mode === 'attenuate'; c.xfStep = xfStep;
    const bt = st.bypass || !st.enabled ? 1 : 0;
    for (let s = 0; s < input.length; s++) {
      const x = input[s], k = this.n;
      this.dry.write(k, x);
      const run = this._runModel(), want = this._gateOpen();
      const lane = this.lane;
      if (this.decOn) {
        const d = this.dec.push(x); this.decimatorPushes++;
        if (!Number.isNaN(d)) {                             // a 16 kHz sample: VAD tap, 16 kHz model paths
          if (this.shadow) { const sh = this.shadow; sh.buf[sh.fill++] = d; if (sh.fill === sh.buf.length) { sh.fill = 0; this._shadowChunk(); } }
          if (adaptiveOn) this.adapt.push(d);
          if (vadOn) { this.vadBuf[this.vadFill++] = d; if (this.vadFill === this.vadChunk) { this.vadFill = 0; this._vadChunk(); } }
          lane.feed16(d, want, run); for (const f of this.fading) f.lane.feed16(d, want, run);
          this.n16++;
        }
      } else if (k % 3 === 0) this.n16++;                   // keep n16 = ceil(n/3) so a later 16 kHz lane's b16 is correct
      lane.feed48(x, want, run); for (const f of this.fading) f.lane.feed48(x, want, run);
      this.b += bt > this.b ? Math.min(xfStep, bt - this.b) : -Math.min(xfStep, this.b - bt);
      c.b = this.b;
      let y;
      if (this.fading.length) {
        lane.w = Math.min(1, lane.w + this.fadeStep);
        let sum = lane.w, acc = lane.w * lane.mix(k, c);
        for (const f of this.fading) { f.w = Math.max(0, f.w - this.fadeStep); sum += f.w; acc += f.w * f.lane.mix(k, c); }
        y = acc / sum;
        if (this.fading[0].w <= 0 || lane.w >= 1) this.fading = this.fading.filter(f => f.w > 0 && lane.w < 1);
      } else y = lane.mix(k, c);
      output[s] = y; this.n++;
    }
    this.lvIn = levelDb(input); this.lvOut = levelDb(output);
    this.blockMs.push(now() - t0);
    return output;
  }
  drainEvents() { const e = this.events; this.events = []; return e; }
  stats() {
    const lane = this.lane, p = lane.path, sum = a => a.reduce((x, y) => x + y, 0);
    const speechN = this.speechWinN || 1;
    return {
      sampleRate: SR, samples: this.n,
      latency: {algorithmicMs: lane.A / SR * 1000, samples: lane.A, mode: this.fixedLatency == null ? 'model' : 'constant',
        switching: this.fading.length > 0, switches: this.switches, lastSwitch: this.lastSwitch},
      model: p ? {id: p.engine.def?.id, rate: p.rate, hopMs: p.H / p.rate * 1000, running: p.running,
        framesRun: p.framesRun, framesSkipped: p.framesSkipped, skipReason: this.settings.standby ? 'standby' : (!this.settings.enabled ? 'ns-off' : null), replays: p.replays, replayFrames: p.replayFrames,
        frameMs: p.frameMs.summary(), inferenceMs: p.modelMs.summary(), replayMs: p.replayMs.summary(), errors: p.errors, lastError: p.lastError,
        report: p.engine.report?.() ?? null, nativeAttenLim: !!p.engine.nativeAttenLim} : null,
      vad: {engine: this.vad?.def?.id ?? null, detector: this.vad?.report?.() ?? null, chunkMs: this.vadChunkMs, enabled: this.gate.opts.enabled && !!this.vad, mode: this.gate.opts.mode, gateMode: this.gate.opts.gateMode,
        adaptive: this.gate.adaptive ? {...this.adapt.report(), threshold: this.gate.thrEff, negativeThreshold: this.gate.negEff, baseThreshold: this.gate.opts.threshold} : null,
        state: p && p.running && p.replayedAt === p.hops ? 'warming' : this.gate.state,
        probability: this.gate.lastP, onsets: this.gate.onsets, errors: this.vadErrors + 0,
        speechRatio: sum(Array.from(this.speechWin.subarray(0, this.speechWinN))) / speechN,
        suppressionDuty: sum(Array.from(this.dutyWin.subarray(0, this.speechWinN))) / speechN,
        shadow: this.shadow ? {engine: this.shadow.vad.def?.id ?? null, chunkMs: this.shadow.buf.length / 16, probability: this.shadow.p, msPerChunk: this.shadow.ms.summary(), history: this.shadow.hist.slice(-16)} : null,
        msPerChunk: this.vadMs.summary(), lastTransition: this.gate.lastTransition, history: this.vadHistory.slice(-16)},
      levels: {input: this.lvIn, output: this.lvOut},
      blockMs: this.blockMs.summary(), missingWet: this.missingWet,
      settings: {...this.settings, vad: {...this.gate.opts}},
    };
  }
}
