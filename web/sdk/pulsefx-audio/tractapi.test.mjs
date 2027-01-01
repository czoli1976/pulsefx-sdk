// sonos/tract#3576 (Istft + OLA) and #3584 (OpState export / import / reset) as the audio path uses them: tract-host.mjs `istft`,
// session `saveState` / `loadState` / `spawn`, and the engines' snapshots. Runs on the shipped wasm (samples/playground/wasm), Node.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {readWav} from './tools/wav.mjs';

const PROTO = new URL('../../samples/playground/', import.meta.url);
const have = p => fs.existsSync(new URL(p, PROTO));
const haveWasm = fs.existsSync(new URL('../pulsefx-video/pulsefx_video_face.wasm', import.meta.url)) && fs.existsSync(new URL('./pulsefx_audio.wasm', import.meta.url));
const L = () => import('./tools/node-loader.mjs');

const W = {hann: n => i => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n), 'sqrt-hann': n => i => Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / n)),
  vorbis: n => i => { const s = Math.sin(Math.PI * (i + 0.5) / n); return Math.sin(0.5 * Math.PI * s * s); }};
/** f64 reference of what the JS glue did before: numpy irfft (1/N; x N for scale-n) * window, overlap-add, x olaNorm (1 / sum w^2) for window-product. */
function reference(frames, n, h, window, norm) {
  const w = W[window](n), F = n / 2 + 1, acc = new Float64Array((frames.length - 1) * h + n);
  for (let t = 0; t < frames.length; t++) for (let i = 0; i < n; i++) {
    const s = frames[t]; let v = s[0] + s[2 * (F - 1)] * (i % 2 ? -1 : 1);
    for (let k = 1; k < F - 1; k++) { const a = 2 * Math.PI * k * i / n; v += 2 * (s[2 * k] * Math.cos(a) - s[2 * k + 1] * Math.sin(a)); }
    acc[t * h + i] += (norm === 'scale-n' ? v : v / n) * w(i);
  }
  const g = Float64Array.from({length: h}, (_, p) => { if (norm !== 'window-product') return 1; let q = 0; for (let k = p; k < n; k += h) q += w(k) ** 2; return 1 / q; });
  return acc.map((v, i) => v * g[i % h]);
}

test('Tract Istft (fx_load_istft) matches the old JS synthesis + OLA formulas: Hann / sqrt-Hann / Vorbis, all norms, N 320 / 512 / 960 / 1024', {skip: !haveWasm && 'wasm not present'}, async () => {
  const {tract, pulse} = await L(); const hosts = [await tract(), await pulse()];
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) - 0.5;
  for (const host of hosts) for (const n of [320, 512, 960, 1024]) for (const [window, norm] of [['hann', 'window-product'], ['sqrt-hann', 'window-product'], ['vorbis', 'none'], ['vorbis', 'scale-n']]) {
    const h = n / 2, frames = Array.from({length: 6}, () => Float32Array.from({length: n + 2}, rnd)), ref = reference(frames, n, h, window, norm);
    const s = host.istft({nfft: n, hop: h, window, norm}); let md = 0, peak = 0;
    for (let t = 0; t < frames.length; t++) { const y = s.push(frames[t]); if (t === 0) continue;       // hop 0 has half a window cover
      for (let i = 0; i < h; i++) { md = Math.max(md, Math.abs(y[i] - ref[t * h + i])); peak = Math.max(peak, Math.abs(ref[t * h + i])); } }
    s.drop(); assert.ok(md <= 2e-6 * Math.max(1, peak), `${n} ${window} ${norm}: max |diff| ${md} (peak ${peak})`);
  }
});

test('Istft session state: saveState / loadState into a spawn()ed session continues identically; another plan is rejected; reset == fresh', {skip: !haveWasm && 'wasm not present'}, async () => {
  const t = await (await L()).tract(), n = 512, h = 256;
  const fr = Array.from({length: 8}, (_, j) => Float32Array.from({length: n + 2}, (_, i) => Math.sin(i * 0.1 + j)));
  const a = t.istft({nfft: n, hop: h, window: 'hann', norm: 'window-product'});
  for (const f of fr.slice(0, 4)) a.push(f);
  const snap = a.saveState(), b = a.spawn(); b.loadState(snap);
  for (const f of fr.slice(4)) assert.deepEqual(Array.from(a.push(f)), Array.from(b.push(f)));
  const other = t.istft({nfft: n, hop: h, window: 'hann', norm: 'window-product'});
  assert.throws(() => other.loadState(snap), /another plan/);
  const fresh = a.spawn(); a.reset();
  for (const f of fr.slice(0, 3)) assert.deepEqual(Array.from(a.push(f)), Array.from(fresh.push(f)));
  a.freeState(snap); [a, b, other, fresh].forEach(s => s.drop());
});

const clip = () => readWav(new URL('audio-samples/noisy-speech-48k.wav', PROTO).pathname).data;
for (const id of ['gtcrn-16k', 'dfn3-48k']) {
  test(`${id}: engine snapshot on real audio (Tract export/import of the pulsed graphs and the Istft tail + JS caches) resumes bit-exactly; clearState == a fresh engine`, {skip: !(haveWasm && have('weights/audio/' + (id === 'dfn3-48k' ? 'dfn3_enc.nnef.tgz' : 'gtcrn_simple.nnef.tgz'))) && (!have('weights/audio/' + (id === 'dfn3-48k' ? 'dfn3_enc.nnef.tgz' : 'gtcrn_simple.nnef.tgz')) ? 'weights not present' : 'wasm not present')}, async () => {
    const {engine} = await L(), x = clip(), e = await engine(id), N = e.N, H = e.H;
    const frame = t => x.subarray(48000 + t * H, 48000 + t * H + N);
    for (let t = 0; t < 40; t++) e.process(frame(t));
    const snap = e.saveState(), first = [];
    for (let t = 40; t < 70; t++) first.push(Array.from(e.process(frame(t))));
    e.loadState(snap);
    for (let t = 40; t < 70; t++) assert.deepEqual(Array.from(e.process(frame(t))), first[t - 40], `hop ${t} after loadState`);
    const other = await engine(id);               // a separately loaded engine: same model, another plan
    assert.throws(() => other.loadState(snap), /another plan/);
    e.freeState(snap); e.clearState(); other.clearState();
    for (let t = 0; t < 20; t++) assert.deepEqual(Array.from(e.process(frame(t))), Array.from(other.process(frame(t))), `hop ${t} after clearState`);
    e.drop(); other.drop();
  });
}

test('engines: spectral engines emit finished hops (hopOut), DTLN still returns its N-sample OLA contribution; the JS irfft is gone', async () => {
  const src = fs.readFileSync(new URL('./engines.mjs', import.meta.url), 'utf8'), dsp = fs.readFileSync(new URL('./dsp.mjs', import.meta.url), 'utf8'), d3 = fs.readFileSync(new URL('./dfn3.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(dsp, /irfft\(/); assert.doesNotMatch(src + d3, /fft\.irfft|synthWin|_ola\(|owing/);
  assert.match(src, /istft\(\{nfft: this\.N, hop: this\.H, \.\.\.synth\}\)/); assert.match(d3, /window: 'vorbis', norm: 'scale-n'/);
});
