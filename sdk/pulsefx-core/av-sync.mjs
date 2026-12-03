// A/V delay accounting. Pure functions (no DOM), shared by the page and by pulsefx-audio / pulsefx-video callers.
//
// Each SDK reports the delay IT adds to its own track:
//   audio: model algorithmic delay + resampler + jitter buffer (+ the optional match delay), from pulsefx-audio getStats()
//   video: capture -> composited output frame, measured per frame from frame timestamps (pulsefx-video getStats().delay)
// Neither includes what the SDK cannot see: camera/microphone hardware latency, the output device, the display. Those
// are the same kind of unknown on both tracks, and the browser's own estimates (AudioContext.outputLatency) are shown
// separately by the page, never silently added.
//
// skew = videoMs - audioMs. Positive: audio plays AHEAD of the picture. Negative: audio is BEHIND the picture.
// Acceptable window: audio at most 45 ms early and at most 125 ms late. These are the ITU-R BT.1359-1 detectability
// thresholds (+45 / -125 ms, "audio ahead / audio behind"); they are published perception limits, not measured here.
export const AV_WINDOW = Object.freeze({audioAheadMs: 45, audioBehindMs: 125});
export const MATCH_DEFAULTS = Object.freeze({
  keepToMs: 30,       // target skew when the match delay is engaged (15 ms inside the +45 edge) - design choice
  engageMs: 45,       // engage when the un-matched skew passes the window edge
  stepMs: 8,          // ignore corrections smaller than this (hysteresis against measurement noise)
  capMs: 250,         // never add more than this
});

/** Rolling mean/min/max/last over the last `size` values. */
export class DelayStat {
  constructor(size = 60) { this.size = size; this.v = []; this.n = 0; this.last = null; this.basis = null; }
  push(ms, basis = null) { if (!Number.isFinite(ms)) return; this.last = ms; this.n++; if (basis) this.basis = basis; this.v.push(ms); if (this.v.length > this.size) this.v.shift(); }
  summary() {
    if (!this.v.length) return {n: this.n, last: null, mean: null, min: null, max: null};
    let s = 0, lo = Infinity, hi = -Infinity; for (const x of this.v) { s += x; if (x < lo) lo = x; if (x > hi) hi = x; }
    return {n: this.n, last: this.last, mean: s / this.v.length, min: lo, max: hi};
  }
}

/** {skewMs, status, withinWindow}. audioMs / videoMs: the delay each SDK adds (null when unknown -> status 'unknown'). */
export function avSkew({audioMs, videoMs}, win = AV_WINDOW) {
  if (!Number.isFinite(audioMs) || !Number.isFinite(videoMs)) return {skewMs: null, status: 'unknown', withinWindow: null};
  const skewMs = videoMs - audioMs;
  const status = skewMs > win.audioAheadMs ? 'audio-early' : skewMs < -win.audioBehindMs ? 'audio-late' : 'in-sync';
  return {skewMs, status, withinWindow: status === 'in-sync'};
}

/** Extra audio delay (ms) that keeps the skew inside the window. audioBaseMs EXCLUDES the extra delay already applied.
 *  Only the audio track is delayed: if the video is the faster track (negative skew) the function returns the current
 *  value unchanged / 0 and `reason` says so - delaying video needs a frame queue the SDK does not have.
 *  Returns {extraMs, changed, reason}. */
export function matchExtraDelay({audioBaseMs, videoMs, currentExtraMs = 0}, opts = {}) {
  const o = {...MATCH_DEFAULTS, ...opts};
  if (!Number.isFinite(audioBaseMs) || !Number.isFinite(videoMs)) return {extraMs: currentExtraMs, changed: false, reason: 'no measurement'};
  const skewNo = videoMs - audioBaseMs;
  let want = currentExtraMs;
  if (skewNo < 0) want = 0;                                                        // audio already behind: nothing to add
  else if (currentExtraMs > 0) want = skewNo <= o.keepToMs ? 0 : skewNo - o.keepToMs;      // release / track the video delay
  else if (skewNo > o.engageMs) want = skewNo - o.keepToMs;                          // engage only past the window edge
  want = Math.min(o.capMs, Math.max(0, want));
  if (Math.abs(want - currentExtraMs) < o.stepMs && !(want === 0 && currentExtraMs > 0)) return {extraMs: currentExtraMs, changed: false, reason: want === currentExtraMs ? 'steady' : 'within hysteresis'};
  return {extraMs: want, changed: want !== currentExtraMs, reason: skewNo < 0 ? 'video is the faster track: report only' : want > currentExtraMs ? 'audio ahead of window: delaying audio' : 'releasing audio delay'};
}
