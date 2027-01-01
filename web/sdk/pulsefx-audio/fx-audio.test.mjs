// pulsefx-audio unit tests: node --test pulsefx-audio/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {FFT, Decimator3, Interpolator3, RS_DELAY, levelDb} from './dsp.mjs';
import {IdentityEngine} from './engines.mjs';
import {VadGate, VAD_DEFAULTS} from './gate.mjs';
import {AudioPipeline, minLatencySamples} from './pipeline.mjs';
import {normalizeManifest, listAudioModels} from './manifest.mjs';

const run = (p, x, q = 128) => { const y = new Float32Array(x.length); for (let o = 0; o < x.length; o += q) p.process(x.subarray(o, o + q), y.subarray(o, o + q)); return y; };
const sine = (n, f, a = 0.5) => Float32Array.from({length: n}, (_, i) => a * Math.sin(2 * Math.PI * f * i / 48000));
const faceWasm = new URL('../pulsefx-video/pulsefx_video_face.wasm', import.meta.url);
const haveFaceWasm = fs.existsSync(faceWasm);
const skipNoFaceWasm = !haveFaceWasm && 'pulsefx_video_face.wasm is not in the tree (run scripts/build-wasm.sh or scripts/fetch-release-wasm.sh)';
const tractHost = async () => (await import('./tools/node-loader.mjs')).tract();   // the audio worker's tract-host.mjs on the face wasm
const RESEARCH = process.env.PULSEFX_RESEARCH_DIR ? process.env.PULSEFX_RESEARCH_DIR.replace(/\/?$/, '/') : '';
const haveResearch = !!RESEARCH && fs.existsSync(RESEARCH + 'work/gtcrn_enh_gtcrn_simple_cpu.wav');

test('NNEF weights on disk match the manifest hashes', () => {
  const audio = JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url), 'utf8'));
  const video = JSON.parse(fs.readFileSync(new URL('../fx-inference/models.json', import.meta.url), 'utf8'));
  const check = (fileUrl, expect) => {
    if (!fs.existsSync(fileUrl)) return false;
    const hash = crypto.createHash('sha256').update(fs.readFileSync(fileUrl)).digest('hex');
    assert.equal(hash, expect, fileUrl.pathname);
    return true;
  };
  let checked = 0;
  for (const id of ['dfn3-48k', 'fastenhancer-t-48k', 'fastenhancer-b-48k', 'gtcrn-16k', 'ulunas-16k']) {
    const def = audio.models.find(entry => entry.id === id);
    def.files.forEach((file, i) => {
      if (check(new URL('../../samples/playground/weights/audio/' + file, import.meta.url), def.sha256[i])) checked++;
    });
  }
  const pp = video.models.find(entry => entry.id === 'pp-humanseg-v2');
  const ppUrl = new URL('../../samples/playground/weights/pp_humanseg_v2.nnef.tgz', import.meta.url);
  if (check(ppUrl, pp.sha256)) {
    assert.equal(fs.statSync(ppUrl).size, pp.bytes);
    checked++;
  }
  if (!checked) return;
  assert.ok(checked >= 1);
});

test('FFT: rfft matches a direct DFT and Tract Istft (rect window, hop n) inverts it', {skip: skipNoFaceWasm}, async () => {
  const n = 64, f = new FFT(n), x = Float32Array.from({length: n}, (_, i) => Math.sin(i * 0.3) + 0.2 * Math.cos(i * 1.7) + (i % 5) * 0.01);
  const X = f.rfft(x, new Float32Array(n + 2));
  for (const k of [0, 3, 17, 32]) { let re = 0, im = 0; for (let t = 0; t < n; t++) { re += x[t] * Math.cos(2 * Math.PI * k * t / n); im -= x[t] * Math.sin(2 * Math.PI * k * t / n); }
    assert.ok(Math.abs(X[2 * k] - re) < 1e-4 && Math.abs(X[2 * k + 1] - im) < 1e-4, `bin ${k}`); }
  const inv = (await tractHost()).istft({nfft: n, hop: n, window: 'rect', norm: 'none'});
  const y = inv.push(X); for (let i = 0; i < n; i++) assert.ok(Math.abs(y[i] - x[i]) < 1e-5); inv.drop();
});

test('resampler 48k->16k->48k: 1 kHz passes with 2*RS_DELAY samples delay, 10 kHz is rejected by >= 60 dB', () => {
  const dec = new Decimator3(), up = new Interpolator3(), x = sine(48000, 1000), y = new Float32Array(48000); let j = 0;
  for (let i = 0; i < x.length; i++) { const d = dec.push(x[i]); if (!Number.isNaN(d)) { up.push(d, y, j); j += 3; } }
  let err = 0; for (let i = 4000; i < 47000; i++) err = Math.max(err, Math.abs(y[i] - x[i - 2 * RS_DELAY])); assert.ok(err < 2e-3, `err ${err}`);
  const d2 = new Decimator3(), hi = sine(48000, 10000); const out = []; for (const v of hi) { const d = d2.push(v); if (!Number.isNaN(d)) out.push(d); }
  const lv = levelDb(Float32Array.from(out.slice(1000))), lin = levelDb(hi);
  assert.ok(lin.rmsDb - lv.rmsDb >= 60, `rejection ${lin.rmsDb - lv.rmsDb} dB`);
});

for (const [rate, N, H] of [[48000, 1024, 512], [16000, 512, 256], [16000, 512, 128]]) {
  test(`pipeline (identity ${rate / 1000} kHz N=${N} H=${H}): fixed latency, sample-aligned, no missing wet at the minimum latency`, () => {
    const p = new AudioPipeline({engine: new IdentityEngine({rate, N, H}), vadOptions: {enabled: false}});
    assert.equal(p.latencySamples, minLatencySamples({rate, N, H}));
    const x = sine(48000, 440); const y = run(p, x); const A = p.latencySamples;
    let err = 0; for (let k = A + 4000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A]));
    assert.ok(err < 1e-4, `err ${err}`); assert.equal(p.missingWet, 0); assert.equal(p.g, 1);
  });
}

test('pipeline: the minimum latency is tight (one sample less under-runs) and a too-small fixed latency throws', () => {
  const p = new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vadOptions: {enabled: false}});
  assert.equal(p.latencySamples, 1023); p.lane.A -= 1; run(p, sine(24000, 300));
  assert.ok(p.missingWet > 0, 'expected missing wet at A-1');
  assert.throws(() => new AudioPipeline({engine: new IdentityEngine(), latencySamples: 100}), RangeError);
});

