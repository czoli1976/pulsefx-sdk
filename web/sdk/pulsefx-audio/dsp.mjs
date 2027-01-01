// pulsefx-audio DSP glue: forward real FFT and analysis windows (the inverse STFT + overlap-add is Tract's Istft op, sonos/tract#3576,
// see tract-host.mjs `istft`), FIR resampling (48 kHz <-> 16 kHz and 16 kHz <-> 8 kHz), ring buffers, levels.
// Plain JS, no allocation in the per-sample paths. The pipeline (including these resamplers) runs in the audio
// worker, and also on the audio thread when execution is 'worklet' or 'auto' (pulsefx-audio-worklet.js).

/** In-place iterative radix-2 complex FFT of size n (power of two; mixed radix 2/3/5 otherwise). sign=-1 forward, +1 inverse (unscaled). */
export class FFT {
  constructor(n) {
    if (n & (n - 1)) { this._initMixed(n); return; }              // 320 / 960 (DPDFNet, DeepFilterNet): mixed radix 2/3/5
    this.n = n; this.rev = new Uint32Array(n); this.cos = new Float64Array(n / 2); this.sin = new Float64Array(n / 2);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); this.rev[i] = r; }
    for (let i = 0; i < n / 2; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / n); this.sin[i] = Math.sin(2 * Math.PI * i / n); }
    this.re = new Float64Array(n); this.im = new Float64Array(n);
  }
  /** Mixed-radix (factors 2, 3, 5) decimation-in-time plan for sizes such as 320 = 2^6 * 5 and 960 = 2^6 * 3 * 5. */
  _initMixed(n) {
    const f = []; let m = n; for (const p of [5, 3, 2]) while (m % p === 0) { f.push(p); m /= p; }
    if (m !== 1) throw new Error(`FFT size ${n} must be 2^a 3^b 5^c`);
    f.sort((a, b) => b - a);
    this.n = n; this.factors = f; this.mixed = true;
    this.cos = new Float64Array(n); this.sin = new Float64Array(n);
    for (let i = 0; i < n; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / n); this.sin[i] = Math.sin(2 * Math.PI * i / n); }
    this.re = new Float64Array(n); this.im = new Float64Array(n); this.tr = new Float64Array(n); this.ti = new Float64Array(n); this.ir = new Float64Array(n); this.ii = new Float64Array(n);
    this.sr = new Float64Array(8); this.si = new Float64Array(8);
  }
  _mixed(re, im, sign) {
    const n = this.n, tr = this.tr, ti = this.ti;
    const rec = (ir, ii, off, stride, or, oi, ooff, len, lvl) => {
      if (len === 1) { or[ooff] = ir[off]; oi[ooff] = ii[off]; return; }
      const p = this.factors[lvl], m = len / p;
      for (let r = 0; r < p; r++) rec(ir, ii, off + r * stride, stride * p, or, oi, ooff + r * m, m, lvl + 1);
      const tw = n / len, sr = this.sr, si = this.si;
      for (let k = 0; k < m; k++) {
        for (let r = 0; r < p; r++) { sr[r] = or[ooff + k + r * m]; si[r] = oi[ooff + k + r * m]; }
        for (let q = 0; q < p; q++) {
          let ar = 0, ai = 0; const kk = k + q * m;
          for (let r = 0; r < p; r++) {
            const t = ((r * kk) % len) * tw, c = this.cos[t], s = sign * this.sin[t];
            ar += sr[r] * c - si[r] * s; ai += sr[r] * s + si[r] * c;
          }
          or[ooff + kk] = ar; oi[ooff + kk] = ai;
        }
      }
    };
    // out-of-place into tr/ti (the recursion reads its inputs while writing the previous level in place per slice), then copy back
    const ir = this.ir, ii = this.ii; ir.set(re); ii.set(im);
    rec(ir, ii, 0, 1, tr, ti, 0, n, 0);
    for (let i = 0; i < n; i++) { re[i] = tr[i]; im[i] = ti[i]; }
  }
  transform(re, im, sign) {
    if (this.mixed) return this._mixed(re, im, sign);
    const n = this.n, rev = this.rev;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let s = 0; s < n; s += size) for (let k = 0; k < half; k++) {
        const c = this.cos[k * step], si = sign * this.sin[k * step];
        const a = s + k, b = a + half;
        const tr = re[b] * c - im[b] * si, ti = re[b] * si + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  /** Real forward FFT: x (n reals) -> out interleaved [re0,im0,...,re_{n/2},im_{n/2}] (n/2+1 bins). */
  rfft(x, out) {
    const {re, im, n} = this; for (let i = 0; i < n; i++) { re[i] = x[i]; im[i] = 0; }
    this.transform(re, im, -1);
    for (let k = 0; k <= n / 2; k++) { out[2 * k] = re[k]; out[2 * k + 1] = im[k]; }
    return out;
  }
}

