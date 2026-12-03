// Adaptive VAD gate (gateMode 'adaptive'): node --test pulsefx-audio/adaptive.test.mjs
// The decision layer follows the documented behaviour of silero-vad utils_vad.py (as described by go-mediatoolkit's vad README, MIT);
// the floor tracker follows that README's Energy engine design; the threshold mapping is our own (design numbers, not measurements).
import test from 'node:test';
import assert from 'node:assert/strict';
import {VadGate, VAD_GATE_MODES, VAD_DEFAULTS} from './gate.mjs';
import {AdaptiveThreshold, ADAPTIVE_DEFAULTS} from './adaptive.mjs';
import {AudioPipeline} from './pipeline.mjs';
import {IdentityEngine} from './engines.mjs';
import * as sdk from './index.mjs';

const tone = (n, f, a, fs = 16000, ph = 0) => Float32Array.from({length: n}, (_, i) => a * Math.sin(2 * Math.PI * f * i / fs + ph));
const feed = (t, x, voiced = false) => { t.voiced = voiced; for (const s of x) t.push(s); };
const db = a => 20 * Math.log10(a);
const A = {gateMode: 'adaptive'};

test('gateMode is exposed by the SDK; fixed stays the default and the fixed logic is untouched', () => {
  assert.deepEqual([...VAD_GATE_MODES], ['fixed', 'adaptive']); assert.deepEqual([...sdk.VAD_GATE_MODES], ['fixed', 'adaptive']); assert.ok(sdk.ADAPTIVE_DEFAULTS && sdk.VAD_MODES.length === 3);
  assert.equal(VAD_DEFAULTS.gateMode, 'fixed'); assert.equal(new VadGate().opts.gateMode, 'fixed');
  assert.throws(() => new VadGate({gateMode: 'nope'}), /gateMode/);
  const g = new VadGate({}, 32); for (const p of [0.9, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2]) g.update(p, 0, +0.3);   // a shift is ignored in fixed mode
  assert.equal(g.state, 'nonspeech'); assert.equal(g.thrEff, 0.5);                                              // 200 ms hangover = 7 chunks below 0.35, same as before
  const h = new VadGate({}, 32); h.update(0.9); for (let i = 0; i < 6; i++) h.update(0.2); assert.equal(h.state, 'speech'); h.update(0.2); assert.equal(h.state, 'nonspeech');
});

test('decision layer: neg = threshold-0.15 (floor 0.01), minSpeech delays the start and a dip cancels it, minSilence + speechPad end it, in-between values hold', () => {
  const g = new VadGate({...A, minSpeechMs: 96, minSilenceMs: 100, speechPadMs: 30}, 32);
  assert.ok(Math.abs(g.neg - 0.35) < 1e-9); assert.equal(new VadGate({threshold: 0.1}).neg, 0.01);
  const st = ps => ps.map(p => g.update(p).state[0]).join('');
  assert.equal(st([0.9, 0.9, 0.9]), 'nns');                     // 3 chunks x 32 ms = 96 ms = minSpeech: start on the third
  g.reset(); assert.equal(st([0.9, 0.9, 0.1, 0.9, 0.9, 0.9]), 'nnnnns');   // below neg cancels the pending start
  g.reset(); assert.equal(st([0.9, 0.9, 0.4, 0.9, 0.9]), 'nnnss');          // between neg and thr leaves it pending (the 4th chunk reaches 96 ms)
  // end: 100 ms + 30 ms pad = 5 chunks of 32 ms (160 >= 130; 128 < 130)
  const e = new VadGate({...A, minSpeechMs: 0, minSilenceMs: 100, speechPadMs: 30}, 32);
  e.update(0.9); assert.equal(e.state, 'speech');
  for (let i = 0; i < 4; i++) e.update(0.1); assert.equal(e.state, 'speech'); e.update(0.1); assert.equal(e.state, 'nonspeech');
  // a value at or above the threshold restarts the countdown; one between the thresholds does not
  const f = new VadGate({...A, minSilenceMs: 100, speechPadMs: 0}, 32); f.update(0.9);
  f.update(0.1); f.update(0.1); f.update(0.9); f.update(0.1); f.update(0.1); f.update(0.1); assert.equal(f.state, 'speech'); f.update(0.1); assert.equal(f.state, 'nonspeech');
  const h = new VadGate({...A, minSilenceMs: 100, speechPadMs: 0}, 32); h.update(0.9); h.update(0.1); h.update(0.4); h.update(0.4); h.update(0.1); h.update(0.1); assert.equal(h.state, 'nonspeech', 'countdown kept running through 0.4');
  // live-settable and fail-open on a failed probability
  const l = new VadGate({...A, minSpeechMs: 0}, 32); l.set({minSpeechMs: 64}); assert.equal(l.update(0.9).state, 'nonspeech'); assert.equal(l.update(0.9).state, 'speech');
  const o = new VadGate({...A}, 32); o.update(null); assert.equal(o.state, 'speech'); assert.equal(o.errors, 1);
});