test('VadGate: hysteresis, 200 ms hangover (7 chunks of 32 ms), fails open on a missing probability', () => {
  const g = new VadGate();
  assert.equal(g.update(0.4).state, 'nonspeech');
  assert.equal(g.update(0.6).type, 'start');
  assert.equal(g.update(0.36).state, 'speech');            // above negative threshold 0.35
  for (let i = 0; i < 6; i++) assert.equal(g.update(0.1).state, 'speech', `chunk ${i}`);
  assert.equal(g.update(0.1).type, 'end');                  // 7 * 32 = 224 ms >= 200
  const r = g.update(NaN); assert.equal(r.state, 'speech'); assert.ok(r.failed); assert.equal(g.errors, 1);
  assert.throws(() => g.set({mode: 'nope'}), TypeError);
  assert.equal(VAD_DEFAULTS.enabled, false); assert.equal(VAD_DEFAULTS.preRollMs, 64); assert.equal(VAD_DEFAULTS.crossfadeMs, 16); assert.equal(VAD_DEFAULTS.hangoverMs, 200);
});

class ScriptVad { constructor(fn) { this.fn = fn; this.i = 0; this.lastMs = 0; } run() { return this.fn(this.i++); } reset() {} drop() {} }
class CountingEngine extends IdentityEngine { constructor(o) { super(o); this.calls = 0; this.clears = 0; } process(f) { this.calls++; return super.process(f); } clearState() { this.clears++; } }

test('gate: with an NS model, every hop is inferred (VAD does not skip); passthrough of identity stays sample-exact; state is never reset', () => {
  // speech for chunks 10..29 (0.32 s .. 0.96 s), else silence-ish
  const e = new CountingEngine({rate: 48000, N: 1024, H: 512});
  const vad = new ScriptVad(i => (i >= 10 && i < 30 ? 0.9 : 0.05));
  const p = new AudioPipeline({engine: e, vad, vadOptions: {enabled: true, mode: 'passthrough'}});
  const clearsAtStart = e.clears, A0 = p.latencySamples;
  const x = sine(96000, 300, 0.3); const y = run(p, x);
  const s = p.stats();
  assert.equal(p.latencySamples, A0);
  assert.equal(s.vad.onsets, 1);
  assert.equal(s.model.framesSkipped, 0, `VAD must not skip the NS model (skipped ${s.model.framesSkipped})`);
  assert.ok(s.model.framesRun > 100, `ran ${s.model.framesRun}`);
  assert.equal(s.model.replays, 1, 'one start-up warm-up only; no VAD-onset replay while the model is already running');
  assert.equal(e.clears, clearsAtStart, 'state is never reset by the gate');
  assert.equal(e.calls, s.model.framesRun + s.model.replayFrames);
  // identity model + passthrough of the denoised signal => output equals delayed input
  let err = 0; for (let k = A0; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A0])); assert.ok(err < 1e-4, `err ${err}`);
});

test('gate: while the VAD is closed, an NS model still runs and the output is the (attenuated) denoised signal, not the raw input', () => {
  class Mute extends IdentityEngine { process(f) { this.calls = (this.calls || 0) + 1; this.out.fill(0); return this.out; } }
  const x = sine(48000, 300, 0.3);
  // mute model + attenuate: if the VAD skipped the model, closed-gate output would be the sine lowered by 12 dB; it must be silence
  const pa = new AudioPipeline({engine: new Mute(), vad: new ScriptVad(() => 0), vadOptions: {enabled: true, mode: 'attenuate', attenuateDb: -12}});
  const ya = run(pa, x); const sa = pa.stats();
  assert.equal(sa.model.framesSkipped, 0);
  assert.ok(sa.model.framesRun > 20, `ran ${sa.model.framesRun}`);
  assert.equal(sa.model.replays, 1);
  assert.ok(pa.engine.calls >= sa.model.framesRun);
  assert.ok(levelDb(ya, 30000, 48000).rmsDb < -80, `attenuate+mute must be NS silence, not raw: ${levelDb(ya, 30000, 48000).rmsDb}`);
  // passthrough + mute: also the denoised (zero) signal, not the raw sine
  const pp = new AudioPipeline({engine: new Mute(), vad: new ScriptVad(() => 0), vadOptions: {enabled: true, mode: 'passthrough'}});
  const yp = run(pp, x); const sp = pp.stats();
  assert.equal(sp.model.framesSkipped, 0);
  assert.ok(levelDb(yp, 30000, 48000).rmsDb < -80, `passthrough+mute must be NS silence, not raw: ${levelDb(yp, 30000, 48000).rmsDb}`);
  // VAD only (no NS model): current behaviour, attenuate still lowers the dry input
  const pv = new AudioPipeline({engine: null, vad: new ScriptVad(() => 0), vadOptions: {enabled: true, mode: 'attenuate', attenuateDb: -12}});
  const yv = run(pv, x);
  const r = levelDb(yv, 30000, 48000).rmsDb - levelDb(x, 30000, 48000).rmsDb;
  assert.ok(Math.abs(r + 12) < 0.2, `VAD-only attenuation ${r}`);
});

test('gate: attenuate lowers non-speech by attenuateDb; suppress-always runs every hop; VAD errors fail open', () => {
  const x = sine(48000, 300, 0.3);
  const pa = new AudioPipeline({engine: new IdentityEngine(), vad: new ScriptVad(() => 0), vadOptions: {enabled: true, mode: 'attenuate', attenuateDb: -12}});
  const ya = run(pa, x); const r = levelDb(ya, 30000, 48000).rmsDb - levelDb(x, 30000, 48000).rmsDb;
  assert.ok(Math.abs(r + 12) < 0.1, `attenuation ${r}`);
  const ps = new AudioPipeline({engine: new IdentityEngine(), vad: new ScriptVad(() => 0), vadOptions: {enabled: true, mode: 'suppress-always'}});
  run(ps, x); assert.equal(ps.stats().model.framesSkipped, 0);
  const pf = new AudioPipeline({engine: new IdentityEngine(), vad: {run() { throw new Error('boom'); }, reset() {}}, vadOptions: {enabled: true, mode: 'passthrough'}});
  run(pf, x); const st = pf.stats(); assert.ok(st.vad.errors > 0); assert.equal(st.model.framesSkipped, 0, 'model must run when the VAD fails');
  assert.ok(pf.drainEvents().some(ev => ev.type === 'vaderror'));
});

