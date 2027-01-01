import {nonNegativeInteger} from '../pulsefx-core/numbers.mjs';
// DeepFilterNet3 (Rikorose/DeepFilterNet, MIT OR Apache-2.0) streaming glue, ported line by line from libDF's tract runtime
// (libDF/src/tract.rs DfTract::process / process_raw / df, and libDF/src/lib.rs DFState) at commit 7b14b89, read-only.
// The three official ONNX graphs (enc, erb_dec, df_dec) run as tract-pulse models (S = 1, state kept inside tract) from
// sdk/pulsefx-audio/pulsefx_audio.wasm. Engine contract as the spectral engines in engines.mjs (`hopOut`): process(frame of N = 960 at
// 48 kHz) -> the H = 480 finished samples. Synthesis (inverse FFT without the 1/N, Vorbis window, overlap-add) is Tract's Istft op
// (sonos/tract#3576, norm scale-n), whose tail lives in Tract op state. The output of a call is frame t - 2 (conv/df lookahead 2 hops),
// so `lag` = 960 samples.
import {FFT, vorbisWindow} from './dsp.mjs';

const now = () => (globalThis.performance ? performance.now() : Date.now());
const f = Math.fround;
const MEAN_NORM_INIT = [-60, -90], UNIT_NORM_INIT = [0.001, 0.0001];

/** Official libDF runtime controls. Defaults are the `deep-filter` CLI's (enhance_wav.rs), which is what the parity check runs. */
export const DFN3_DEFAULTS = Object.freeze({attenLimDb: 100, postFilterBeta: 0, minDbThresh: -15, maxDbErbThresh: 35, maxDbDfThresh: 35, silenceSkipFrames: 0});
// silenceSkipFrames: a hop whose mean square is < 1e-7 is output as silence without touching any state. 0 = immediately, as the released
// deep-filter 0.5.6 (tract.rs at tag v0.5.6, what the parity check runs); 5 = only after more than 5 such hops, as libDF at 7b14b89 (HEAD).

export function freq2erb(hz) { return f(9.265 * Math.log1p(f(hz / f(24.7 * 9.265)))); }
export function erb2freq(e) { return f(f(24.7 * 9.265) * f(Math.exp(f(e / 9.265)) - 1)); }
/** libDF erb_fb: number of FFT bins per ERB band. */
export function erbFb(sr = 48000, fftSize = 960, nbBands = 32, minNbFreqs = 2) {
  const nyq = sr / 2, fw = f(sr / fftSize), lo = freq2erb(0), hi = freq2erb(nyq);
  const erb = new Array(nbBands).fill(0), step = f(f(hi - lo) / nbBands);
  let prev = 0, over = 0;
  for (let i = 1; i <= nbBands; i++) {
    const fr = erb2freq(f(lo + f(i * step))), fb = Math.round(f(fr / fw));
    let nb = fb - prev - over;
    if (nb < minNbFreqs) { over = minNbFreqs - nb; nb = minNbFreqs; } else over = 0;
    erb[i - 1] = nb; prev = fb;
  }
  erb[nbBands - 1] += 1;
  const tooLarge = erb.reduce((a, b) => a + b, 0) - (fftSize / 2 + 1);
  if (tooLarge > 0) erb[nbBands - 1] -= tooLarge;
  return erb;
}
function calcNormAlpha(sr, hop, tau) {
  const alpha = Math.exp(-(hop / sr) / tau); let a = 1, p = 3;
  while (a >= 1) { a = Math.round(alpha * 10 ** p) / 10 ** p; p++; }
  return a;
}
/** libDF post_filter (in place on interleaved complex enh, nb = number of bins). */
export function postFilter(noisy, enh, beta, nb) {
  const bp1 = beta + 1, eps = 1e-12, hp = Math.PI / 2;
  for (let k = 0; k < nb - (nb % 4); k++) {          // chunks_exact(4): the trailing bins (481 % 4 = 1) are left as they are
    const en = Math.hypot(enh[2 * k], enh[2 * k + 1]), nn = Math.hypot(noisy[2 * k], noisy[2 * k + 1]);
    const g = Math.max(eps, Math.min(1, en / (nn + eps)));
    const gs = g * Math.sin(g * hp), r = g / gs;
    const pf = (bp1 * g / (1 + beta * r * r)) / g;
    enh[2 * k] *= pf; enh[2 * k + 1] *= pf;
  }
}

