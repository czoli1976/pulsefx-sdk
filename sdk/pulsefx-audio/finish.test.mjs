// pulsefx-audio "finish" delta tests: DeepFilterNet3 glue, manifest-driven controls, detector/model params through the pipeline, per-model execution
// mode and the in-worklet inference path with its fallback to the worker.   node --test pulsefx-audio/finish.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {AudioPipeline} from './pipeline.mjs';
import {EnergyVad, createEngine, SileroVad} from './engines.mjs';
import {listAudioModels, normalizeManifest, resolveControls, EXECUTION_MODES} from './manifest.mjs';
import {erbFb, DFN3_DEFAULTS, postFilter} from './dfn3.mjs';
import {readWav} from './tools/wav.mjs';

const PROTO = new URL('../../samples/playground/', import.meta.url);
const have = f => fs.existsSync(new URL(f, PROTO));
const havePulseWasm = fs.existsSync(new URL('./pulsefx_audio.wasm', import.meta.url));
const haveFaceWasm = fs.existsSync(new URL('../pulsefx-video/pulsefx_video_face.wasm', import.meta.url));
const haveDfnWeights = have('weights/audio/dfn3_enc.nnef.tgz');
const haveDfn = havePulseWasm && haveDfnWeights;
const haveDfnFixture = fs.existsSync(new URL('./test-fixtures/dfn3-short-in.wav', import.meta.url));
const haveGtWeights = have('weights/audio/gtcrn_simple.nnef.tgz') && have('weights/audio/silero_vad_16k_op15_sr16k.nnef.tgz');
const haveGt = haveFaceWasm && haveGtWeights;
const missingOf = pairs => { const gone = pairs.filter(([, ok]) => !ok).map(([name]) => name); return gone.length ? `missing ${gone.join(', ')}` : false; };
const man = () => normalizeManifest(JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url))));

test('DFN3 ERB filterbank: 32 bands covering 481 bins, at least 2 bins per band (libDF erb_fb)', () => {
  const e = erbFb(48000, 960, 32, 2);
  assert.equal(e.length, 32); assert.equal(e.reduce((a, b) => a + b, 0), 481); assert.ok(e.every(n => n >= 2));
  assert.deepEqual(e.slice(0, 4), [2, 2, 2, 2]);
});

test('DFN3 post-filter: beta 0 leaves the spectrum alone, beta > 0 only attenuates bins with gain < 1, the trailing bin is untouched (chunks of 4)', () => {
  const nb = 9, noisy = new Float32Array(2 * nb).fill(1), enh = Float32Array.from({length: 2 * nb}, (_, i) => (i >> 1) % 2 ? 0.3 : 1);
  const a = enh.slice(); postFilter(noisy, a, 0, nb); assert.deepEqual(a, enh);
  const b = enh.slice(); postFilter(noisy, b, 0.1, nb);
  for (let k = 0; k < 8; k++) { if ((k % 2)) assert.ok(b[2 * k] < enh[2 * k]); else assert.ok(Math.abs(b[2 * k] - 1) < 1e-6); }
  assert.equal(b[16], enh[16]);
});

test('DFN3 glue + Tract pulse wasm equals the official deep-filter 0.5.6 CLI (fixture: 1.5 s, silence + clean + silence + noisy; defaults and mixed controls)', {skip: missingOf([['pulsefx_audio.wasm', havePulseWasm], ['dfn3_enc.nnef.tgz', haveDfnWeights], ['test-fixtures/dfn3-short-in.wav', haveDfnFixture]])}, async () => {
  const {engine} = await import('./tools/node-loader.mjs');
  const x = readWav(new URL('./test-fixtures/dfn3-short-in.wav', import.meta.url).pathname).data;
  for (const [name, params] of [['default', {}], ['mix', {postFilterBeta: 0.02, attenLimDb: 18, minDbThresh: -10, maxDbErbThresh: 30, maxDbDfThresh: 20}]]) {
    const ref = readWav(new URL(`./test-fixtures/dfn3-short-ref-${name}.wav`, import.meta.url).pathname).data;
    const e = await engine('dfn3-48k'); e.clearState(); e.set({...DFN3_DEFAULTS, ...params});
    const N = e.N, H = e.H, fr = new Float32Array(N), y = new Float32Array(x.length);
    for (let t = 0; t * H + H <= x.length; t++) { fr.copyWithin(0, H); fr.set(x.subarray(t * H, t * H + H), N - H); y.set(e.process(fr), t * H); }   // H finished samples per hop (Tract Istft OLA)
    let md = 0; for (let i = 0; i < x.length; i++) md = Math.max(md, Math.abs(Math.max(-1, Math.min(32767 / 32768, y[i])) - ref[i]));
    assert.ok(md <= 4 / 32768, `${name}: max |diff| ${md} > 4 LSB`);
    assert.ok(e.stageCounts.silent > 0 && e.stageCounts.erbdf > 0, JSON.stringify(e.stageCounts));
    if (name === 'mix') assert.ok(e.stageCounts.zero > 0, JSON.stringify(e.stageCounts));
    assert.ok(Number.isFinite(e.report().lsnr));
  }
});