test('adaptive threshold shift is applied with the hysteresis gap kept, and clamped', () => {
  const g = new VadGate({...A, threshold: 0.5, negativeThreshold: 0.35}, 32);
  g.update(0.1, 0, 0.2); assert.ok(Math.abs(g.thrEff - 0.7) < 1e-9 && Math.abs(g.negEff - 0.55) < 1e-9);
  g.update(0.1, 0, 5); assert.equal(g.thrEff, ADAPTIVE_DEFAULTS.maxThreshold); g.update(0.1, 0, -5); assert.equal(g.thrEff, ADAPTIVE_DEFAULTS.minThreshold);
  const s = new VadGate({...A, threshold: 0.5}, 32); s.update(0.6, 0, 0.2); assert.equal(s.state, 'nonspeech', '0.6 < raised threshold 0.7'); s.update(0.75, 0, 0.2); assert.equal(s.state, 'speech');
  const q = new VadGate({...A, threshold: 0.5}, 32); q.update(0.4, 0, -0.1); assert.equal(q.state, 'speech', '0.4 >= lowered threshold 0.4');
  assert.deepEqual(new VadGate({...A, adaptive: {maxRaise: 0.1}}).opts.adaptive.maxRaise, 0.1); assert.equal(new VadGate({...A, adaptive: {maxRaise: 0.1}}).opts.adaptive.hpHz, 200, 'partial adaptive options merge');
});

test('noise floor: band-limited 200 Hz-4 kHz energy in dBFS, initialised from the first frame, in-band level read within 0.5 dB, hum and 7 kHz rejected', () => {
  const lvl = (f, a) => { const t = new AdaptiveThreshold(); feed(t, tone(16000, f, a)); return t.frameDb; };   // last 10 ms frame energy (the floor itself needs seconds to settle)
  const want = db(0.1) - 3.0103;                                  // mean-square of a sine of amplitude 0.1, in dBFS
  assert.ok(Math.abs(lvl(1000, 0.1) - want) < 0.5, `1 kHz ${lvl(1000, 0.1)} vs ${want}`);
  const bw = f => 10 * Math.log10(1 / ((1 + (200 / f) ** 4) * (1 + (f / 4000) ** 8)));          // analytic 2nd-order Butterworth HP 200 Hz x LP 4 kHz power gain
  for (const f of [200, 300, 3500, 4000]) assert.ok(Math.abs(lvl(f, 0.1) - (want + bw(f))) < 0.4, `${f} Hz: ${lvl(f, 0.1)} vs ${want + bw(f)}`);   // edges are -3 dB corners
  assert.ok(lvl(50, 0.1) < want - 20, '50 Hz hum is rejected'); assert.ok(lvl(7000, 0.1) < want - 20, '7 kHz is rejected');
  const t = new AdaptiveThreshold(); assert.equal(t.floorDb, null); assert.equal(t.shift(), 0); feed(t, tone(160, 1000, 0.1)); assert.ok(t.floorDb < 0 && t.floorDb > -90, 'one frame sets the floor');
  const z = new AdaptiveThreshold(); feed(z, new Float32Array(16000)); assert.equal(z.floorDb, ADAPTIVE_DEFAULTS.floorMinDb, 'silence clamps at -90 dBFS');
});

