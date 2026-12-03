// Adaptive jitter-buffer controller (pure logic, no audio APIs, so it is unit-tested in node and imported by the worklet).
//
// What the buffer is: the AudioWorklet posts each 128-sample quantum to the worker and plays the processed output of
// stream index n - B at output time n. B (samples at 48 kHz) is the slack that absorbs the worker's turnaround.
// "headroom" for a quantum = how many samples of processed audio the worklet already had beyond what it needed:
//     headroom = recvEnd - (n0 + len - B)       (<0 : the quantum was late; the worklet failed open for -headroom samples)
// With on-time replies headroom ~= B - len (len = 128 = 2.67 ms), and each missed quantum lowers it by 128.
//
// Policy (all numbers are design choices, not measurements; override them through the options):
//   grow   as soon as headroom < lowWater (late or nearly late): add enough to cover the deficit plus lowWater, rounded up to
//          `step`, at least one step. Growth is immediate; a late quantum is audible (fail-open plays delayed dry audio).
//   shrink by half of the surplus (at least one `step`, at most `maxShrink`), only when the minimum headroom over the last
//          `memoryMs` (20 s = ten clean windows of `minIntervalMs`; evidence is carried across size changes) stayed >= shrinkHeadroom.
//          So a spike that returns every <20 s keeps the buffer big enough for it. shrinkHeadroom (96) is larger than step + lowWater (64), so after
//          a shrink the buffer is still above the grow threshold: that gap is the hysteresis. With a perfectly prompt worker
//          (headroom = B - 128) B settles at 192 (4.0 ms); real jitter raises it.
//   floor  after a growth the size that was needed is kept as a floor for `holdoffMs` (30 s), so a spike that comes back every
//          few seconds (a VAD onset replaying its pre-roll, a GC pause) is not met again with the buffer it just beat. The hold-off
//          doubles for every further growth EVENT (> 1 s after the previous growth, so one long stall counts once) that happens
//          while it is still running, up to `maxBackoff`x, and halves after a quiet stretch of 4 hold-offs: a flaky worker
//          converges upward instead of oscillating, a one-off stall is given back after the hold-off (at most `maxShrink` per
//          2 s, so from the 50 ms cap that takes about 20 s).
export const JITTER_DEFAULTS = Object.freeze({
  adaptive: true,
  initial: 256,        // 5.33 ms: one render quantum (128) of slack above a worker that answers within one quantum
  min: 192,            // 4 ms hard floor (128 + 64). A shrink also needs headroom >= shrinkHeadroom, so a prompt worker settles at 192
  max: 2400,           // 50 ms
  step: 32,            // 0.67 ms
  maxShrink: 256,      // 5.3 ms per shrink, so coming back from a stall takes seconds, not minutes
  lowWater: 32,
  shrinkHeadroom: 96,
  minIntervalMs: 2000,
  memoryMs: 20000,
  holdoffMs: 30000,
  maxBackoff: 4,
  sampleRate: 48000,
});