export class Dfn3Engine {
  /** cfg: the [df]/[deepfilternet] numbers from config.ini (copied into models.json `dfn3`). files: [enc, erb_dec, df_dec] bytes. pulse: loadTractPulse() result. */
  constructor(def, pulse, files) {
    const c = {sr: 48000, fftSize: 960, hopSize: 480, nbErb: 32, nbDf: 96, dfOrder: 5, convLookahead: 2, dfLookahead: 2, convCh: 64, minNbErbFreqs: 2, normTau: 1, ...(def.dfn3 || {})};
    this.def = def; this.c = c; this.rate = c.sr; this.N = c.fftSize; this.H = c.hopSize;
    this.lookahead = Math.max(c.convLookahead, c.dfLookahead); this.lag = this.lookahead * c.hopSize;
    this.F = c.fftSize / 2 + 1; this.alpha = calcNormAlpha(c.sr, c.hopSize, c.normTau);
    this.erb = erbFb(c.sr, c.fftSize, c.nbErb, c.minNbErbFreqs);
    this.win = vorbisWindow(this.N); this.wnorm = 1 / (this.N * this.N / (2 * this.H)); this.hopOut = true;
    this.fft = new FFT(this.N); this.tmp = new Float32Array(this.N); this.out = new Float32Array(this.H);
    this.ola = pulse.istft({nfft: this.N, hop: this.H, window: 'vorbis', norm: 'scale-n'});   // libDF synthesis: realfft inverse (no 1/N) * window, OLA
    const hid = c.convCh * c.nbErb / 4, e3f = c.nbErb / 4, e1f = c.nbErb / 2, cc = c.convCh;
    this.enc = pulse.loadPulsed(files[0], [`1,1,S,${c.nbErb}`, `1,2,S,${c.nbDf}`]);
    this.erbDec = pulse.loadPulsed(files[1], [`1,S,${hid}`, `1,${cc},S,${e3f}`, `1,${cc},S,${e3f}`, `1,${cc},S,${e1f}`, `1,${cc},S,${c.nbErb}`]);
    this.dfDec = pulse.loadPulsed(files[2], [`1,S,${hid}`, `1,${cc},S,${c.nbDf}`]);
    this.params = {...DFN3_DEFAULTS}; this.set(def.params || {});
    this.lastMs = 0; this.lsnr = null; this.stage = null; this.stageCounts = {zero: 0, none: 0, erb: 0, erbdf: 0, silent: 0};
    this.erbBuf = new Float32Array(c.nbErb); this.cplx = new Float32Array(2 * c.nbDf);
    this.spec = new Float32Array(2 * this.F); this.specOut = new Float32Array(2 * this.F);
    this.clearState();
  }
  /** Live controls (libDF RuntimeParams / set_atten_lim / set_pf_beta / with_thresholds). */
  set(p = {}) {
    const q = this.params;
    for (const k of Object.keys(DFN3_DEFAULTS)) if (p[k] != null && Number.isFinite(+p[k])) q[k] = +p[k];
    if (q.postFilterBeta < 0) q.postFilterBeta = 0;
    const lim = Math.abs(q.attenLimDb);
    this.attenLim = lim >= 100 ? null : lim < 0.01 ? 1 : 10 ** (-lim / 20);
    return {...q};
  }
  get nativeAttenLim() { return true; }   // the pipeline must not apply its own time-domain attenuation limit on top
  clearState() {
    const c = this.c, z = () => new Float32Array(2 * this.F);
    this.ybuf = Array.from({length: c.dfOrder + c.convLookahead}, z);       // rolling_spec_buf_y
    this.xbuf = Array.from({length: Math.max(c.dfOrder, this.lookahead)}, z); // rolling_spec_buf_x
    this.meanNorm = Float32Array.from({length: c.nbErb}, (_, i) => MEAN_NORM_INIT[0] + i * (MEAN_NORM_INIT[1] - MEAN_NORM_INIT[0]) / (c.nbErb - 1));
    this.unitNorm = Float32Array.from({length: c.nbDf}, (_, i) => UNIT_NORM_INIT[0] + i * (UNIT_NORM_INIT[1] - UNIT_NORM_INIT[0]) / (c.nbDf - 1));
    this.amem = new Float32Array(this.N - this.H); this.skipped = false;
    this.skip = 0; this.enc.reset(); this.erbDec.reset(); this.dfDec.reset(); this.ola.reset();
  }
  /** Drop the synthesis overlap tail (ModelPath: a hop that was not run). */
  resetOla() { this.ola.reset(); }
  /** Snapshot: the three pulsed graphs' and the Istft's Tract op state (export_state, sonos/tract#3584) plus the JS-side libDF buffers. */
  saveState() {
    const cp = a => a.map(v => v.slice());
    return {g: [this.enc, this.erbDec, this.dfDec, this.ola].map(s => s.saveState()), ybuf: cp(this.ybuf), xbuf: cp(this.xbuf), meanNorm: this.meanNorm.slice(), unitNorm: this.unitNorm.slice(), amem: this.amem.slice(), skipped: this.skipped, skip: this.skip};
  }
  loadState(st) {
    [this.enc, this.erbDec, this.dfDec, this.ola].forEach((s, i) => s.loadState(st.g[i]));
    const cp = a => a.map(v => v.slice());
    this.ybuf = cp(st.ybuf); this.xbuf = cp(st.xbuf); this.meanNorm = st.meanNorm.slice(); this.unitNorm = st.unitNorm.slice(); this.amem = st.amem.slice(); this.skipped = st.skipped; this.skip = st.skip;
  }
  freeState(st) { [this.enc, this.erbDec, this.dfDec, this.ola].forEach((s, i) => s.freeState(st.g[i])); }
  stages(lsnr) {
    const p = this.params;
    if (lsnr < p.minDbThresh) return [false, true, false];
    if (lsnr > p.maxDbErbThresh) return [false, false, false];
    if (lsnr > p.maxDbDfThresh) return [true, false, false];
    return [true, false, true];
  }
  /** frame: the last N = 960 input samples (oldest first); only the newest H are new, as libDF's analysis_mem. */
  process(frame) {
    const N = this.N, H = this.H, F = this.F, c = this.c, w = this.win;
    let e = 0; for (let i = N - H; i < N; i++) e = f(e + f(frame[i] * frame[i]));     // f32 like libDF: the 1e-7 decision is made at the threshold
    const quiet = f(e / H) < f(1e-7), sk = nonNegativeInteger(this.params.silenceSkipFrames);
    if (quiet) this.skip++; else this.skip = 0;
    if (sk === 0 ? quiet : this.skip > sk) {
      // libDF writes zeros for this hop and does not run synthesis, so the pending overlap tail (kept in the Istft's op state) is
      // played one hop later, with the next processed frame
      this.out.fill(0); this.skipped = true;
      this.lsnr = -15; this.stage = 'silent'; this.stageCounts.silent++; this.lastMs = 0; return this.out;
    }
    // libDF skips analysis on a silent hop too, so after one its analysis memory still holds the last processed hop, not the skipped samples
    if (this.skipped) { for (let i = 0; i < N - H; i++) this.tmp[i] = this.amem[i] * w[i]; for (let i = N - H; i < N; i++) this.tmp[i] = frame[i] * w[i]; }
    else for (let i = 0; i < N; i++) this.tmp[i] = frame[i] * w[i];
    this.amem.set(frame.subarray(H)); this.skipped = false;
    const y = this.ybuf.shift(), x = this.xbuf.shift();
    this.fft.rfft(this.tmp, y); for (let i = 0; i < 2 * F; i++) y[i] *= this.wnorm;
    x.set(y); this.ybuf.push(y); this.xbuf.push(x);
    const spec = y;
    // features (DFState::feat_erb / feat_cplx)
    let off = 0;
    for (let b = 0; b < c.nbErb; b++) {
      const n = this.erb[b]; let s = 0;
      for (let j = 0; j < n; j++) { const k = off + j; s += spec[2 * k] * spec[2 * k] + spec[2 * k + 1] * spec[2 * k + 1]; }
      off += n;
      const v = 10 * Math.log10(s / n + 1e-10);
      this.meanNorm[b] = v * (1 - this.alpha) + this.meanNorm[b] * this.alpha;
      this.erbBuf[b] = (v - this.meanNorm[b]) / 40;
    }
    const encIn0 = this.enc.input(0), encIn1 = this.enc.input(1);
    encIn0.set(this.erbBuf);
    for (let k = 0; k < c.nbDf; k++) {
      const re = spec[2 * k], im = spec[2 * k + 1];
      this.unitNorm[k] = Math.hypot(re, im) * (1 - this.alpha) + this.unitNorm[k] * this.alpha;
      const d = Math.sqrt(this.unitNorm[k]);
      encIn1[k] = re / d; encIn1[c.nbDf + k] = im / d;                 // [1,2,1,96]: real plane, then imaginary plane
    }
    const t0 = now();
    if (this.attenLim === 1) {                                           // libDF returns the noisy input here; we keep the delay (frame t-2) instead
      this.lastMs = 0; this.lsnr = 35; this.stage = 'bypass';
      const nz = this.xbuf[Math.max(this.lookahead, c.dfOrder) - this.lookahead - 1];
      this.out.set(this.ola.push(nz)); return this.out;
    }
    this.enc.run();
    const lsnr = this.enc.output(6)[0];
    const [applyGains, applyZeros, applyDf] = this.stages(lsnr);
    const target = this.ybuf[c.dfOrder - 1];
    if (applyGains) {
      const d = this.erbDec;
      d.input(0).set(this.enc.output(4)); d.input(1).set(this.enc.output(3)); d.input(2).set(this.enc.output(2)); d.input(3).set(this.enc.output(1)); d.input(4).set(this.enc.output(0));
      d.run(); const m = d.output(0);
      let o = 0; for (let b = 0; b < c.nbErb; b++) { const g = m[b]; for (let j = 0; j < this.erb[b]; j++, o++) { target[2 * o] *= g; target[2 * o + 1] *= g; } }
      this.skip = 0;
    } else if (applyZeros) { target.fill(0); this.skip = 0; }
    else this.skip++;
    const so = this.specOut; so.set(target);
    if (applyDf) {
      const d = this.dfDec; d.input(0).set(this.enc.output(4)); d.input(1).set(this.enc.output(5)); d.run();
      const cf = d.output(0);                                            // [1,1,96,10] = [nb_df][df_order][re,im]
      for (let k = 0; k < c.nbDf; k++) { so[2 * k] = 0; so[2 * k + 1] = 0; }
      for (let t = 0; t < c.dfOrder; t++) {
        const s = this.xbuf[t];
        for (let k = 0; k < c.nbDf; k++) {
          const ci = (k * c.dfOrder + t) * 2, cr = cf[ci], cim = cf[ci + 1], sr = s[2 * k], si = s[2 * k + 1];
          so[2 * k] += sr * cr - si * cim; so[2 * k + 1] += sr * cim + si * cr;
        }
      }
    }
    this.lastMs = now() - t0;
    const noisy = this.xbuf[Math.max(this.lookahead, c.dfOrder) - this.lookahead - 1];
    if (applyGains && this.params.postFilterBeta > 0) postFilter(noisy, so, this.params.postFilterBeta, F);
    if (this.attenLim != null) { const l = this.attenLim; for (let i = 0; i < 2 * F; i++) so[i] = so[i] * (1 - l) + l * noisy[i]; }
    this.lsnr = lsnr; this.stage = applyZeros ? 'zero' : !applyGains ? 'none' : applyDf ? 'erbdf' : 'erb'; this.stageCounts[this.stage]++;
    this.out.set(this.ola.push(so));
    return this.out;
  }
  report() { return {kind: 'dfn3', lsnr: this.lsnr, stage: this.stage, stageCounts: {...this.stageCounts}, params: {...this.params}}; }
  drop() { this.enc.drop(); this.erbDec.drop(); this.dfDec.drop(); this.ola.drop(); }
}