test('noise floor: falls with a 200 ms time constant, rises with 4 s, frozen while voiced; the talker level is tracked only while voiced', () => {
  const t = new AdaptiveThreshold(); feed(t, tone(16000 * 2, 1000, 0.1));
  const f0 = t.floorDb, quiet = db(0.01) - 3.0103;
  feed(t, tone(16000 * 0.2, 1000, 0.01));                           // 200 ms below: a bit more than 63% of the way down (frames are discrete)
  const frac = (f0 - t.floorDb) / (f0 - quiet); assert.ok(Math.abs(frac - (1 - Math.exp(-1))) < 0.06, `fall fraction ${frac}`);
  feed(t, tone(16000 * 2, 1000, 0.01)); assert.ok(Math.abs(t.floorDb - quiet) < 0.8, 'settles at the new level');
  const f1 = t.floorDb;
  feed(t, tone(16000 * 4, 1000, 0.1)); const rise = (t.floorDb - f1) / (f0 - f1); assert.ok(Math.abs(rise - (1 - Math.exp(-1))) < 0.06, `rise fraction after 4 s ${rise}`);
  const fr = t.floorDb; feed(t, tone(16000 * 3, 1000, 0.5), true);   // voiced: floor frozen, talker level follows
  assert.equal(t.floorDb, fr); assert.ok(t.frozen && t.frozenFrames > 250); assert.ok(Math.abs(t.speechDb - (db(0.5) - 3.0103)) < 3, `speech level ${t.speechDb}`);
  const sp = t.speechDb; feed(t, tone(16000, 1000, 0.5), false); assert.equal(t.speechDb, sp, 'not updated when not voiced');
  assert.ok(t.report().frames === t.frames);
});

test('threshold shift: up in steady noise, down for quiet talkers, zero in a quiet room with a normal talker; threshold() is clamped', () => {
  const o = ADAPTIVE_DEFAULTS, t = new AdaptiveThreshold();
  t.floorDb = -70; t.speechDb = -20; assert.equal(t.shift(), 0);
  t.floorDb = -30; assert.ok(Math.abs(t.shift() - o.maxRaise) < 1e-9, 'noisy room at the span end');
  t.floorDb = -45; t.speechDb = -20; assert.ok(Math.abs(t.shift() - o.maxRaise * 0.5) < 1e-9);
  t.floorDb = -70; t.speechDb = -60; assert.ok(Math.abs(t.shift() + o.maxLower) < 1e-9, 'quiet talker');
  t.speechDb = null; assert.equal(t.shift(), 0);
  t.floorDb = -10; assert.ok(t.threshold(0.5) <= o.maxThreshold && Math.abs(t.threshold(0.5) - 0.75) < 1e-9); t.floorDb = -70; t.speechDb = -90; assert.ok(t.threshold(0.2) >= 0.05 && t.threshold(0.3) >= o.minThreshold);
  t.set({maxRaise: 0.1}); t.floorDb = -30; t.speechDb = -20; assert.ok(Math.abs(t.shift() - 0.1) < 1e-9, 'live-settable');
});

class StepVad {
  constructor(thr) { this.chunk = 512; this.chunkMs = 32; this.def = {id: 'fake'}; this.thr = thr; }
  run(c) { let e = 0; for (const x of c) e += x * x; return Math.sqrt(e / c.length) > this.thr ? 0.9 : 0.05; }
  reset() {}
}
const noise = (n, a, seed = 1) => { let s = seed; return Float32Array.from({length: n}, () => { s = (s * 1664525 + 1013904223) >>> 0; return a * ((s / 2 ** 32) * 2 - 1); }); };
const mk = opts => new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vad: new StepVad(0.05), vadOptions: {enabled: true, ...opts}});
const runBlocks = (p, x) => { const y = new Float32Array(x.length); for (let o = 0; o < x.length; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128)); return y; };

