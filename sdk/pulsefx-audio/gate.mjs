// Voice-activity gate decision logic (silero-vad.md section 2.1 and 6): per 32 ms chunk, enter speech at
// p >= threshold, stay while p >= negativeThreshold (threshold - 0.15, floor 0.01), leave after hangoverMs below it.
// Fails open: a missing/failed probability (null, NaN) counts as speech, so the gate stays open. Never closes on error.
// wantModel() is the mixer/gate flag only: with an NS model the pipeline always infers; the VAD does not skip hops.
import {ADAPTIVE_DEFAULTS} from './adaptive.mjs';
export const VAD_DEFAULTS = Object.freeze({
  enabled: false, threshold: 0.5, negativeThreshold: null, hangoverMs: 200, preRollMs: 64, crossfadeMs: 16,
  lookaheadMs: 0, mode: 'passthrough', attenuateDb: -12,
  // gateMode 'fixed' (default): the logic above. 'adaptive': upstream-style decision layer (minSpeechMs / minSilenceMs / speechPadMs, below,
  // after the design of silero-vad utils_vad.py as described by go-mediatoolkit) plus a threshold that follows the noise floor and talker level (adaptive.mjs).
  gateMode: 'fixed', minSpeechMs: 0, minSilenceMs: 100, speechPadMs: 30, adaptive: ADAPTIVE_DEFAULTS,
});
/** What the gate does with non-speech (`mode`): with an NS model, pass or attenuate the *denoised* output, or leave the gate open (suppress-always). Without an NS model, passthrough is the dry input. */
export const VAD_MODES = Object.freeze(['passthrough', 'attenuate', 'suppress-always']);
/** How speech is decided (`gateMode`): the fixed threshold, or the adaptive threshold (ours; see adaptive.mjs). */
export const VAD_GATE_MODES = Object.freeze(['fixed', 'adaptive']);

export class VadGate {
  constructor(opts = {}, chunkMs = 32) {
    this.chunkMs = chunkMs; this.set(opts);
    this.state = 'nonspeech'; this.below = 0; this.onsets = 0; this.errors = 0; this.lastP = null; this.lastTransition = null;
    this.chunks = 0; this.speechChunks = 0; this.decided = false; this.run = 0;   // until the first decision the gate is open (fail open)
  }
  set(opts) {
    const adaptive = {...ADAPTIVE_DEFAULTS, ...(this.opts?.adaptive), ...(opts.adaptive)};
    this.opts = {...VAD_DEFAULTS, ...this.opts, ...opts, adaptive};
    if (!VAD_MODES.includes(this.opts.mode)) throw new TypeError(`vad.mode must be one of ${VAD_MODES.join(', ')}`);
    if (!VAD_GATE_MODES.includes(this.opts.gateMode)) throw new TypeError(`vad.gateMode must be one of ${VAD_GATE_MODES.join(', ')}`);
    const neg = this.opts.negativeThreshold ?? this.opts.threshold - 0.15;
    this.neg = Math.max(0.01, neg);
    this.gap = this.opts.threshold - this.neg;              // hysteresis kept when the adaptive threshold moves
    this.thrEff = this.opts.threshold; this.negEff = this.neg;
  }
  get adaptive() { return this.opts.gateMode === 'adaptive'; }
  /** Extra pre-roll the pipeline should replay so the model is warm when a delayed (minSpeech) or padded start is confirmed. */
  preRollMs() { return this.opts.preRollMs + (this.adaptive ? this.opts.minSpeechMs + this.opts.speechPadMs : 0); }
  /** Feed one chunk probability; returns {state, changed, type?} */
  update(p, captureIndex = 0, shift = 0) {
    this.chunks++; this.decided = true;
    let ok = typeof p === 'number' && Number.isFinite(p);
    if (!ok) { this.errors++; p = 1; }       // fail open
    this.lastP = ok ? p : null;
    const prev = this.state; let type = null;
    if (this.adaptive) type = this._adaptiveStep(p, shift);
    else if (this.state === 'nonspeech') {
      if (p >= this.opts.threshold) { this.state = 'speech'; this.below = 0; this.onsets++; type = 'start'; }
    } else {
      if (p >= this.neg) this.below = 0;
      else { this.below += this.chunkMs; if (this.below >= this.opts.hangoverMs) { this.state = 'nonspeech'; type = 'end'; } }
    }
    if (this.state === 'speech') this.speechChunks++;
    if (type) this.lastTransition = {type, captureIndex};
    return {state: this.state, changed: prev !== this.state, type, failed: !ok};
  }
  /** Decision layer after utils_vad.py: p >= thr counts toward minSpeech (p < neg cancels it); once speaking only p < neg starts the silence countdown
   *  (p >= thr cancels it, values in between leave it running); minSilence below neg ends the speech, kept open speechPad longer. thr follows `shift`. */
  _adaptiveStep(p, shift) {
    const o = this.opts, lo = Math.min(o.adaptive.minThreshold, o.threshold), hi = Math.max(o.adaptive.maxThreshold, o.threshold);
    const thr = Math.max(lo, Math.min(hi, o.threshold + shift)), neg = Math.max(0.01, thr - this.gap); this.thrEff = thr; this.negEff = neg;
    if (this.state === 'nonspeech') {
      if (p >= thr) { this.run += this.chunkMs; if (this.run >= o.minSpeechMs) { this.state = 'speech'; this.run = 0; this.below = 0; this.onsets++; return 'start'; } }
      else if (p < neg) this.run = 0;
      return null;
    }
    if (p >= thr) this.below = 0;
    else if (p < neg) { this.below += this.chunkMs; if (this.below >= o.minSilenceMs + o.speechPadMs) { this.state = 'nonspeech'; this.run = 0; return 'end'; } }
    else if (this.below > 0) this.below += this.chunkMs;       // between the thresholds: the countdown that already started keeps running
    return null;
  }
  /** Is the gate open? (used by the mixer; the NS model itself always runs when enabled and not in standby.) */
  wantModel() { return !this.opts.enabled || this.opts.mode === 'suppress-always' || !this.decided || this.state === 'speech'; }
  reset() { this.state = 'nonspeech'; this.below = 0; this.run = 0; this.decided = false; }
}