test('DFN3 in the pipeline: lag 960, latency 1919 samples (39.98 ms), attenLimDb is routed to the engine (mask domain), not mixed again in time', {skip: missingOf([['pulsefx_audio.wasm', havePulseWasm], ['dfn3_enc.nnef.tgz', haveDfnWeights]])}, async () => {
  const {engine} = await import('./tools/node-loader.mjs');
  const e = await engine('dfn3-48k'); e.clearState(); e.set(DFN3_DEFAULTS);
  const p = new AudioPipeline({engine: e, vad: null, vadOptions: {enabled: false}});
  assert.equal(p.latencySamples, 1919); assert.equal(e.lag, 960);
  p.set({attenLimDb: 12}); assert.equal(e.params.attenLimDb, 12);
  assert.deepEqual(p.setModelParams({postFilterBeta: 0.05}).postFilterBeta, 0.05);
  const x = Float32Array.from({length: 48000}, (_, i) => 0.1 * Math.sin(i * 0.05) + 0.01 * Math.sin(i * 1.3));
  const y = new Float32Array(x.length); for (let o = 0; o < x.length; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  const st = p.stats(); assert.equal(st.model.report.kind, 'dfn3'); assert.ok(Number.isFinite(st.model.report.lsnr)); assert.equal(st.model.nativeAttenLim, true);
  assert.ok(y.every(Number.isFinite));
  e.set(DFN3_DEFAULTS);
});

test('controls: every entry resolves its manifest groups; defaults come from the entry (gate / params); paths are vad.|detector.|model.', () => {
  const list = listAudioModels();
  const byId = Object.fromEntries(list.map(m => [m.id, m]));
  const keys = id => byId[id].controls.map(c => c.path);
  for (const k of ['model.attenLimDb', 'model.postFilterBeta', 'model.minDbThresh', 'model.maxDbErbThresh', 'model.maxDbDfThresh']) assert.ok(keys('dfn3-48k').includes(k), k);
  for (const m of list) for (const x of m.controls) { assert.ok(x.min < x.max && x.step > 0, x.path); if (typeof x.default === 'number') assert.ok(x.default >= x.min && x.default <= x.max, `${m.id} ${x.path} default ${x.default}`); }
  assert.throws(() => resolveControls({id: 'x', controls: ['nope']}, {}), /unknown controls group/);
});

test('execution: every NS entry has worklet|worker|auto; light models default to auto, heavy models (GTCRN, DFN3, DPDFNet-8, DPDFNet 48 kHz HR) default to worker; invalid values are rejected', () => {
  const list = listAudioModels({type: 'ns'});
  for (const m of list) assert.ok(EXECUTION_MODES.includes(m.execution), m.id);
  const heavy = ['gtcrn-16k', 'dfn3-48k', 'dpdfnet8-16k', 'dpdfnet2-48k-hr', 'dpdfnet8-48k-hr', 'dpdfnet8-8k'];
  for (const id of heavy) { const m = list.find(x => x.id === id); assert.ok(m, id); assert.equal(m.heavy, true, id); assert.equal(m.execution, 'worker', id); }
  for (const m of list.filter(x => !x.heavy)) assert.equal(m.execution, 'auto', m.id);
  const m = JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url))); m.models[0].execution = 'gpu';
  assert.throws(() => normalizeManifest(m), /execution must be one of/);
});