test('pipeline: adaptive mode reports the floor, effective threshold and gate mode; fixed mode reports none and costs nothing', () => {
  const x = new Float32Array(48000 * 4); x.set(noise(48000 * 4, 0.02), 0);
  const a = mk({gateMode: 'adaptive'}); runBlocks(a, x);
  const v = a.stats().vad; assert.equal(v.gateMode, 'adaptive'); assert.ok(v.adaptive.frames > 350, `${v.adaptive.frames} frames`); assert.ok(v.adaptive.floorDb < -20 && v.adaptive.floorDb > -50);
  assert.ok(v.adaptive.threshold >= 0.2 && v.adaptive.threshold <= 0.85 && v.adaptive.baseThreshold === 0.5);
  const f = mk({}); runBlocks(f, x); assert.equal(f.stats().vad.gateMode, 'fixed'); assert.equal(f.stats().vad.adaptive, null); assert.equal(f.adapt.frames, 0);
  // switching live: settings changed through set(), floor restarts when adaptive is switched on
  f.set({vad: {gateMode: 'adaptive'}}); runBlocks(f, x.subarray(0, 48000)); assert.ok(f.stats().vad.adaptive.frames > 80 && f.stats().vad.adaptive.frames < 110);
  f.set({vad: {gateMode: 'fixed'}}); assert.equal(f.stats().vad.adaptive, null);
});

test('pipeline: adaptive start replays minSpeech + speechPad extra pre-roll (state warm-up only), live-settable and bounded', () => {
  const f = mk({}), a = mk({gateMode: 'adaptive', minSpeechMs: 160, speechPadMs: 30});
  assert.ok(a.lane.path.preFrames > f.lane.path.preFrames, `${a.lane.path.preFrames} > ${f.lane.path.preFrames}`);
  a.set({vad: {minSpeechMs: 0, speechPadMs: 0}}); assert.equal(a.lane.path.preFrames, f.lane.path.preFrames, 'back to the 64 ms pre-roll');
  a.set({vad: {minSpeechMs: 100000}}); assert.ok(a.lane.path.preFrames <= a.lane.path.maxPre, 'bounded by the history ring (1 s)');
  assert.equal(a.lane.path.hist.length, a.lane.path.maxPre + 1);
});

test('pipeline: a loud-noise run keeps the adaptive threshold above the fixed one and the gate still follows speech bursts', () => {
  // 3 s of steady band-limited-ish noise at ~-20 dBFS, then a 1 s burst; the fake VAD decides from chunk energy
  const sr = 48000, n = sr * 6, x = noise(n, 0.15, 7); for (let i = sr * 4; i < sr * 5; i++) x[i] += 0.6 * Math.sin(2 * Math.PI * 500 * i / sr);
  const a = mk({gateMode: 'adaptive', minSilenceMs: 100, speechPadMs: 30}); a.vad.thr = 0.3; runBlocks(a, x);
  const ev = a.drainEvents().filter(e => e.type === 'speechstart' || e.type === 'speechend'); const v = a.stats().vad;
  assert.ok(v.adaptive.shift > 0, `shift ${v.adaptive.shift} (loud steady noise raises the threshold)`);
  assert.ok(ev.some(e => e.type === 'speechstart') && ev.some(e => e.type === 'speechend'), 'the burst opens and closes the gate');
});

// ---------------- Energy VAD (pure DSP, design after go-mediatoolkit's Energy detector) and VAD aliases ----------------
import {EnergyVad, ENERGY_DEFAULTS, VadAlias} from './engines.mjs';
import {listAudioModels, normalizeManifest} from './manifest.mjs';
import fs from 'node:fs';

