import test from 'node:test';
import assert from 'node:assert/strict';
import {AV_WINDOW, DelayStat, avSkew, matchExtraDelay} from './av-sync.mjs';

test('avSkew: sign convention and the +45 / -125 ms window', () => {
  assert.deepEqual(AV_WINDOW, {audioAheadMs: 45, audioBehindMs: 125});
  assert.equal(avSkew({audioMs: 30, videoMs: 70}).skewMs, 40);             // audio 40 ms ahead of the picture
  assert.equal(avSkew({audioMs: 30, videoMs: 70}).status, 'in-sync');
  assert.equal(avSkew({audioMs: 30, videoMs: 76}).status, 'audio-early');  // 46 ms ahead
  assert.equal(avSkew({audioMs: 30, videoMs: 75}).status, 'in-sync');      // 45 is inside
  assert.equal(avSkew({audioMs: 200, videoMs: 74}).status, 'audio-late');  // 126 ms behind
  assert.equal(avSkew({audioMs: 200, videoMs: 75}).status, 'in-sync');     // 125 is inside
  assert.equal(avSkew({audioMs: null, videoMs: 5}).status, 'unknown');
});

test('DelayStat: rolling window, ignores non-finite, keeps the basis label', () => {
  const s = new DelayStat(3); assert.equal(s.summary().last, null);
  for (const v of [10, 20, 30, 40]) s.push(v, 'captureTime'); s.push(NaN); s.push(undefined);
  const r = s.summary(); assert.equal(r.n, 4); assert.equal(r.last, 40); assert.equal(r.mean, 30); assert.equal(r.min, 20); assert.equal(r.max, 40); assert.equal(s.basis, 'captureTime');
});

test('matchExtraDelay: engages only past the window edge, aims 30 ms inside it, hysteresis, release, cap', () => {
  const m = (a, v, c = 0, o) => matchExtraDelay({audioBaseMs: a, videoMs: v, currentExtraMs: c}, o);
  assert.equal(m(30, 70).extraMs, 0);                                // skew 40: inside the window, no extra delay (keeps latency low)
  assert.equal(m(30, 75).extraMs, 0);                                // exactly on the edge: not past it
  const r = m(30, 130); assert.equal(r.extraMs, 70); assert.ok(r.changed);    // skew 100 -> extra 70 -> skew 30
  assert.equal(m(30, 130, 70).changed, false);                       // steady
  assert.equal(m(30, 134, 70).changed, false);                       // 4 ms change: below the 8 ms step
  assert.equal(m(30, 150, 70).extraMs, 90);                          // video got slower: follow
  assert.equal(m(30, 55, 70).extraMs, 0);                            // skew 25 <= 30: release
  assert.equal(m(30, 62, 20).extraMs, 2, 'skew 32: shrink the extra to 2 ms (an 18 ms change is above the step)');
  assert.equal(m(30, 62, 6).extraMs, 6, 'a 4 ms correction is below the step and ignored');
  assert.equal(m(30, 5000).extraMs, 250);                            // cap
  const late = m(200, 100, 0); assert.equal(late.extraMs, 0); assert.equal(late.changed, false);   // video is faster: report only
  assert.match(m(200, 100, 40).reason, /faster track|report only|releasing/);
  assert.equal(matchExtraDelay({audioBaseMs: 10, videoMs: null, currentExtraMs: 12}).extraMs, 12);
});

test('matchExtraDelay closes the loop: fed the rolling MEAN of a jittery video delay, the extra settles inside the window and does not chatter', () => {
  let extra = 0, changes = 0, seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; const st = new DelayStat(30);
  for (let i = 0; i < 400; i++) {
    const frame = 140 + (rnd() - 0.5) * 24; st.push(frame);          // 128..152 ms per frame, +-12 ms jitter
    const video = st.summary().mean;
    const r = matchExtraDelay({audioBaseMs: 30, videoMs: video, currentExtraMs: extra});
    if (r.changed) { changes++; extra = r.extraMs; }
    if (i > 5) assert.equal(avSkew({audioMs: 30 + extra, videoMs: video}).withinWindow, true);
  }
  assert.ok(changes <= 4, `changes ${changes}`);
});