/** Analysis windows. Synthesis uses Tract's built-in copies of the same formulas (IstftWindow, sonos/tract#3576).
 *  Periodic Hann (== torch.hann_window(n) == np.hanning(n+1)[:-1]). */
export function hannPeriodic(n) { const w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); return w; }
/** Vorbis power-complementary window (DeepFilterNet / DPDFNet): sin(pi/2 * sin^2(pi (i + 0.5) / n)). */
export function vorbisWindow(n) { const w = new Float32Array(n); for (let i = 0; i < n; i++) { const s = Math.sin(Math.PI * (i + 0.5) / n); w[i] = Math.sin(0.5 * Math.PI * s * s); } return w; }
export function sqrtHannPeriodic(n) { const w = hannPeriodic(n); for (let i = 0; i < n; i++) w[i] = Math.sqrt(w[i]); return w; }

function besselI0(x) { let s = 1, t = 1; for (let k = 1; k < 50; k++) { t *= (x / (2 * k)) ** 2; s += t; if (t < 1e-12 * s) break; } return s; }
/** Kaiser-windowed sinc low-pass, odd length `taps`, cutoff fc (Hz) at rate fs, DC gain `gain`. Linear phase, delay (taps-1)/2. */
export function designLowpass(taps, fc, fs, beta = 8.6, gain = 1) {
  const h = new Float64Array(taps), m = (taps - 1) / 2, wc = fc / fs; let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - m, sinc = x === 0 ? 2 * wc : Math.sin(2 * Math.PI * wc * x) / (Math.PI * x);
    const win = besselI0(beta * Math.sqrt(1 - (x / m) ** 2)) / besselI0(beta);
    h[i] = sinc * win; sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] *= gain / sum;
  return h;
}

// 48 -> 16 kHz and back. 193 taps at 48 kHz, cutoff 7.4 kHz, Kaiser beta 8.6: group delay 96 samples (2 ms) per stage,
// 4 ms round trip. Design choice for this test page (not the rubato/'high' resampler of resampling.md).
export const RS_TAPS = 193, RS_DELAY = 96, RS_FACTOR = 3;
let _lp = null; const lp = () => (_lp ??= designLowpass(RS_TAPS, 7400, 48000, 8.6, 1));

/** Decimate by 3: push 48 kHz samples, get 16 kHz samples via callback. Output m == filtered input at 48k index 3m. */
export class Decimator3 {
  constructor() { this.h = lp(); this.buf = new Float64Array(RS_TAPS * 2); this.pos = 0; this.phase = 0; }
  /** Clear the delay line and set the 3:1 phase so the next push of 48 kHz sample index `k` stays in lockstep (emit when k % 3 === 0). */
  reset(phase = 0) { this.buf.fill(0); this.pos = 0; this.phase = ((phase % 3) + 3) % 3; }
  /** returns NaN when no output this sample, else the 16 kHz sample */
  push(x) {
    const T = RS_TAPS, b = this.buf; b[this.pos] = x; b[this.pos + T] = x; this.pos = (this.pos + 1) % T;
    const emit = this.phase === 0; this.phase = (this.phase + 1) % 3;
    if (!emit) return Number.NaN;
    // newest sample at pos-1; y = sum h[k] * x[n-k]
    let y = 0; const start = this.pos + T - 1, h = this.h;
    for (let k = 0; k < T; k++) y += h[k] * b[start - k];
    return y;
  }
}

