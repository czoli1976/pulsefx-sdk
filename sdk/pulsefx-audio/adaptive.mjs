// Adaptive gate pieces for the VAD gate ("gateMode: 'adaptive'"). OUR logic, written in JS.
//
// Design source: the Energy and Silero sections of https://github.com/daniel-sullivan/go-mediatoolkit/blob/main/vad/README.md
// (MIT, Copyright (c) 2026 Daniel Sullivan; see NOTICE-THIRD-PARTY.md). From that README we take the DESIGN only, no Go code:
//   - a noise floor in dBFS, tracked on a band-limited (200 Hz-4 kHz) mono stream in non-overlapping ~10 ms frames,
//     E = 10*log10(mean(x^2) + 1e-12), clamped to [-90, 0] dBFS, initialised from the first frame, falling fast (200 ms)
//     and rising slowly (4 s), and frozen while the signal is voiced so speech cannot drag its own reference up;
//   - the decision layer of upstream silero-vad utils_vad.py (threshold / negThreshold / minSpeech / minSilence / speechPad), see gate.mjs.
// NOT from upstream, and not measured on anything (design choices, all live-settable, see ADAPTIVE_DEFAULTS):
//   - using that floor to move the Silero threshold (up in steady noise, down for quiet talkers),
//   - "voiced" = the gate is in speech (Silero), instead of upstream's own energy rule,
//   - the speech-level tracker and every number marked "design" below.

export const ADAPTIVE_DEFAULTS = Object.freeze({
  // floor tracker (numbers from the upstream README's Energy engine)
  hpHz: 200, lpHz: 4000, frameMs: 10, fallMs: 200, riseMs: 4000, floorMinDb: -90, floorMaxDb: 0,
  // threshold mapping (design, ours): shift = maxRaise * clamp01((floor - noiseRefDb) / noiseSpanDb) - maxLower * clamp01((speechRefDb - speech) / speechSpanDb)
  noiseRefDb: -60, noiseSpanDb: 30, maxRaise: 0.25,
  speechRefDb: -30, speechSpanDb: 30, maxLower: 0.15, speechTauMs: 1000,
  minThreshold: 0.2, maxThreshold: 0.85,
});

const clamp01 = x => Math.max(0, Math.min(1, x));

/** RBJ-cookbook second-order section, direct form I; Q defaults to 1/sqrt 2 (a 2nd-order Butterworth). */
export class Biquad {
  constructor(type, fc, fs, q = Math.SQRT1_2) {
    const w = 2 * Math.PI * fc / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
    const b = type === 'hp' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [(1 - c) / 2, 1 - c, (1 - c) / 2];
    this.b0 = b[0] / a0; this.b1 = b[1] / a0; this.b2 = b[2] / a0; this.a1 = -2 * c / a0; this.a2 = (1 - al) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
  run(x) { const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2; this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y; return y; }
}

/** Band-limited noise floor and talker level, plus the threshold shift they imply. Fed with the 16 kHz VAD tap, one sample at a time. */
export class AdaptiveThreshold {
  constructor(opts = {}, rate = 16000) {
    this.rate = rate; this.o = {...ADAPTIVE_DEFAULTS}; this.voiced = false; this.set(opts); this.reset();
  }
  set(opts = {}) {
    Object.assign(this.o, opts); const o = this.o;
    this.frameLen = Math.max(1, Math.round(o.frameMs * this.rate / 1000)); this.frameMs = this.frameLen * 1000 / this.rate;
    const a = tau => 1 - Math.exp(-this.frameMs / tau);
    this.aFall = a(o.fallMs); this.aRise = a(o.riseMs); this.aSpeech = a(o.speechTauMs);
    if (!this.hp || this.hpHz !== o.hpHz || this.lpHz !== o.lpHz) { this.hp = new Biquad('hp', o.hpHz, this.rate); this.lp = new Biquad('lp', o.lpHz, this.rate); this.hpHz = o.hpHz; this.lpHz = o.lpHz; }
  }
  reset() { this.acc = 0; this.k = 0; this.floorDb = null; this.speechDb = null; this.frameDb = null; this.frames = 0; this.frozenFrames = 0; this.frozen = false; }
  /** One 16 kHz sample. `this.voiced` (set by the caller from the gate state) is read when a frame completes. */
  push(x) {
    const y = this.lp.run(this.hp.run(x)); this.acc += y * y;
    if (++this.k < this.frameLen) return;
    const E = 10 * Math.log10(this.acc / this.k + 1e-12); this.acc = 0; this.k = 0; this.frames++; this.frameDb = E;
    const o = this.o, clampF = v => Math.max(o.floorMinDb, Math.min(o.floorMaxDb, v));
    if (this.floorDb === null) this.floorDb = clampF(E);          // first frame initialises the floor (audio already in progress reads as background)
    this.frozen = !!this.voiced;
    if (this.frozen) {
      this.frozenFrames++;
      if (E > this.floorDb) this.speechDb = this.speechDb === null ? E : this.speechDb + this.aSpeech * (E - this.speechDb);
    } else this.floorDb = clampF(this.floorDb + (E < this.floorDb ? this.aFall : this.aRise) * (E - this.floorDb));
  }
  /** Threshold shift (probability units) implied by the current floor and talker level; 0 until a floor exists. */
  shift() {
    if (this.floorDb === null) return 0; const o = this.o;
    const up = o.maxRaise * clamp01((this.floorDb - o.noiseRefDb) / o.noiseSpanDb);
    const down = this.speechDb === null ? 0 : o.maxLower * clamp01((o.speechRefDb - this.speechDb) / o.speechSpanDb);
    return up - down;
  }
  /** Effective threshold for a base threshold, clamped to [minThreshold, maxThreshold] (but never moved past the bounds the base itself sits outside). */
  threshold(base) { const o = this.o; return Math.max(Math.min(o.minThreshold, base), Math.min(Math.max(o.maxThreshold, base), base + this.shift())); }
  report() { return {floorDb: this.floorDb, speechDb: this.speechDb, frameDb: this.frameDb, shift: this.shift(), frozen: this.frozen, frames: this.frames, frozenFrames: this.frozenFrames}; }
}
