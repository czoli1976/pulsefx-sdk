// End-to-end node check of every ENABLED suppression model through the real AudioPipeline (48 kHz in/out, own resampler, own latency, no VAD gate):
// latency A, alignment of output with the (delayed) clean reference, noise reduction in the noise-only lead-in, speech correlation, per-hop model time.
// Timings are node/V8 + Tract wasm on the BOX CPU (shared VM, no GPU), not a browser.  node pipeline-e2e.mjs [id ...]
import fs from 'node:fs';
import {readWav} from './wav.mjs';
import {engine} from './node-loader.mjs';
import {loadManifest} from './manifest-io.mjs';
import {AudioPipeline} from '../pipeline.mjs';
const S = '/workspace/fx-demo3/prototype/audio-samples/';
const noisy = readWav(S + 'noisy-vctk-fullband-48k.wav').data, clean = readWav(S + 'clean-vctk-fullband-48k.wav').data;
const n = Math.min(noisy.length, 48000 * 12);
const rms = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
const db = v => 20 * Math.log10(v + 1e-12);
const ids = process.argv.slice(2).length ? process.argv.slice(2) : loadManifest().models.filter(m => m.type === 'ns' && m.enabled !== false).map(m => m.id);
const rows = [];
for (const id of ids) {
  const e = await engine(id), p = new AudioPipeline({engine: e, vad: null, vadOptions: {enabled: false}});
  const y = new Float32Array(n); for (let o = 0; o + 128 <= n; o += 128) p.process(noisy.subarray(o, o + 128), y.subarray(o, o + 128));
  const A = p.latencySamples;
  // alignment: best integer lag of y against the clean reference around A (search +-96 samples), over speech region
  const a0 = 48000 * 3, a1 = n - 4800; let best = 0, bc = -1;
  for (let d = -96; d <= 96; d++) { let c = 0, ny = 0, nc = 0; for (let k = a0; k < a1; k++) { const yy = y[k], cc = clean[k - A + d]; c += yy * cc; ny += yy * yy; nc += cc * cc; } c /= Math.sqrt(ny * nc) + 1e-12; if (c > bc) { bc = c; best = d; } }
  const lead0 = 4800, lead1 = 48000 * 1.4 | 0;                                   // noise-only lead-in (1.5 s)
  const st = p.stats();
  rows.push({id, rate: e.rate, latencyMs: +(A / 48).toFixed(2), alignOffsetSamples: best, corrWithClean: +bc.toFixed(3), noiseLeadInDb: {in: +db(rms(noisy, lead0, lead1)).toFixed(1), out: +db(rms(y, lead0 + A, lead1 + A)).toFixed(1)},
    hopMs: +(1000 * e.H / e.rate).toFixed(2), modelMs: st.model.modelMs, frameMs: st.model.frameMs, missingWet: p.missingWet});
  e.drop();
}
for (const r of rows) console.log(JSON.stringify(r));