test('bypass and NS off give the delayed dry input (same latency) after a 16 ms ramp; attenuation limit mixes dry back', () => {
  class Mute extends IdentityEngine { process(f) { this.out.fill(0); return this.out; } }
  const x = sine(48000, 300, 0.3);
  const p = new AudioPipeline({engine: new Mute(), vadOptions: {enabled: false}});
  const y1 = run(p, x.subarray(0, 24000)); assert.ok(levelDb(y1, 12000, 24000).rmsDb < -100, 'muted model -> silence');
  p.set({attenLimDb: 6}); const y2 = run(p, x.subarray(24000, 36000));
  const lim = levelDb(y2, 4000, 12000).rmsDb - levelDb(x, 4000, 12000).rmsDb; assert.ok(Math.abs(lim + 6) < 0.2, `limit ${lim}`);
  p.set({bypass: true, attenLimDb: 100}); const y3 = run(p, x.subarray(36000)); const A = p.latencySamples;
  let err = 0; for (let k = 2000; k < y3.length; k++) err = Math.max(err, Math.abs(y3[k] - x[36000 + k - A])); assert.ok(err < 1e-6);
});

test('worklet: plays worker output after B samples; fails open to the input delayed by A+B when the worker is late', async () => {
  let Proc; globalThis.AudioWorkletProcessor = class { constructor() { this.port = {postMessage() {}, onmessage: null}; } };
  globalThis.registerProcessor = (n, c) => { Proc = c; }; globalThis.currentTime = 0;
  await import('./pulsefx-audio-worklet.js?t=' + Date.now());
  const A = 300, B = 256, p = new Proc({processorOptions: {bufferSamples: B, adaptive: false, latencySamples: A}});
  const sent = []; p.port.onmessage({data: {type: 'port', port: {postMessage: m => sent.push(m), onmessage: null}}});
  const x = sine(128 * 40, 500); const out = new Float32Array(x.length);
  for (let q = 0; q < 40; q++) {
    const o = [[new Float32Array(128)]]; p.process([[x.subarray(q * 128, q * 128 + 128)]], o); out.set(o[0][0], q * 128);
    const m = sent.shift(); if (q < 20) { const d = new Float32Array(128); for (let s = 0; s < 128; s++) { const k = m.i + s - A; d[s] = k >= 0 ? x[k] : 0; } p.onWorker({i: m.i, d, A}); }
  }
  for (let k = A + B; k < 20 * 128; k++) assert.ok(Math.abs(out[k] - x[k - A - B]) < 1e-7, `k=${k}`);
  for (let k = 20 * 128 + B; k < out.length; k++) assert.ok(Math.abs(out[k] - x[k - A - B]) < 1e-7, `fail-open k=${k}`);
  assert.ok(p.underrunSamples >= 20 * 128 - B);
});

test('manifest: every served weight matches its sha256, has an official URL and a licence; no Mezon files', () => {
  const man = normalizeManifest(JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url))));
  const dir = new URL('../../samples/playground/weights/audio/', import.meta.url);
  for (const m of man.models) {
    assert.ok(m.licence && (m.url || m.source || m.derivedFrom?.url || m.design), m.id); assert.ok(['ns', 'vad'].includes(m.type), m.id);
    m.files.forEach((f, i) => {
      assert.ok(!/mezon/i.test(f));
      const p = new URL(f, m.location === 'wasm' ? new URL('./', import.meta.url) : dir); if (!fs.existsSync(p)) return;   // weights may be absent in a code-only checkout
      assert.equal(crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), m.sha256[i], f);
    });
  }
  assert.equal(man.suppression.filter(m => m.default).length, 1);
  assert.equal(man.suppression.find(m => m.default).id, 'dfn3-48k');
});

test('real models on the page Tract wasm: engine output matches native tract (research references)', {skip: !haveResearch && 'research references not on this machine'}, async () => {
  const {readWav} = await import('./tools/wav.mjs');
  const {runRef} = await import('./tools/engine-ref.mjs');
  const mix = readWav(RESEARCH + 'repo-gtcrn/test_wavs/mix.wav').data;
  const g = await runRef('gtcrn-16k', mix, false), ref = readWav(RESEARCH + 'work/gtcrn_enh_gtcrn_simple_cpu.wav').data;
  let m = 0; for (let i = 0; i < ref.length; i++) m = Math.max(m, Math.abs(g[i] - ref[i]));
  assert.ok(m < 1e-4, `gtcrn waveform diff ${m} (reference is 16-bit)`);
});

test('Silero v6.3 (sr folded) on the page Tract wasm matches onnxruntime', {skip: !haveResearch && 'research references not on this machine'}, async () => {
  const {vad} = await import('./tools/node-loader.mjs');
  const f32 = p => { const b = fs.readFileSync(p); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const x = f32(RESEARCH + 'silero/work/test10.f32'), ref = f32(RESEARCH + 'silero/work/ort_silero_vad_16k_op15.onnx.f32');
  const v = await vad(); let md = 0;
  for (let i = 0; i < ref.length; i++) md = Math.max(md, Math.abs(v.run(x.subarray(i * 512, i * 512 + 512)) - ref[i]));
  assert.ok(md < 1e-5, `max |dp| ${md}`); v.drop();
});

// ---------------- per-model latency, model switching ----------------
class MuteEngine extends IdentityEngine { process(f) { this.out.fill(0); return this.out; } }
const maxStep = (y, a, b) => { let m = 0; for (let k = a + 1; k < b; k++) m = Math.max(m, Math.abs(y[k] - y[k - 1])); return m; };

test('per-model latency: each model runs at its own minimum (no padding to the slowest); latency:constant still pads', () => {
  const fe = new IdentityEngine({rate: 48000, N: 1024, H: 512}), gt = new IdentityEngine({rate: 16000, N: 512, H: 256});
  const a = new AudioPipeline({engine: fe, vadOptions: {enabled: false}}), b = new AudioPipeline({engine: gt, vadOptions: {enabled: false}});
  assert.equal(a.latencySamples, 1023); assert.equal(b.latencySamples, 1728);      // 21.3 ms vs 36.0 ms
  assert.ok(Math.abs(a.stats().latency.algorithmicMs - 21.3125) < 1e-9); assert.equal(a.stats().latency.mode, 'model');
  const c = new AudioPipeline({engine: fe, latencySamples: 1728, vadOptions: {enabled: false}});
  assert.equal(c.latencySamples, 1728); assert.equal(c.stats().latency.mode, 'constant');
  for (const p of [a, b, c]) {            // every one is sample-aligned at ITS latency
    const x = sine(48000, 440), y = run(p, x), A = p.latencySamples; let err = 0;
    for (let k = A + 4000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A])); assert.ok(err < 1e-4, `A ${A} err ${err}`);
  }
});

