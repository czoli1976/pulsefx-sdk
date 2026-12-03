// The audio thread does not call the logger. Per-quantum process() posts audio to the worker and does not log.
// Rare status (inline fallback) is a message to the worker; createAudioEffects logs that through pulsefx-core/logger.mjs.
// pulsefx-audio AudioWorklet processor. Default (execution 'worker'): I/O only, no inference. Each 128-sample quantum is posted to the audio
// worker over a MessagePort; processed samples come back and are played after a jitter buffer.
// Execution 'worklet' / 'auto' (models.json, per model): the worker hands this processor a copy of the model (compiled Tract wasm module +
// weights + gate settings) and a second AudioPipeline runs HERE, synchronously per quantum, so the jitter buffer is not needed (B -> 0).
// The worker keeps framing and VAD warm in standby. If a quantum's inline processing is late (over LATE_FRACTION of the 2.67 ms quantum,
// LATE_COUNT times within LATE_WINDOW quanta, or once over HARD_FRACTION), it falls back: the worker resumes the model, the delay slides back
// up to the jitter buffer and the output crossfades (10 ms) to the worker's stream once that is valid again.
//
// Output sample n plays processed stream index n - D, with D = B + extra:
//   B     the adaptive jitter buffer (jitter.mjs), starts at one quantum above the worker's best turnaround and follows
//         late frames up and stable stretches down;
//   extra optional additional delay set by the page (A/V match), 0 by default.
// A change of D never jumps: the read position slides at a fixed rate (grow 1/16, shrink 1/64, extra 1/32 sample per
// sample = a +-6 % / 1.5 % / 3 % pitch bend while it moves) with linear interpolation, so there is no click.
// If the worker is late the processor fails OPEN: it plays the input delayed by the same total latency (A + D), so
// latency never changes and audio never stops; the shortfall is counted as an under-run.
import {AdaptiveBuffer} from './jitter.mjs';
import {AudioPipeline} from './pipeline.mjs';
import {createEngine, SileroVad, EarshotVad, EnergyVad, VadAlias} from './engines.mjs';
import {loadTractHost} from './tract-host.mjs';
const HAS_PERF = typeof globalThis.performance?.now === 'function';
const clock = HAS_PERF ? () => performance.now() : () => Date.now();
const QUANTUM_MS = 128 / 48;
export const INLINE_DEFAULTS = Object.freeze({lateFraction: 0.75, lateCount: 3, lateWindow: 375, hardFraction: 4, warmMs: 250, graceMs: 100, workerWarmMs: 150, xfadeMs: 10});
const RING = 1 << 16, MASK = RING - 1;
const SLEW_GROW = 1 / 16, SLEW_SHRINK = 1 / 64, SLEW_EXTRA = 1 / 32;

class FxAudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {};
    this.A = o.latencySamples | 0;
    const jo = {...(o.jitter || {})};
    if (o.bufferSamples != null) jo.initial = o.bufferSamples | 0;
    if (jo.initial != null) { jo.min = Math.min(jo.min ?? 192, jo.initial); jo.max = Math.max(jo.max ?? 2400, jo.initial); }
    if (o.adaptive === false) jo.adaptive = false;
    this.buf = new AdaptiveBuffer(jo);
    this.extra = (o.extraSamples | 0) || 0;
    this.Db = this.buf.B; this.De = this.extra;      // current (possibly sliding) buffer and extra delay in samples; D = Db + De
    this.inRing = new Float32Array(RING); this.outRing = new Float32Array(RING);
    this.n = 0; this.recvEnd = 0; this.worker = null; this.alive = true;
    this.underrunSamples = 0; this.underrunQuanta = 0; this.lastReport = 0; this.sentQuanta = 0;
    // blk is the one quantum posted to the worker. It is not transferred: postMessage copies it, and the next quantum reuses it.
    this.inl = {phase: 'off', pipe: null, ring: new Float32Array(RING), out: new Float32Array(128), blk: new Float32Array(128), w: 0, wt: 0, S: 0, L: 0, A: 0,
      reason: null, pending: null, fallbacks: 0, loads: 0, loadMs: null, lates: [], late: 0, hard: 0, ms: new Float64Array(375), msN: 0, msI: 0, o: {...INLINE_DEFAULTS, ...(o.inline || {})}, gen: 0, error: null};
    this.port.onmessage = e => {
      const m = e.data;
      if (m.type === 'port') { this.worker = m.port; this.worker.onmessage = ev => { const d = ev.data; if (d.type) this.onControl(d); else this.onWorker(d); }; }
      else if (m.type === 'inline-options') Object.assign(this.inl.o, m.options || {});
      else if (m.type === 'buffer') { this.buf.o.adaptive = false; this.buf.B = Math.max(0, m.bufferSamples | 0); }   // manual: fixed B
      else if (m.type === 'hold') { this.holdUntil = m.on ? this.n + 3 * 48000 : 0; }      // a model is being loaded in the worker: its one-off stall must not grow the buffer (safety release after 3 s)
      else if (m.type === 'extra') this.extra = Math.max(0, m.samples | 0);
      else if (m.type === 'jitter') Object.assign(this.buf.o, m.options || {});
      else if (m.type === 'stop') this.alive = false;
    };
  }
  // ---- inline (execution 'worklet') ----
  onControl(m) {
    const inl = this.inl;
    try {
      if (m.type === 'inline-load') { if (inl.phase === 'off' || inl.phase === 'error') this.inlineLoad(m).catch(e => this.inlineError(e)); else { inl.pending = m; if (inl.phase !== 'leaving') this.inlineLeave(m.reason || 'switch'); } }
      else if (m.type === 'inline-stop') { inl.pending = null; if (inl.phase === 'loading') inl.gen++; if (inl.phase !== 'off' && inl.phase !== 'leaving') this.inlineLeave(m.reason || 'stop'); }
      else if (m.type === 'inline-set') { const {standby, ...opts} = m.opts || {}; inl.pipe?.set(opts); }
      else if (m.type === 'inline-vad') { if (inl.pipe) this.inlineVad(m.vad, m.gate).catch(e => this.inlineError(e)); }
    } catch (e) { this.inlineError(e); }
  }
  inlineState(phase, reason, extra = {}) {
    const inl = this.inl; inl.phase = phase; if (reason) inl.reason = reason;
    this.worker?.postMessage({type: 'inline-state', phase, reason, error: inl.error, info: this.inlineInfo(), ...extra});
  }
  inlineInfo() {
    const inl = this.inl, n = inl.msN, a = Array.from(inl.ms.subarray(0, n)).sort((x, y) => x - y);
    return {phase: inl.phase, id: inl.id || null, reason: inl.reason, fallbacks: inl.fallbacks, loads: inl.loads, loadMs: inl.loadMs, timer: HAS_PERF ? 'performance.now' : 'Date.now (1 ms resolution)',
      budgetMs: +QUANTUM_MS.toFixed(3), procMs: n ? {median: +a[n >> 1].toFixed(3), p95: +a[Math.min(n - 1, Math.floor(n * 0.95))].toFixed(3), max: +a[n - 1].toFixed(3), n} : null,
      lateQuanta: inl.late, hardLate: inl.hard, latencySamples: inl.A, weight: +inl.w.toFixed(3)};
  }
  inlineError(e) { const inl = this.inl; inl.error = String(e && e.message || e); inl.wt = 0; inl.w = 0; this.inlineDrop(); this.inlineState('error', 'error'); }
  async buildVad(v, tract) {
    if (!v) return null;
    const base = v.baseDef || v.def; let det;
    if (base.engine === 'earshot-wasm') det = new EarshotVad(await WebAssembly.instantiate(v.earshotModule, {}), base);
    else if (base.engine === 'dsp-energy') { det = new EnergyVad(base); if (v.params) det.set(v.params); }
    else det = new SileroVad(tract, v.files[0], base);
    return v.def.instanceOf ? new VadAlias(det, v.def) : det;
  }
  async inlineLoad(m) {
    const inl = this.inl, gen = ++inl.gen; inl.error = null; inl.id = m.id; this.inlineState('loading', m.reason || 'load');
    const t0 = clock();
    const tract = await loadTractHost(m.tractModule);
    const rt = m.pulseModule ? {pulse: await loadTractHost(m.pulseModule)} : {};
    if (gen !== inl.gen) return;
    // NOTE: tract optimises the model synchronously here, on the audio thread (one stall per load; inl.loadMs reports it)
    const eng = createEngine(m.def, tract, m.files, rt);
    if (m.modelParams && eng.set) eng.set(m.modelParams);
    const vad = await this.buildVad(m.vad, tract);
    if (gen !== inl.gen) { eng.drop(); vad?.drop?.(); return; }
    inl.pipe = new AudioPipeline({engine: eng, vad, latencySamples: m.latencySamples, vadOptions: {...(m.gate || {})}, ...(m.settings || {}), standby: false});
    inl.tract = tract; inl.A = inl.pipe.latencySamples; inl.loadMs = +(clock() - t0).toFixed(1); inl.loads++;
    inl.S = this.n; inl.late = 0; inl.hard = 0; inl.lates = []; inl.msN = 0; inl.msI = 0; inl.w = 0; inl.wt = 0;
    this.inlineState('warming', 'loaded');
  }
  async inlineVad(v, gate) { const inl = this.inl; const det = await this.buildVad(v, inl.tract); inl.pipe.setVad(det); inl.pipe.set({vad: {...(gate || {})}}); }
  inlineLeave(reason) {
    const inl = this.inl; if (!inl.pipe) { inl.phase = 'off'; this.inlineState('off', reason); return; }
    if (inl.phase === 'warming') { this.inlineDrop(); this.inlineState('off', reason); this.inlineNext(); return; }   // never audible: drop at once
    inl.L = this.n; inl.wt = 1;
    if (reason === 'late') { inl.fallbacks++; inl.pipe.set({standby: true}); }       // stop inferring here now (fades to dry); the worker takes over
    this.inlineState('leaving', reason);
  }
  inlineDrop() { const inl = this.inl; try { inl.pipe?.engine?.drop?.(); inl.pipe?.vad?.drop?.(); } catch {} inl.pipe = null; inl.tract = null; }
  inlineNext() { const inl = this.inl; if (inl.pending) { const m = inl.pending; inl.pending = null; this.inlineLoad(m).catch(e => this.inlineError(e)); } }
  /** Run the inline pipeline on this quantum (before the block is copied to the worker) and keep the late-quantum statistics. */
  inlineProcess(block, n0) {
    const inl = this.inl, p = inl.pipe; if (!p) return;
    const len = block.length; if (inl.out.length !== len) inl.out = new Float32Array(len);
    const t0 = clock(); p.process(block, inl.out); const dt = clock() - t0;
    for (let s = 0; s < len; s++) inl.ring[(n0 + s) & MASK] = inl.out[s];
    if (inl.phase === 'leaving' && p.settings.standby) return;
    inl.ms[inl.msI] = dt; inl.msI = (inl.msI + 1) % inl.ms.length; inl.msN = Math.min(inl.msN + 1, inl.ms.length);
    const o = inl.o, budget = QUANTUM_MS * len / 128;
    if (inl.phase === 'warming' && n0 - inl.S < o.graceMs * 48) return;      // first runs after a load pay wasm tier-up: not counted
    if (dt > o.lateFraction * budget) { inl.late++; inl.lates.push(n0); }
    while (inl.lates.length && inl.lates[0] < n0 - o.lateWindow * len) inl.lates.shift();
    const hard = dt > o.hardFraction * budget; if (hard) inl.hard++;
    if ((inl.phase === 'warming' || inl.phase === 'switching' || inl.phase === 'active') && (hard || inl.lates.length >= o.lateCount)) {
      if (inl.phase === 'warming') { inl.reason = 'late'; this.inlineDrop(); inl.fallbacks++; this.inlineState('off', 'late'); }
      else this.inlineLeave('late');
    }
  }
  /** Phase transitions, once per quantum, against the read position p = n - Db - De of the first sample of the quantum. */
  inlineStep(n0) {
    const inl = this.inl, o = inl.o, p = n0 - this.Db - this.De;
    if (inl.phase === 'warming' && p - inl.S >= inl.A + o.warmMs * 48) { inl.wt = 1; this.inlineState('switching', 'warm'); }
    else if (inl.phase === 'switching' && inl.w >= 1) this.inlineState('active', 'switched');      // only now may the worker stop inferring
    else if (inl.phase === 'leaving') {
      if (inl.wt === 1 && p - inl.L >= this.A + this.buf.B + o.workerWarmMs * 48) inl.wt = 0;
      if (inl.wt === 0 && inl.w <= 0) { this.inlineDrop(); this.inlineState('off', inl.reason); this.inlineNext(); }
    }
  }
  onWorker(m) {
    if (m.A != null) this.A = m.A;
    const d = m.d, i0 = m.i;
    for (let s = 0; s < d.length; s++) this.outRing[(i0 + s) & MASK] = d[s];
    if (i0 + d.length > this.recvEnd) this.recvEnd = i0 + d.length;
  }
  tap(j) {       // processed sample j, or (fail open) the input delayed by A. Returns NaN when it had to fail open.
    if (j < 0) return 0;
    if (j < this.recvEnd && j >= this.recvEnd - RING) return this.outRing[j & MASK];
    return NaN;
  }
  dryTap(j) { const k = j - this.A; return k >= 0 ? this.inRing[k & MASK] : 0; }
  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0], out = outputs[0][0], n0 = this.n, len = out.length;
    const inl = this.inl;
    if (inl.blk.length !== len) inl.blk = new Float32Array(len);
    const block = inl.blk;
    if (inp && inp.length === len) block.set(inp);
    else { block.fill(0); if (inp) block.set(inp); }
    for (let s = 0; s < len; s++) this.inRing[(n0 + s) & MASK] = block[s];
    const buf = this.buf;
    if (inl.pipe) { try { this.inlineProcess(block, n0); } catch (e) { this.inlineError(e); } }
    if (inl.phase !== 'off') this.inlineStep(n0);
    // jitter controller: headroom of this quantum measured against B alone (extra delay is not allowed to hide a slow worker)
    if (this.holdUntil && n0 < this.holdUntil && this.worker) { if (this.recvEnd - (n0 + len - buf.B) < 0) this.heldLate = (this.heldLate || 0) + 1; buf.pendingDeficit = 0; buf.windowMin = Infinity; buf.winStart = n0 + len; }
    else if (this.worker && n0 >= 4 * len) buf.observe(n0 + len, this.recvEnd - (n0 + len - buf.B), Math.abs(this.Db - buf.B) > 0.5);
    // Copy, do not transfer: `block` is reused next quantum. The worker receives its own clone.
    if (this.worker) { this.worker.postMessage({i: n0, d: block}); this.sentQuanta++; }
    let under = 0, Db = this.Db, De = this.De; const te = this.extra;
    const tb = inl.phase === 'active' ? 0 : buf.B;                 // inline: the processed stream exists as soon as the quantum is in, no jitter buffer
    const xf = 1 / (inl.o.xfadeMs * 48), useInl = inl.w > 0 || inl.wt > 0;
    for (let s = 0; s < len; s++) {
      if (Db !== tb) Db = tb > Db ? Math.min(tb, Db + SLEW_GROW) : Math.max(tb, Db - SLEW_SHRINK);
      if (De !== te) De = te > De ? Math.min(te, De + SLEW_EXTRA) : Math.max(te, De - SLEW_EXTRA);
      const p = n0 + s - Db - De, j0 = Math.floor(p), f = p - j0;
      let v = 0;
      if (useInl) {
        if (inl.w !== inl.wt) inl.w = inl.wt > inl.w ? Math.min(inl.wt, inl.w + xf) : Math.max(inl.wt, inl.w - xf);
        const ok = j0 >= inl.S && j0 < n0 + len && (f === 0 || j0 + 1 < n0 + len), w = ok ? inl.w : 0;
        if (w > 0) { v = inl.ring[j0 & MASK]; if (f > 0) v = (1 - f) * v + f * inl.ring[(j0 + 1) & MASK]; v *= w; }
        if (w < 1) {
          let u = this.tap(j0); if (Number.isNaN(u)) { u = this.dryTap(j0); under++; }
          if (f > 0) { let q = this.tap(j0 + 1); if (Number.isNaN(q)) q = this.dryTap(j0 + 1); u = (1 - f) * u + f * q; }
          v += (1 - w) * u;
        }
      } else {
        v = this.tap(j0);
        if (Number.isNaN(v)) { v = this.dryTap(j0); under++; }
        if (f > 0) { let w = this.tap(j0 + 1); if (Number.isNaN(w)) w = this.dryTap(j0 + 1); v = (1 - f) * v + f * w; }
      }
      out[s] = v;
    }
    this.Db = Db; this.De = De;
    if (under) { this.underrunSamples += under; this.underrunQuanta++; }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    this.n += len;
    if (currentTime - this.lastReport > 0.25) {
      this.lastReport = currentTime;
      const hm = buf.takeHeadroomMin();
      this.port.postMessage({type: 'worklet', n: this.n, time: currentTime, underrunSamples: this.underrunSamples, underrunQuanta: this.underrunQuanta, heldLateQuanta: this.heldLate || 0,
        headroomMinSamples: hm, minLeadSamples: hm, bufferSamples: buf.B, extraSamples: this.extra, delaySamples: this.Db + this.De, latencySamples: inl.phase === 'active' ? inl.A : this.A,
        buffer: buf.snapshot(), execution: inl.phase === 'off' ? {phase: 'off', fallbacks: inl.fallbacks, error: inl.error} : this.inlineInfo()});
      if (inl.pipe) { try { this.worker?.postMessage({type: 'inline-stats', info: this.inlineInfo(), stats: inl.pipe.stats()}); } catch {} }
    }
    return this.alive;
  }
}
registerProcessor('pulsefx-audio', FxAudioProcessor);