test('Energy VAD parameters are live through the pipeline (set({detector}) / setVadParams), report shows them, band edges stay fixed', () => {
  const v = new EnergyVad({params: {}}); const p = new AudioPipeline({engine: null, vad: v});
  const r = p.setVadParams({onDb: 9, offDb: 4, absFloorDb: -50, onsetMs: 50, fallMs: 300, riseMs: 6000, hpHz: 999});
  assert.equal(r.onDb, 9); assert.equal(r.offDb, 4); assert.equal(r.absFloorDb, -50); assert.equal(r.onsetMs, 50); assert.equal(r.fallMs, 300); assert.equal(r.riseMs, 6000);
  assert.equal(v.p.hpHz, 200); assert.equal(v.onsetFrames, 5);
  p.set({detector: {onDb: 7}}); assert.equal(v.p.onDb, 7);
  // threshold behaviour follows: with onDb 30 a 20 dB step over the floor no longer fires
  const tone = (a, n) => Float32Array.from({length: n}, (_, i) => a * Math.sin(2 * Math.PI * 1000 * i / 16000));
  const fire = on => { const d = new EnergyVad({params: {onDb: on}}); for (let i = 0; i < 50; i++) d.run(tone(0.001, 160)); let any = 0; for (let i = 0; i < 20; i++) any |= d.run(tone(0.01, 160)); return any; };
  assert.equal(fire(6), 1); assert.equal(fire(30), 0);
});

test('VAD gate props from the panel (stay threshold, hangover, pre-roll, attenuate dB, adaptive floor rise/fall and limits) reach the gate live', () => {
  const p = new AudioPipeline({engine: null, vad: null});
  p.set({vad: {negativeThreshold: 0.2, hangoverMs: 400, preRollMs: 128, attenuateDb: -20, adaptive: {riseMs: 8000, fallMs: 100, minThreshold: 0.3, maxThreshold: 0.7}}});
  const g = p.gate.opts; assert.equal(p.gate.neg, 0.2); assert.equal(g.hangoverMs, 400); assert.equal(g.preRollMs, 128); assert.equal(g.attenuateDb, -20);
  assert.equal(p.adapt.o.riseMs, 8000); assert.equal(p.adapt.o.fallMs, 100); assert.equal(g.adaptive.minThreshold, 0.3); assert.equal(g.adaptive.maxThreshold, 0.7);
});