test('model switch: latency steps to the new model\'s own value, the output stays continuous (no click) and is aligned afterwards', () => {
  for (const [from, to] of [[{rate: 48000, N: 1024, H: 512}, {rate: 16000, N: 512, H: 256}], [{rate: 16000, N: 512, H: 256}, {rate: 48000, N: 1024, H: 512}]]) {
    const x = sine(48000 * 2, 300, 0.5), p = new AudioPipeline({engine: new IdentityEngine(from), vadOptions: {enabled: false}});
    const A0 = p.latencySamples, y = new Float32Array(x.length), sw = 48000;
    for (let o = 0; o < x.length; o += 128) { if (o === sw) p.setEngine(new IdentityEngine(to)); p.process(x.subarray(o, o + 128), y.subarray(o, o + 128)); }
    const A1 = p.latencySamples; assert.notEqual(A1, A0);
    const s = p.stats().latency; assert.equal(s.switches, 1); assert.equal(s.lastSwitch.fromSamples, A0); assert.equal(s.lastSwitch.toSamples, A1); assert.equal(s.switching, false);
    const slope = 2 * Math.PI * 300 / 48000 * 0.5;                  // largest step of the pure sine
    assert.ok(maxStep(y, A0 + 3000, x.length) < 1.6 * slope, `click: ${maxStep(y, A0 + 3000, x.length)} vs sine slope ${slope}`);
    let err = 0; for (let k = sw + 5000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A1])); assert.ok(err < 1e-4, `aligned at the new latency, err ${err}`);
    assert.equal(p.missingWet, 0);
  }
});

test('model switch uses the NEW model\'s output (bug fixed: the earlier version kept the wet ring at stale indices and stayed dry)', () => {
  const x = sine(48000 * 2, 300, 0.4), p = new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vadOptions: {enabled: false}});
  const y = new Float32Array(x.length);
  for (let o = 0; o < x.length; o += 128) { if (o === 24064) p.setEngine(new MuteEngine({rate: 16000, N: 512, H: 256})); p.process(x.subarray(o, o + 128), y.subarray(o, o + 128)); }
  assert.ok(levelDb(y, 24064 + 8000, 48000 * 2).rmsDb < -100, 'the muting model is audible as silence after the switch');
  assert.ok(levelDb(y, 12000, 24064).rmsDb > -15, 'and the identity model before it passed the tone');
});

test('model switch: rapid switches (inside the fade), back to the first engine, and bypass/enable stay consistent', () => {
  const e1 = new IdentityEngine({rate: 48000, N: 1024, H: 512}), e2 = new IdentityEngine({rate: 16000, N: 512, H: 256});
  const x = sine(48000 * 3, 250, 0.4), p = new AudioPipeline({engine: e1, vadOptions: {enabled: false}}), y = new Float32Array(x.length);
  for (let o = 0; o < x.length; o += 128) {
    if (o === 20096) p.setEngine(e2); if (o === 20096 + 640) p.setEngine(e1); if (o === 60032) p.setEngine(e2); if (o === 60032 + 128) p.setEngine(e2);
    p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  }
  assert.equal(p.stats().latency.switches, 3, 'a no-op switch to the same engine is not counted');
  const A = p.latencySamples; let err = 0; for (let k = 100000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A])); assert.ok(err < 1e-4, `err ${err}`);
  assert.ok(maxStep(y, 10000, x.length) < 0.12, `no hard step anywhere ${maxStep(y, 10000, x.length)}`);
});

// ---------------- worklet: adaptive buffer, fail-open, smooth changes ----------------
async function workletProc(opts) {
  let Proc; globalThis.AudioWorkletProcessor = class { constructor() { this.port = {postMessage() {}, onmessage: null}; } };
  globalThis.registerProcessor = (n, c) => { Proc = c; }; globalThis.currentTime = 0;
  await import('./pulsefx-audio-worklet.js?t=' + Math.random());
  const p = new Proc({processorOptions: opts}); const sent = [];
  p.port.onmessage({data: {type: 'port', port: {postMessage: m => sent.push(m), onmessage: null}}});
  return {p, sent};
}
/** Run `quanta` render quanta. latenessQ(q) = how many quanta late the worker's reply for quantum q arrives (0 = before the next process()). */
function runWorklet({p, sent}, x, A, latenessQ = () => 0) {
  const out = new Float32Array(x.length), pending = []; let lastAt = 0;   // a MessagePort delivers in order: arrival times never decrease
  for (let q = 0; q < x.length / 128; q++) {
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i].at <= q) { p.onWorker(pending[i].m); pending.splice(i, 1); }
    const o = [[new Float32Array(128)]]; p.process([[x.subarray(q * 128, q * 128 + 128)]], o); out.set(o[0][0], q * 128);
    const m = sent.shift(), d = new Float32Array(128); for (let s = 0; s < 128; s++) { const k = m.i + s - A; d[s] = k >= 0 ? x[k] : 0; }
    lastAt = Math.max(lastAt, q + 1 + latenessQ(q)); pending.push({at: lastAt, m: {i: m.i, d, A}});
    globalThis.currentTime = (q + 1) * 128 / 48000;
  }
  return out;
}

test('worklet adaptive: a worker that is late for a while makes B grow, with no click, and fail-open covers the late quanta', async () => {
  const A = 300, w = await workletProc({latencySamples: A, bufferSamples: 256});
  const x = sine(128 * 1500, 400, 0.5);                                         // 4 s
  const y = runWorklet(w, x, A, q => (q >= 400 && q < 410 ? 2 : 0));            // 10 quanta arrive 2 quanta late (5.3 ms)
  const B = w.p.buf.B; assert.ok(B > 256, `B grew to ${B}`); assert.ok(w.p.buf.grows >= 1);
  assert.ok(w.p.underrunQuanta > 0, 'the late quanta were counted'); assert.ok(w.p.underrunQuanta <= 12, `${w.p.underrunQuanta}`);
  const slope = 2 * Math.PI * 400 / 48000 * 0.5;
  assert.ok(maxStep(y, 3000, y.length) < 1.4 * slope, `click ${maxStep(y, 3000, y.length)} vs ${slope}`);   // the whole run incl. fail-open and the slide
  const k0 = y.length - 4000; let err = 0; for (let k = k0; k < y.length; k++) err = Math.max(err, Math.abs(y[k] - x[Math.round(k - A - w.p.Db - w.p.De)]));
  assert.ok(err < 1e-3, `settled delay A+B: err ${err}`); assert.equal(w.p.Db, B, 'the slide finished');
});

test('worklet adaptive: a prompt worker shrinks B by one step (memoryMs shortened to 2 s for the test), still sample-exact after the slide', async () => {
  const A = 300, w = await workletProc({latencySamples: A, bufferSamples: 256, jitter: {memoryMs: 2000}});
  const x = sine(128 * 1200, 400, 0.5), y = runWorklet(w, x, A);                // 3.2 s
  assert.equal(w.p.buf.B, 224); assert.equal(w.p.underrunQuanta, 0);
  let err = 0; for (let k = y.length - 3000; k < y.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A - 224])); assert.ok(err < 1e-6, `err ${err}`);
  assert.ok(maxStep(y, 3000, y.length) < 1.15 * 2 * Math.PI * 400 / 48000 * 0.5, 'the shrink slide is smooth');
});