/** Interpolate by 3 (zero-stuff + polyphase low-pass with gain 3): push one 16 kHz sample, write 3 48 kHz samples. */
export class Interpolator3 {
  constructor() {
    const h = lp(); this.L = Math.ceil(RS_TAPS / 3); this.ph = [0, 1, 2].map(p => { const c = new Float64Array(this.L); for (let j = 0; j < this.L; j++) { const k = p + 3 * j; c[j] = k < RS_TAPS ? 3 * h[k] : 0; } return c; });
    this.buf = new Float64Array(this.L * 2); this.pos = 0;
  }
  push(x, out, off) {
    const L = this.L, b = this.buf; b[this.pos] = x; b[this.pos + L] = x; this.pos = (this.pos + 1) % L;
    const start = this.pos + L - 1;
    for (let p = 0; p < 3; p++) { const c = this.ph[p]; let y = 0; for (let j = 0; j < L; j++) y += c[j] * b[start - j]; out[off + p] = y; }
  }
}

// 16 -> 8 kHz and back (8 kHz models: DPDFNet 8 kHz), after the 48 <-> 16 kHz pair. 65 taps at 16 kHz, cutoff 3.7 kHz, Kaiser beta 8.6: group
// delay 32 samples at 16 kHz (2 ms) per stage. Design choice, like the 48 <-> 16 kHz pair.
export const RS2_TAPS = 65, RS2_DELAY = 32;
let _lp2 = null; const lp2 = () => (_lp2 ??= designLowpass(RS2_TAPS, 3700, 16000, 8.6, 1));
/** Decimate by 2: push 16 kHz samples; returns NaN or the 8 kHz sample. Output m == filtered input at 16k index 2m. */
export class Decimator2 {
  constructor() { this.h = lp2(); this.buf = new Float64Array(RS2_TAPS * 2); this.pos = 0; this.phase = 0; }
  push(x) {
    const T = RS2_TAPS, b = this.buf; b[this.pos] = x; b[this.pos + T] = x; this.pos = (this.pos + 1) % T;
    const emit = this.phase === 0; this.phase = (this.phase + 1) % 2;
    if (!emit) return Number.NaN;
    let y = 0; const start = this.pos + T - 1, h = this.h;
    for (let k = 0; k < T; k++) y += h[k] * b[start - k];
    return y;
  }
}
/** Interpolate by 2 (polyphase, gain 2): push one 8 kHz sample, write 2 16 kHz samples. */
export class Interpolator2 {
  constructor() {
    const h = lp2(); this.L = Math.ceil(RS2_TAPS / 2); this.ph = [0, 1].map(p => { const c = new Float64Array(this.L); for (let j = 0; j < this.L; j++) { const k = p + 2 * j; c[j] = k < RS2_TAPS ? 2 * h[k] : 0; } return c; });
    this.buf = new Float64Array(this.L * 2); this.pos = 0;
  }
  push(x, out, off) {
    const L = this.L, b = this.buf; b[this.pos] = x; b[this.pos + L] = x; this.pos = (this.pos + 1) % L;
    const start = this.pos + L - 1;
    for (let p = 0; p < 2; p++) { const c = this.ph[p]; let y = 0; for (let j = 0; j < L; j++) y += c[j] * b[start - j]; out[off + p] = y; }
  }
}

/** Ring buffer indexed by absolute sample index (Float32 values + Uint8 flags). */
export class IndexedRing {
  constructor(size) { this.size = 1 << Math.ceil(Math.log2(size)); this.mask = this.size - 1; this.v = new Float32Array(this.size); this.f = new Uint8Array(this.size); this.written = 0; }
  write(i, v, flag = 1) { this.v[i & this.mask] = v; this.f[i & this.mask] = flag; if (i + 1 > this.written) this.written = i + 1; }
  has(i) { return i >= 0 && i < this.written && i >= this.written - this.size; }
  get(i) { return this.has(i) ? this.v[i & this.mask] : 0; }
  flag(i) { return this.has(i) ? this.f[i & this.mask] : 0; }
}

/** Block level meter: RMS and peak in dBFS (floor -120). */
export function levelDb(x, from = 0, to = x.length) {
  let s = 0, p = 0; for (let i = from; i < to; i++) { const v = x[i]; s += v * v; const a = v < 0 ? -v : v; if (a > p) p = a; }
  const n = Math.max(1, to - from), db = v => (v > 1e-6 ? 20 * Math.log10(v) : -120);
  return {rmsDb: db(Math.sqrt(s / n)), peakDb: db(p)};
}
export const dbToGain = db => Math.pow(10, db / 20);