const frames = (v, x) => { const out = []; for (let i = 0; i + v.chunk <= x.length; i += v.chunk) out.push(v.run(x.subarray(i, i + v.chunk))); return out; };
const sum = (...a) => Float32Array.from({length: Math.max(...a.map(x => x.length))}, (_, i) => a.reduce((s, x) => s + (x[i] || 0), 0));
const cat = (...a) => { const o = new Float32Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

test('Energy VAD: 10 ms frames at 16 kHz, binary output, upstream defaults', () => {
  const v = new EnergyVad({}); assert.equal(v.chunk, 160); assert.equal(v.chunkMs, 10);
  assert.deepEqual({...ENERGY_DEFAULTS}, {hpHz: 200, lpHz: 4000, frameMs: 10, onDb: 6, offDb: 3, absFloorDb: -55, onsetMs: 30, fallMs: 200, riseMs: 4000, floorMinDb: -90, floorMaxDb: 0});
  const out = frames(v, cat(tone(16000, 1000, 0.002), tone(16000, 1000, 0.2))); assert.ok(out.every(p => p === 0 || p === 1));
  const m = listAudioModels({type: 'vad'}).find(x => x.id === 'energy-adaptive-16k'); assert.deepEqual({...m.params}, {hpHz: 200, lpHz: 4000, frameMs: 10, onDb: 6, offDb: 3, absFloorDb: -55, onsetMs: 30, fallMs: 200, riseMs: 4000});
});

test('Energy VAD: a burst 6 dB over the floor fires after the 30 ms onset debounce; quiet steps below the absolute floor do not; speech returns to 0 after the burst', () => {
  const v = new EnergyVad({}), bg = tone(16000 * 2, 1000, 0.003);                         // -52.5 dBFS background
  const out = frames(v, cat(bg, tone(16000, 1000, 0.1), bg.subarray(0, 16000)));
  const lead = out.slice(0, 200), burst = out.slice(200, 300), after = out.slice(300);
  assert.ok(lead.every(p => p === 0), 'steady background never fires');
  assert.deepEqual(burst.slice(0, 5), [0, 0, 1, 1, 1], '3 frames = 30 ms onset');                // the first two raw frames are debounced
  assert.ok(burst.slice(-5).every(p => p === 1)); assert.equal(after.slice(15).every(p => p === 0), true, 'back to 0 once energy returns near the floor');
  const q = new EnergyVad({}); assert.ok(frames(q, cat(tone(16000, 1000, 0.0003), tone(16000, 1000, 0.0015))).every(p => p === 0), 'a +14 dB step that stays under -55 dBFS fires nothing');
});

test('Energy VAD: 50 Hz hum and 10 kHz are rejected, an in-band tone at the same level fires', () => {
  const fire = (f, a = 0.01) => { const v = new EnergyVad({}); const out = frames(v, cat(new Float32Array(16000), tone(16000, f, a))); return out.slice(100).filter(Boolean).length; };
  assert.ok(fire(1000) > 90); assert.equal(fire(50), 0); assert.equal(fire(7500), 0); assert.equal(fire(7900), 0);
});

test('Energy VAD: floor falls with ~200 ms, rises with ~4 s, and is frozen while voiced; live-settable thresholds', () => {
  const v = new EnergyVad({}); frames(v, tone(16000 * 3, 1000, 0.01));
  const f0 = v.floorDb, quiet = 20 * Math.log10(0.001) - 3.01; frames(v, tone(16000 * 0.2, 1000, 0.001));
  const frac = (f0 - v.floorDb) / (f0 - quiet); assert.ok(Math.abs(frac - (1 - Math.exp(-1))) < 0.06, `fall ${frac}`);
  const w = new EnergyVad({}); frames(w, tone(16000 * 2, 1000, 0.001)); const g0 = w.floorDb;
  frames(w, tone(16000 * 0.5, 1000, 0.00105)); assert.ok(w.floorDb - g0 < 0.3, 'a rise is slow (4 s)');
  const fr = new EnergyVad({}); frames(fr, tone(16000, 1000, 0.003)); const before = fr.floorDb; frames(fr, tone(16000 * 3, 1000, 0.3)); assert.ok(fr.raw, 'voiced'); assert.ok(Math.abs(fr.floorDb - before) < 1e-9, 'frozen while raw-voiced');
  const t = new EnergyVad({}); frames(t, tone(16000, 1000, 0.003)); t.set({onDb: 40}); assert.ok(frames(t, tone(4000, 1000, 0.03)).every(p => p === 0), '+20 dB does not reach a +40 dB threshold');
  t.set({onDb: 6, onsetMs: 100}); const o = frames(t, tone(4000, 1000, 0.3)); assert.deepEqual(o.slice(0, 11), [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  t.reset(); assert.equal(t.floorDb, null);
});

test('Energy VAD in the pipeline: 10 ms chunks, hangover 200 ms in the gate, events, stats.detector; switching engine at run time keeps audio aligned', () => {
  const sr = 48000, x = new Float32Array(sr * 4); for (let i = 0; i < x.length; i++) x[i] = 0.003 * Math.sin(2 * Math.PI * 500 * i / sr) + ((i > sr && i < sr * 2) ? 0.3 * Math.sin(2 * Math.PI * 400 * i / sr) : 0);
  const v = new EnergyVad({id: 'energy-adaptive-16k'}); v.def = {id: 'energy-adaptive-16k'};
  const p = new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vad: v, vadOptions: {enabled: true, gateMode: 'fixed', hangoverMs: 200}});
  runBlocks(p, x); const s = p.stats().vad, ev = p.drainEvents();
  assert.equal(s.engine, 'energy-adaptive-16k'); assert.equal(s.chunkMs, 10); assert.equal(s.detector.kind, 'energy'); assert.ok(Number.isFinite(s.detector.floorDb));
  const st = ev.find(e => e.type === 'speechstart'), en = ev.find(e => e.type === 'speechend'); assert.ok(st && en);
  const dur = (en.captureIndex - st.captureIndex) / 48; assert.ok(dur > 1000 + 150 && dur < 1000 + 260, `speech ${dur} ms (1000 ms burst + ~200 ms hangover)`);
  const q = new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vad: new StepVad(0.05), vadOptions: {enabled: true}}), y = new Float32Array(x.length);
  for (let o = 0; o < x.length; o += 128) { if (o === sr * 2) q.setVad(v); q.process(x.subarray(o, o + 128), y.subarray(o, o + 128)); }
  assert.equal(q.stats().vad.chunkMs, 10); const A = q.latencySamples; let err = 0; for (let k = sr * 2 + 6000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A])); assert.ok(err < 1e-4);
});