test('worklet extra delay (A/V match): slides in and out without a click, fail-open stays aligned, adaptive B unaffected', async () => {
  const A = 300, w = await workletProc({latencySamples: A, bufferSamples: 256, adaptive: false});
  const x = sine(128 * 500, 400, 0.5), n1 = 128 * 200, n2 = 128 * 380;
  const out = new Float32Array(x.length), pending = []; let phase = 0;
  for (let q = 0; q < 500; q++) {
    if (q === 50) w.p.port.onmessage({data: {type: 'extra', samples: 480}});    // +10 ms (slides at 1/32 sample per sample: 120 quanta)
    if (q === 250) w.p.port.onmessage({data: {type: 'extra', samples: 0}});
    for (const pe of pending.splice(0)) w.p.onWorker(pe);
    const o = [[new Float32Array(128)]]; w.p.process([[x.subarray(q * 128, q * 128 + 128)]], o); out.set(o[0][0], q * 128);
    const m = w.sent.shift(), d = new Float32Array(128); for (let s = 0; s < 128; s++) { const k = m.i + s - A; d[s] = k >= 0 ? x[k] : 0; } pending.push({i: m.i, d, A});
    globalThis.currentTime = (q + 1) * 128 / 48000; phase++;
  }
  let e1 = 0; for (let k = n1; k < 128 * 245; k++) e1 = Math.max(e1, Math.abs(out[k] - x[k - A - 256 - 480])); assert.ok(e1 < 1e-5, `with +10 ms: ${e1}`);
  let e2 = 0; for (let k = n2; k < x.length; k++) e2 = Math.max(e2, Math.abs(out[k] - x[k - A - 256])); assert.ok(e2 < 1e-5, `back to 0: ${e2}`);
  assert.ok(maxStep(out, 2000, out.length) < 1.2 * 2 * Math.PI * 400 / 48000 * 0.5, `no click while sliding ${maxStep(out, 2000, out.length)}`);
  assert.equal(w.p.underrunQuanta, 0); void phase;
});

// ---------------- mixed-radix FFT, model look-ahead (lag), manifest gate, lazy/disabled models ----------------
test('FFT: mixed-radix sizes 320 and 960 (DPDFNet, DeepFilterNet) match a direct DFT and round-trip through Tract Istft', {skip: skipNoFaceWasm}, async () => {
  for (const n of [320, 960]) {
    const f = new FFT(n), x = Float32Array.from({length: n}, (_, i) => Math.sin(i * 0.37) + 0.3 * Math.cos(i * i * 0.001) + (i % 7) * 0.01);
    const X = f.rfft(x, new Float32Array(n + 2));
    for (const k of [0, 1, 5, 77, n / 2 - 1, n / 2]) { let re = 0, im = 0; for (let t = 0; t < n; t++) { re += x[t] * Math.cos(2 * Math.PI * k * t / n); im -= x[t] * Math.sin(2 * Math.PI * k * t / n); }
      assert.ok(Math.abs(X[2 * k] - re) < 1e-3 && Math.abs(X[2 * k + 1] - im) < 1e-3, `n ${n} bin ${k}`); }
    const inv = (await tractHost()).istft({nfft: n, hop: n, window: 'rect', norm: 'none'});
    const y = inv.push(X); for (let i = 0; i < n; i++) assert.ok(Math.abs(y[i] - x[i]) < 1e-5); inv.drop();
  }
});

/** Identity that behaves like a model with look-ahead: each frame it emits is the frame from `lag / H` hops earlier, so output index e carries input e - lag. */
class LagIdentity extends IdentityEngine {
  constructor(o) { super(o); this.lag = o.lag; this.q = []; }
  process(frame) {
    this.q.push(Float32Array.from(frame)); const old = this.q.length > this.lag / this.H ? this.q.shift() : new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) this.out[i] = old[i] * this.win[i] * this.win[i];
    return this.out;
  }
}
test('model look-ahead (lag): latency includes it, wet and dry stay sample-aligned at the minimum, one sample less is rejected (16 kHz and 48 kHz)', () => {
  for (const [rate, N, H, lag] of [[16000, 320, 160, 640], [48000, 960, 480, 1920], [48000, 960, 480, 960]]) {
    const base = minLatencySamples({rate, N, H}), want = minLatencySamples({rate, N, H, lag});
    assert.equal(want, base + (rate === 16000 ? 3 : 1) * lag);
    const mk = () => new LagIdentity({rate, N, H, lag});
    const p = new AudioPipeline({engine: mk(), vad: null, vadOptions: {enabled: false}});
    assert.equal(p.latencySamples, want);
    const x = sine(48000 * 2, 440), y = run(p, x), A = p.latencySamples; let err = 0;
    for (let k = A + 6000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A]));
    assert.ok(err < 1e-4, `${rate}/${lag}: aligned, err ${err}`); assert.equal(p.stats().missingWet ?? p.missingWet, 0); assert.equal(p.g, 1);
    assert.throws(() => new AudioPipeline({engine: mk(), latencySamples: want - 1, vad: null, vadOptions: {enabled: false}}), RangeError);
  }
});
test('DPDFNet worst case: 16 kHz look-ahead of 4 hops gives 3072 samples (64.0 ms), 48 kHz HR 2879 (59.98 ms) before the jitter buffer', () => {
  assert.equal(minLatencySamples({rate: 16000, N: 320, H: 160, lag: 640}), 3072);
  assert.equal(minLatencySamples({rate: 48000, N: 960, H: 480, lag: 1920}), 2879);
});

test('manifest gate: an enabled model carries a parity result, a disabled one a reason; DPDFNet entries match their graph (state, look-ahead 4 hops, hop = N/2)', () => {
  const man = normalizeManifest(JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url))));
  for (const m of man.suppression) {
    if (m.enabled === false) assert.ok(m.reason, `${m.id} disabled without a reason`);
    else assert.ok(m.parity, `${m.id} enabled without a parity result`);
    assert.ok(!/mezon/i.test(JSON.stringify(m)));
    if (m.kind === 'dpdfnet') {
      assert.equal(m.hop * 2, m.nfft); assert.equal(m.lag, 4 * m.hop); assert.equal(m.stateInit[0].length > 0, true);
      assert.equal(m.shapes[1][0] >= m.stateInit[0].length, true); assert.equal(m.shapes[0][2], m.nfft / 2 + 1);
    }
  }
  assert.ok(man.suppression.filter(m => m.enabled !== false).length >= 4);
});