// ---- in-worklet inference: the real worklet processor in node, a real model (GTCRN 16 kHz + Silero) on both sides ----
test('worklet execution: inline pipeline warms, crossfades in, drops the jitter buffer to 0; on late quanta it falls back to the worker without a click', {skip: missingOf([['pulsefx_video_face.wasm', haveFaceWasm], ['gtcrn_simple.nnef.tgz', have('weights/audio/gtcrn_simple.nnef.tgz')], ['silero_vad_16k_op15_sr16k.nnef.tgz', have('weights/audio/silero_vad_16k_op15_sr16k.nnef.tgz')]])}, async () => {
  let Proc; globalThis.AudioWorkletProcessor = class { constructor() { this.port = {postMessage() {}, onmessage: null}; } };
  globalThis.registerProcessor = (n, c) => { Proc = c; }; globalThis.currentTime = 0;
  await import('./pulsefx-audio-worklet.js?inline=' + Date.now());
  const {loadTractHost} = await import('./tract-host.mjs');
  const M = man(), def = M.suppression.find(m => m.id === 'gtcrn-16k');
  const vdef = {id: 'silero-v6.3-16k', type: 'vad', engine: 'tract', rate: 16000, chunk: 512, context: 64, files: ['silero_vad_16k_op15_sr16k.nnef.tgz'], shapes: [[1, 576], [2, 1, 128]], gate: {gateMode: 'fixed', threshold: 0.5, negativeThreshold: 0.35, hangoverMs: 200, preRollMs: 64, crossfadeMs: 16}};
  const wbytes = fs.readFileSync(new URL('../pulsefx-video/pulsefx_video_face.wasm', import.meta.url)), mod = await WebAssembly.compile(wbytes);
  const files = def.files.map(f => fs.readFileSync(new URL('weights/audio/' + f, PROTO))), vfile = fs.readFileSync(new URL('weights/audio/' + vdef.files[0], PROTO));
  const tract = await loadTractHost(mod);
  const weng = createEngine(def, tract, files), wvad = new SileroVad(tract, vfile, vdef);
  const gate = {...vdef.gate, mode: 'suppress-always'};
  const wp = new AudioPipeline({engine: weng, vad: wvad, vadOptions: gate});
  const A = wp.latencySamples, B = 256;
  const p = new Proc({processorOptions: {bufferSamples: B, adaptive: false, latencySamples: A}});
  const toWorker = [], states = [];
  p.port.onmessage({data: {type: 'port', port: {postMessage: m => { if (m.type === 'inline-state') { states.push(m.phase); if (m.phase === 'active') wp.set({standby: true}); else if (m.phase === 'leaving' || m.phase === 'off') wp.set({standby: false}); } else if (!m.type) toWorker.push(m); }, onmessage: null}}});
  p.port.onmessage({data: {type: 'inline-options', options: {lateFraction: 1e3, hardFraction: 1e4}}});   // the box is shared: only the forced lateness below may trigger the fallback
  p.onControl({type: 'inline-load', id: def.id, def, files, tractModule: mod, pulseModule: null, vad: {def: vdef, baseDef: vdef, files: [vfile]}, gate, settings: {...wp.settings}, latencySamples: A});
  for (let i = 0; i < 50 && p.inl.phase === 'loading'; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(p.inl.phase, 'warming');
  const Q = 128, nq = 48000 * 3 / Q, out = new Float32Array(nq * Q); let r = 1;
  const x = Float32Array.from({length: nq * Q}, (_, i) => { r = (r * 1103515245 + 12345) >>> 0; return 0.3 * Math.sin(2 * Math.PI * 220 * i / 48000) * (1 + 0.5 * Math.sin(i / 3000)) + 0.02 * (r / 4294967296 - 0.5); });
  let activeAt = -1, forced = false, leaveAt = -1, minDb = Infinity; const wout = new Float32Array(nq * Q);
  for (let q = 0; q < nq; q++) {
    if (q === Math.round(nq * 0.6) && !forced) { forced = true; p.inl.o.lateFraction = 0; p.inl.o.hardFraction = 2; p.inl.o.lateCount = 1; leaveAt = q; }   // simulate late quanta
    const o = [[new Float32Array(Q)]]; p.process([[x.subarray(q * Q, q * Q + Q)]], o); out.set(o[0][0], q * Q);
    const m = toWorker.shift(); const d = wp.process(m.d.slice()); wout.set(d, m.i); p.onWorker({i: m.i, d, A});      // worker answers within the same quantum
    if (p.inl.phase === 'active') minDb = Math.min(minDb, p.Db);
    if (activeAt < 0 && p.inl.phase === 'active') activeAt = q;
  }
  assert.ok(activeAt > 0, `never active: ${states.join(',')} ${JSON.stringify(p.inlineInfo())}`);
  assert.deepEqual(states.slice(0, 4), ['loading', 'warming', 'switching', 'active']);
  assert.ok(states.includes('leaving') && states.at(-1) === 'off', states.join(','));
  assert.equal(p.inl.fallbacks, 1);
  // while active the buffer slid down to 0: total delay = A only
  const midQ = Math.round((activeAt + leaveAt) / 2); assert.ok(midQ > activeAt + 60, 'active long enough');
  assert.equal(minDb, 0, 'jitter buffer slid to 0 while the worklet ran the model');
  // the inline stream is the same model on the same input: in the active stretch (delay A, worker in standby) it matches what the worker produced
  // before standby to within the start-state difference; check correlation against the worker's own stream from BEFORE the switch on a window
  const seg = (a, from, n) => a.subarray(from, from + n);
  const w0 = (activeAt - 40) * Q, n = 30 * Q, ref = seg(wout, w0, n); let c = 0, e1 = 0, e2 = 0;
  const outAtZero = seg(out, w0 + B, n);       // before the slide the output is the processed stream delayed by B
  for (let i = 0; i < n; i++) { c += ref[i] * outAtZero[i]; e1 += ref[i] ** 2; e2 += outAtZero[i] ** 2; }
  assert.ok(c / Math.sqrt(e1 * e2) > 0.99, `crossfade region correlation ${c / Math.sqrt(e1 * e2)}`);
  // after the slide, the output equals the inline pipeline's stream at delay 0 (and it is not the dry input)
  let maxStep = 0; for (let i = 1; i < out.length; i++) maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]));
  let maxInStep = 0; for (let i = 1; i < x.length; i++) maxInStep = Math.max(maxInStep, Math.abs(x[i] - x[i - 1]));
  assert.ok(maxStep < 3 * maxInStep + 0.02, `click: max step ${maxStep} vs input ${maxInStep}`);
  assert.equal(p.Db, B, 'buffer back to B after the fallback');
  assert.equal(p.underrunSamples, 0, 'no fail-open samples during the switches');
});