test('VAD aliases: the adaptive Silero entry shares the fixed entry\'s detector; instanceOf must name another entry of the same type; manifest-driven worker and API are wired', () => {
  const calls = []; const base = {chunk: 512, chunkMs: 32, lastMs: 1.5, run: c => (calls.push('run'), 0.7), reset: () => calls.push('reset'), report: () => null, drop: () => calls.push('drop')};
  const a = new VadAlias(base, {id: 'alias'}); assert.equal(a.chunk, 512); assert.equal(a.chunkMs, 32); assert.equal(a.lastMs, 1.5); assert.equal(a.run(new Float32Array(512)), 0.7); a.reset(); a.drop(); assert.deepEqual(calls, ['run', 'reset'], 'drop of an alias keeps the base');
  assert.throws(() => normalizeManifest({models: [{id: 'a', type: 'vad', instanceOf: 'zzz'}]}), /instanceOf/);
  const n = normalizeManifest({models: [{id: 'a', type: 'vad', chunk: 512, engine: 'tract', default: true}, {id: 'b', type: 'vad', instanceOf: 'a'}]}); assert.equal(n.vads[1].chunk, 512);
  const w = fs.readFileSync(new URL('./pulsefx-audio-worker.mjs', import.meta.url), 'utf8'), ix = fs.readFileSync(new URL('./index.mjs', import.meta.url), 'utf8');
  assert.ok(/dsp-energy/.test(w) && /VadAlias/.test(w) && /instanceOf/.test(w) && /vad-engine/.test(w));
  assert.ok(/setVad\(\{enabled, engine\}/.test(ix) && /setVadEngine/.test(ix) && /models: opts => listAudioModels/.test(ix));
});