test('worker: unselected lazy and disabled models are not loaded at start-up, a disabled one cannot be selected; the requested model is loaded even if lazy', () => {
  const src = fs.readFileSync(new URL('./pulsefx-audio-worker.mjs', import.meta.url), 'utf8');
  assert.match(src, /def\.enabled === false \|\| def\.lazy\) continue/); assert.match(src, /is not enabled/);
  assert.match(src, /m\.model && !engines\.has\(m\.model\)/);
});

const PAR = '/tmp/parity/', haveParity = fs.existsSync(PAR + 'dpdfnet2.ref.f32') && fs.existsSync(PAR + 'in16.f32');
test('DPDFNet-2 engine on the page Tract wasm equals the official StreamEnhancer output (needs the python reference in /tmp/parity)', {skip: !haveParity && 'run tools/make-parity-input.py + tools/ref-dpdfnet.py first'}, async () => {
  const {engine} = await import('./tools/node-loader.mjs'), f32 = p => { const b = fs.readFileSync(p); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
  const x = f32(PAR + 'in16.f32'), ref = f32(PAR + 'dpdfnet2.ref.f32'), e = await engine('dpdfnet2-16k'), N = e.N, H = e.H;
  let md = 0; const nf = 300;
  for (let t = 0; t < nf; t++) { const o = e.process(x.subarray(t * H, t * H + N)); for (let i = 0; i < H; i++) md = Math.max(md, Math.abs(o[i] - ref[t * H + i])); }
  e.drop(); assert.ok(md < 1e-5, `max diff ${md}`);
});

// ---------------- manifest types, VAD engines ----------------
test('manifest: one `models` list with type ns|vad; listAudioModels({type}) filters; defaults and disabled entries are reported', () => {
  const raw = JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url)));
  assert.ok(Array.isArray(raw.models) && !raw.suppression && !raw.vad, 'models.json uses the single list');
  assert.deepEqual([...new Set(raw.models.map(m => m.type))].sort(), ['ns']);
  const ns = listAudioModels({type: 'ns'}), vads = listAudioModels({type: 'vad'}), all = listAudioModels();
  assert.equal(ns.length + vads.length, all.length); assert.ok(ns.every(m => m.type === 'ns'));
  assert.equal(vads.length, 0, 'voice gate is not in this release');
  assert.equal(ns.filter(m => m.default).length, 1); assert.equal(ns.find(m => m.default).id, 'dfn3-48k');
  assert.ok(listAudioModels({type: 'suppression'}).length === ns.length, "'suppression' is accepted as an alias of 'ns'");
  assert.throws(() => listAudioModels({type: 'nope'}), TypeError);
  assert.ok(listAudioModels({includeDisabled: false}).every(m => m.enabled)); assert.ok(all.every(m => m.enabled || m.reason), 'a disabled entry carries its reason');
  const d = ns.find(m => m.id === 'dpdfnet2-16k'); assert.equal(d.ownLatencyMs, 64); assert.equal(d.lag, 640);
});
test('manifest loader stays backward compatible with the earlier {suppression, vad} shape', () => {
  const old = {suppression: [{id: 'a', label: 'A', rate: 48000, nfft: 1024, hop: 512, kind: 'spec2spec', files: [], default: true}], vad: {id: 'v', label: 'V', rate: 16000, files: ['v.onnx']}};
  const n = normalizeManifest(old);
  assert.deepEqual(n.models.map(m => m.type + ':' + m.id), ['ns:a', 'vad:v']); assert.equal(n.vad.id, 'v'); assert.equal(n.suppression[0].id, 'a'); assert.equal(n.vad.engine, 'tract');
  assert.deepEqual(listAudioModels({manifest: old, type: 'vad'}).map(m => m.id), ['v']);
  assert.throws(() => normalizeManifest({models: [{id: 'x', type: 'bogus'}]}), /type must be/);
  assert.throws(() => normalizeManifest({models: [{id: 'x', type: 'ns'}, {id: 'x', type: 'vad'}]}), /duplicate/);
});

class StepVad {                                        // fake VAD: speech while the chunk energy is high; chunk size configurable (256 or 512)
  constructor(chunk) { this.chunk = chunk; this.chunkMs = chunk / 16; this.def = {id: 'fake' + chunk}; this.calls = 0; }
  run(c) { this.calls++; let e = 0; for (let i = 0; i < c.length; i++) e += c[i] * c[i]; return Math.sqrt(e / c.length) > 0.1 ? 0.9 : 0.05; }
  reset() {}
}
test('pipeline VAD chunking follows the engine: 16 ms (256) and 32 ms (512) chunks, hangover measured in ms, switch at run time keeps the audio aligned', () => {
  const burst = (n) => Float32Array.from({length: n}, (_, i) => (i > 48000 && i < 48000 * 1.5 ? 0.5 : 0.0) * Math.sin(2 * Math.PI * 300 * i / 48000));
  for (const chunk of [256, 512]) {
    const v = new StepVad(chunk), p = new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vad: v, vadOptions: {enabled: true, hangoverMs: 200}});
    const x = burst(48000 * 3); run(p, x);
    assert.equal(p.stats().vad.chunkMs, chunk / 16); assert.equal(p.stats().vad.engine, 'fake' + chunk);
    const want = Math.floor(48000 * 3 / 3 / chunk); assert.ok(Math.abs(v.calls - want) <= 1, `${chunk}: ${v.calls} vs ${want} chunks`);
    const ev = p.drainEvents(), start = ev.find(e => e.type === 'speechstart'), end = ev.find(e => e.type === 'speechend');
    assert.ok(start && end, 'start and end events');
    const hang = (end.captureIndex - start.captureIndex) / 48 - 500;                     // speech lasted 500 ms; end comes one hangover (200 ms, in whole chunks) later
    assert.ok(hang >= 200 - 1 && hang <= 200 + chunk / 16 + 40, `${chunk}: hangover ${hang} ms`);
  }
  const p = new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vad: new StepVad(512), vadOptions: {enabled: true}});
  const x = sine(48000 * 2, 440), y = new Float32Array(x.length);
  for (let o = 0; o < x.length; o += 128) { if (o === 48000) p.setVad(new StepVad(256)); p.process(x.subarray(o, o + 128), y.subarray(o, o + 128)); }
  assert.equal(p.stats().vad.chunkMs, 16); const A = p.latencySamples; let err = 0; for (let k = 48000 + 6000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A])); assert.ok(err < 1e-4);
});