export class AdaptiveBuffer {
  constructor(opts = {}) {
    this.o = {...JITTER_DEFAULTS, ...opts};
    const o = this.o;
    if (o.min > o.max || o.initial < o.min || o.initial > o.max) throw new RangeError('jitter: need min <= initial <= max');
    if (o.shrinkHeadroom < o.step + o.lowWater) throw new RangeError('jitter: shrinkHeadroom must be >= step + lowWater (hysteresis gap)');
    this.B = o.initial;
    this.grows = 0; this.shrinks = 0; this.lateQuanta = 0; this.lateSamples = 0;
    this.lastChangeN = 0; this.winStart = 0; this.lastGrowN = -Infinity; this.lastDecayN = -Infinity; this.floor = 0; this.hist = []; this.backoff = 1; this.windowMin = Infinity; this.lastChange = null;
    this.pendingDeficit = 0; this.headroomMin = Infinity; this.n = 0;
  }
  get ms() { return this.B / this.o.sampleRate * 1000; }
  _set(n, B, kind, headroom) {
    const from = this.B; this.B = B; for (let i = 0; i < this.hist.length; i++) this.hist[i] += B - from;   // headroom moves 1:1 with B, so the evidence stays valid this.lastChangeN = n; this.winStart = n; this.windowMin = Infinity; this.pendingDeficit = 0;
    this.lastChange = {kind, fromSamples: from, toSamples: B, atSample: n, headroom};
    return B;
  }
  /** Call once per quantum. n = sample index at the END of the quantum, headroom as defined above (in samples),
   *  locked = a delay ramp is still running (the decision is deferred, deficits are remembered).
   *  Returns the new B (== this.B when unchanged). */
  observe(n, headroom, locked = false) {
    const o = this.o; this.n = n;
    if (headroom < this.headroomMin) this.headroomMin = headroom;
    if (headroom < 0) { this.lateQuanta++; this.lateSamples += -headroom; }
    if (!o.adaptive) return this.B;
    if (headroom < this.windowMin) this.windowMin = headroom;
    const ms = x => x / o.sampleRate * 1000;
    if (headroom < o.lowWater) {
      this.pendingDeficit = Math.max(this.pendingDeficit, o.lowWater - headroom);
      if (!locked && this.B < o.max) {
        const add = Math.max(o.step, Math.ceil(this.pendingDeficit / o.step) * o.step);
        // backoff: another growth while the hold-off of the previous one still runs doubles the next hold-off
        const gap = n - this.lastGrowN; if (gap > o.sampleRate && gap < ms2s(o.holdoffMs * this.backoff, o.sampleRate)) this.backoff = Math.min(o.maxBackoff, this.backoff * 2);
        this.lastGrowN = n; this.grows++;
        this.floor = Math.min(o.max, this.B + add);
        return this._set(n, this.floor, 'grow', headroom);
      }
      return this.B;
    }
    // stable: decay the back-off after a quiet stretch of 4 hold-offs
    if (this.backoff > 1 && n - Math.max(this.lastGrowN, this.lastDecayN) > ms2s(4 * o.holdoffMs * this.backoff, o.sampleRate)) { this.backoff = Math.max(1, this.backoff / 2); this.lastDecayN = n; }
    // tumbling windows of minIntervalMs: a window counts only if it started after the last change (so it saw the current B only)
    if (n - this.winStart >= ms2s(o.minIntervalMs, o.sampleRate)) {
      const clean = this.winStart >= this.lastChangeN, wmin = this.windowMin;
      this.winStart = n; this.windowMin = Infinity;
      if (clean) { this.hist.push(wmin); const keep = Math.max(1, Math.round(o.memoryMs / o.minIntervalMs)); while (this.hist.length > keep) this.hist.shift(); }
      const keep = Math.max(1, Math.round(o.memoryMs / o.minIntervalMs)), mem = this.hist.length >= keep ? Math.min(...this.hist) : -Infinity;
      const held = n - this.lastGrowN < ms2s(o.holdoffMs * this.backoff, o.sampleRate);
      const lo = Math.max(o.min, held ? this.floor : 0);
      if (clean && !locked && this.B > lo && mem >= o.shrinkHeadroom) {
        const cut = Math.min(o.maxShrink, Math.max(o.step, Math.floor((mem - o.shrinkHeadroom) / 2 / o.step) * o.step));
        this.shrinks++; return this._set(n, Math.max(lo, this.B - cut), 'shrink', mem);
      }
    }
    return this.B;
  }
  /** min headroom seen since the last call (for the periodic report), then reset */
  takeHeadroomMin() { const v = this.headroomMin; this.headroomMin = Infinity; return Number.isFinite(v) ? v : null; }
  snapshot() {
    return {adaptive: this.o.adaptive, samples: this.B, ms: this.ms, minMs: this.o.min / 48, maxMs: this.o.max / 48, grows: this.grows, shrinks: this.shrinks,
      lateQuanta: this.lateQuanta, lateSamples: this.lateSamples, backoff: this.backoff, floorSamples: this.floor, lastChange: this.lastChange};
  }
}
const ms2s = (ms, sr) => ms * sr / 1000;