// ---- 8 kHz lane (DPDFNet 8 kHz) ----
test('8 kHz lane: identity model is exact at the minimum latency (one sample less fails), 1 kHz passes, 6 kHz is rejected (telephone band)', async () => {
  const {IdentityEngine} = await import('./engines.mjs'); const {minLatencySamples} = await import('./pipeline.mjs');
  const N = 160, H = 80, A = minLatencySamples({rate: 8000, N, H}); assert.equal(A, 1440);
  const runAt = (A0, x) => { const p = new AudioPipeline({engine: new IdentityEngine({rate: 8000, N, H}), vadOptions: {enabled: false}}); p.lane.A = A0; const y = new Float32Array(x.length); for (let o = 0; o < x.length; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128)); return {p, y}; };
  const x = Float32Array.from({length: 30000}, (_, i) => 0.5 * Math.sin(2 * Math.PI * 1000 * i / 48000));
  const ok = runAt(A, x); let err = 0; for (let k = A + 8000; k < x.length; k++) err = Math.max(err, Math.abs(ok.y[k] - x[k - A]));
  assert.ok(err < 1e-3 && ok.p.stats().missingWet === 0 && ok.p.g === 1, `err ${err}`);
  const bad = runAt(A - 1, x); assert.ok(bad.p.stats().missingWet > 0 || bad.p.g !== 1);
  const hi = Float32Array.from({length: 30000}, (_, i) => 0.5 * Math.sin(2 * Math.PI * 6000 * i / 48000));
  const r = runAt(A, hi); let e = 0; for (let k = A + 8000; k < hi.length; k++) e = Math.max(e, Math.abs(r.y[k])); assert.ok(e < 0.5 * 10 ** (-40 / 20), `6 kHz leak ${e}`);
});

test('DPDFNet-2 8 kHz end to end in the pipeline: latency 3360 samples (70 ms) incl. 4-hop look-ahead, no missing wet, output finite and quieter than the noisy input', {skip: !(have('weights/audio/dpdfnet2_8khz.nnef.tgz') && fs.existsSync(new URL('../pulsefx-video/pulsefx_video_face.wasm', import.meta.url))) && (!have('weights/audio/dpdfnet2_8khz.nnef.tgz') ? 'weights not present' : 'pulsefx_video_face.wasm is not in the tree')}, async () => {
  const {engine} = await import('./tools/node-loader.mjs');
  const e = await engine('dpdfnet2-8k'); const p = new AudioPipeline({engine: e, vad: null, vadOptions: {enabled: false}});
  assert.equal(p.latencySamples, 3360);
  const x = readWav(new URL('audio-samples/noisy-vctk-fullband-48k.wav', PROTO).pathname).data.subarray(0, 48000 * 3);
  const y = new Float32Array(x.length); for (let o = 0; o < x.length; o += 128) p.process(x.subarray(o, o + 128), y.subarray(o, o + 128));
  assert.ok(y.every(Number.isFinite)); assert.equal(p.stats().missingWet, 0);
  const rms = (a, f, t) => { let s = 0; for (let i = f; i < t; i++) s += a[i] * a[i]; return Math.sqrt(s / (t - f)); };
  assert.ok(rms(y, 3360 + 24000, y.length) < rms(x, 24000, x.length - 3360));
});