test('pipeline skips the shared Decimator3 when nothing consumes 16 kHz, and resumes in phase when a consumer appears', () => {
  const p = new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vadOptions: {enabled: false}});
  const x = sine(48000 * 2, 440), y = new Float32Array(x.length);
  for (let o = 0; o < 48000; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  assert.equal(p.decimatorPushes, 0); assert.equal(p.decOn, false);
  assert.equal(p.n16, Math.ceil(p.n / 3));
  const A = p.latencySamples; let err = 0;
  for (let k = A + 4000; k < 48000; k++) err = Math.max(err, Math.abs(y[k] - x[k - A]));
  assert.ok(err < 1e-4, `48 kHz path while skipped: err ${err}`);
  const v = new StepVad(512); p.setVad(v); p.set({vad: {enabled: true}});
  const pushes = p.decimatorPushes, n16 = p.n16;
  for (let o = 48000; o < x.length; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  assert.ok(p.decOn && p.decimatorPushes > pushes, 'the FIR must run once the VAD is on');
  assert.equal(p.n16, Math.ceil(p.n / 3), 'n16 stays in 3:1 lockstep across the resume');
  assert.ok(p.n16 > n16); assert.ok(v.calls > 0, 'VAD chunks resume after settle');
  err = 0; for (let k = 48000 + A + 4000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A]));
  assert.ok(err < 1e-4, `still aligned after the decimator starts: err ${err}`);
  const q = new AudioPipeline({engine: new IdentityEngine({rate: 16000, N: 512, H: 256}), vadOptions: {enabled: false}});
  run(q, sine(4800, 440)); assert.ok(q.decimatorPushes > 0, 'a 16 kHz model must use the shared decimator');
});

test('pipeline setEngine(null) drops a 16 kHz / 8 kHz lane, keeps the previous delay, and a later model can take over', () => {
  for (const [rate, N, H] of [[16000, 512, 256], [8000, 160, 80]]) {
    const p = new AudioPipeline({engine: new IdentityEngine({rate, N, H}), vadOptions: {enabled: false}});
    const A = p.latencySamples; assert.equal(p.lane.is16, true); assert.ok(A > 0);
    const x = sine(48000 * 3, 440), y = new Float32Array(x.length);
    for (let o = 0; o < 48000; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
    const interp0 = p.interpPushes, dec0 = p.decimatorPushes; assert.ok(interp0 > 0 && dec0 > 0);
    p.setEngine(null); p.set({enabled: false});
    assert.equal(p.engine, null); assert.equal(p.lane.path, null); assert.equal(p.lane.is16, false);
    assert.equal(p.latencySamples, A, `${rate}: None must keep the previous delay`);
    const leftover = p.fading[0].lane;                                      // the 16k/8k lane is faded out, then dropped
    for (let o = 48000; o < 48000 + 4800; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));  // 100 ms > switchFadeMs
    assert.equal(p.fading.length, 0, `${rate}: the leftover lane must have faded out`);
    const interp1 = leftover.interpPushes, dec1 = p.decimatorPushes;
    for (let o = 48000 + 4800; o < 96000; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
    assert.equal(leftover.interpPushes, interp1, `${rate}: interpolators must stop once the leftover lane has faded out`);
    assert.equal(p.lane.interpPushes, 0, `${rate}: the passthrough lane has no interpolators`);
    assert.equal(p.decimatorPushes, dec1, `${rate}: shared decimator must stop after the fade with the VAD off`);
    let err = 0; for (let k = 48000 + 4800 + A + 1000; k < 96000; k++) err = Math.max(err, Math.abs(y[k] - x[k - A]));
    assert.ok(err < 1e-4, `${rate}: passthrough at the kept delay, err ${err}`);
    p.set({enabled: true}); p.setEngine(new IdentityEngine({rate, N, H}));
    assert.equal(p.lane.is16, true); assert.equal(p.latencySamples, A);
    for (let o = 96000; o < x.length; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
    err = 0; for (let k = 96000 + A + 8000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A]));
    assert.ok(err < 1e-3, `${rate}: back on a model, err ${err}`); assert.ok(p.interpPushes > 0);
  }
});

test('pipeline standby skips interpolators, keeps preroll history, and fallback after standby stays aligned', () => {
  const p = new AudioPipeline({engine: new IdentityEngine({rate: 16000, N: 512, H: 256}), vadOptions: {enabled: false}});
  const x = sine(48000 * 3, 440), y = new Float32Array(x.length);
  for (let o = 0; o < 48000; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  const hops0 = p.path.hops, interp0 = p.interpPushes, dec0 = p.decimatorPushes, run0 = p.path.framesRun;
  assert.ok(interp0 > 0 && run0 > 0);
  p.set({standby: true}); assert.equal(p.lane.historyOnly, true);
  for (let o = 48000; o < 72000; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  const runWarm = p.path.framesRun, hopsWarm = p.path.hops, interpWarm = p.interpPushes;   // tail frames may infer (and interpolate) at the start of standby
  assert.equal(p.path.running, false, 'the standby tail must have ended');
  for (let o = 72000; o < 96000; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  assert.equal(p.interpPushes, interpWarm, 'interpolators must stop once the standby tail has ended');
  assert.ok(p.path.hops > hopsWarm, 'model-rate preroll history must keep moving');
  assert.equal(p.path.framesRun, runWarm, 'the model must not keep inferring after the standby tail');
  assert.ok(p.decimatorPushes > dec0, 'the 16 kHz tap still runs, to feed preroll');
  p.set({standby: false}); assert.equal(p.lane.historyOnly, false);
  const run1 = p.path.framesRun;
  for (let o = 96000; o < x.length; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  assert.ok(p.path.framesRun > run1, 'inference must resume on fallback');
  assert.ok(p.interpPushes > interp0, 'interpolators run again after fallback');
  const A = p.latencySamples; let err = 0;
  for (let k = 96000 + A + 8000; k < x.length; k++) err = Math.max(err, Math.abs(y[k] - x[k - A]));
  assert.ok(err < 1e-3, `fallback alignment err ${err}`);
});

test('worklet reuses one input block across quanta', async () => {
  let Proc; globalThis.AudioWorkletProcessor = class { constructor() { this.port = {postMessage() {}, onmessage: null}; } };
  globalThis.registerProcessor = (n, c) => { Proc = c; }; globalThis.currentTime = 0;
  await import('./pulsefx-audio-worklet.js?reuse=' + Date.now());
  const p = new Proc({processorOptions: {bufferSamples: 256, adaptive: false, latencySamples: 300}});
  const sent = [];
  p.port.onmessage({data: {type: 'port', port: {postMessage: m => sent.push(m), onmessage: null}}});
  const x = sine(128 * 3, 440, 0.4);
  const F = globalThis.Float32Array;
  let made = 0;
  globalThis.Float32Array = new Proxy(F, { construct(t, args, n) { made++; return Reflect.construct(F, args, n); } });
  try {
    for (let q = 0; q < 3; q++) {
      const o = [[Reflect.construct(F, [128])]];
      const before = made;
      p.process([[x.subarray(q * 128, q * 128 + 128)]], o);
      assert.equal(made, before, `quantum ${q} allocated a Float32Array`);
    }
  } finally { globalThis.Float32Array = F; }
  assert.equal(sent.length, 3);
  assert.equal(sent[0].d, sent[1].d); assert.equal(sent[1].d, sent[2].d);
  assert.ok(sent[2].d.buffer.byteLength > 0, 'the block must not be transferred');
  for (let s = 0; s < 128; s++) assert.equal(sent[2].d[s], x[256 + s]);
});

// Counts `new Float32Array` / `new ArrayBuffer` in fn. Engine-internal buffers are not visible this way.
function countHeap(fn) {
  const F = globalThis.Float32Array, A = globalThis.ArrayBuffer;
  let f = 0, a = 0;
  globalThis.Float32Array = new Proxy(F, { construct(_t, args, n) { f++; return Reflect.construct(F, args, n); } });
  globalThis.ArrayBuffer = new Proxy(A, { construct(_t, args, n) { a++; return Reflect.construct(A, args, n); } });
  try { fn(); } finally { globalThis.Float32Array = F; globalThis.ArrayBuffer = A; }
  return {f, a};
}

test('warmed Tract hop allocates no JS heap buffers', {skip: !(haveFaceWasm && fs.existsSync(new URL('../../samples/playground/weights/audio/gtcrn_simple.nnef.tgz', import.meta.url))) && (!fs.existsSync(new URL('../../samples/playground/weights/audio/gtcrn_simple.nnef.tgz', import.meta.url)) ? 'gtcrn_simple.nnef.tgz is not in the tree' : 'pulsefx_video_face.wasm is not in the tree')}, async () => {
  const {loadTractHost} = await import('./tract-host.mjs');
  const {normalizeManifest} = await import('./manifest.mjs');
  const proto = new URL('../../samples/playground/', import.meta.url);
  const host = await loadTractHost(fs.readFileSync(faceWasm));
  assert.equal(typeof host.exports.fx_bind_input, 'function', 'pulsefx_video_face.wasm is missing the bound-slot ABI (rebuild it)');
  const man = normalizeManifest(JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url))));
  const def = man.suppression.find(m => m.id === 'gtcrn-16k');
  const s = host.load(fs.readFileSync(new URL('weights/audio/' + def.files[0], proto)), def.shapes);
  const frames = s.sizes.map(n => new Float32Array(n));
  const hop = () => { s.reset(); frames.forEach((fr, i) => s.input(i).set(fr)); s.run(); return s.output(0); };
  hop(); hop();
  const mem = host.exports.memory.buffer, vin = s.input(0), vout = s.output(0);
  const ip = host.exports.fx_input_ptr(s.handle, 0), op = host.exports.fx_output_ptr(s.handle, 0);
  const c = countHeap(hop);
  const grew = host.exports.memory.buffer !== mem;
  if (!grew) {
    assert.equal(c.f, 0, 'Float32Array'); assert.equal(c.a, 0, 'ArrayBuffer');
    assert.equal(s.input(0), vin); assert.equal(s.output(0), vout);
  }
  assert.equal(host.exports.fx_input_ptr(s.handle, 0), ip, 'input slot moved');
  assert.equal(host.exports.fx_output_ptr(s.handle, 0), op, 'output slot moved');
  s.drop();
});

test('warmed pulsed hop allocates no JS heap buffers', {skip: !(fs.existsSync(new URL('./pulsefx_audio.wasm', import.meta.url)) && fs.existsSync(new URL('../../samples/playground/weights/audio/dfn3_enc.nnef.tgz', import.meta.url))) && (!fs.existsSync(new URL('../../samples/playground/weights/audio/dfn3_enc.nnef.tgz', import.meta.url)) ? 'dfn3_enc.nnef.tgz is not in the tree' : 'pulsefx_audio.wasm is not in the tree')}, async () => {
  const {loadTractHost} = await import('./tract-host.mjs');
  const proto = new URL('../../samples/playground/', import.meta.url);
  const pulse = await loadTractHost(fs.readFileSync(new URL('./pulsefx_audio.wasm', import.meta.url)));
  assert.equal(typeof pulse.exports.fx_bind_input, 'function', 'pulsefx_audio.wasm is missing the bound-slot ABI (rebuild it)');
  const enc = pulse.loadPulsed(fs.readFileSync(new URL('weights/audio/dfn3_enc.nnef.tgz', proto)), ['1,1,S,32', '1,2,S,96']);
  const frames = enc.sizes.map(n => new Float32Array(n));
  const hop = () => { frames.forEach((fr, i) => enc.input(i).set(fr)); enc.run(); return enc.output(0); };
  hop(); hop();
  const mem = pulse.exports.memory.buffer, vin = enc.input(0), vout = enc.output(0);
  const ip = pulse.exports.fx_input_ptr(enc.handle, 0), op = pulse.exports.fx_output_ptr(enc.handle, 0);
  const c = countHeap(hop);
  const grew = pulse.exports.memory.buffer !== mem;
  if (!grew) {
    assert.equal(c.f, 0, 'Float32Array'); assert.equal(c.a, 0, 'ArrayBuffer');
    assert.equal(enc.input(0), vin); assert.equal(enc.output(0), vout);
  }
  assert.equal(pulse.exports.fx_input_ptr(enc.handle, 0), ip, 'input slot moved');
  assert.equal(pulse.exports.fx_output_ptr(enc.handle, 0), op, 'output slot moved');
  enc.reset();
  assert.equal(pulse.exports.fx_input_ptr(enc.handle, 0), ip, 'fx_reset moved an input slot');
  if (pulse.exports.memory.buffer === mem) assert.equal(enc.input(0), vin, 'fx_reset detached the input view');
  enc.drop();
});

test('worklet count settings handle fractional, missing, negative, and non-finite values', async () => {
  let Proc;
  globalThis.AudioWorkletProcessor = class { constructor() { this.port = {postMessage() {}}; } };
  globalThis.registerProcessor = (_, processor) => { Proc = processor; };
  await import('./pulsefx-audio-worklet.js?counts');
  const defaults = new Proc({processorOptions: {}});
  assert.equal(defaults.A, 0);
  assert.equal(defaults.extra, 0);
  const p = new Proc({processorOptions: {latencySamples: 300.9, bufferSamples: 256.8, extraSamples: 10.9}});
  assert.equal(p.A, 300);
  assert.equal(p.buf.B, 256);
  assert.equal(p.extra, 10);
  for (const value of [-10, Infinity, NaN, undefined]) {
    p.port.onmessage({data: {type: 'buffer', bufferSamples: value}});
    p.port.onmessage({data: {type: 'extra', samples: value}});
    assert.equal(p.buf.B, 0);
    assert.equal(p.extra, 0);
  }
});
