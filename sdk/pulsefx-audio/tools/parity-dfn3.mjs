// DeepFilterNet3 glue parity: our JS glue (dfn3.mjs) + sdk/pulsefx-audio/pulsefx_audio.wasm vs the official `deep-filter` CLI (libDF tract runtime).
//   node parity-dfn3.mjs <input-float32.wav> <refdir> [<input2.wav> <refdir2> ...] [--write]
// <refdir>/<variant>/<input name> = deep-filter output for each variant below (run without -D, so the raw stream keeps libDF's 1440-sample delay).
// The CLI writes PCM16, so the comparison floor is quantisation (1 LSB = 3.05e-5). Pass: every variant max |diff| <= 4 LSB AND
// error-to-signal <= -60 dB. --write stores the result in models.json and enables dfn3-48k only on a pass.
import fs from 'node:fs';
import path from 'node:path';
import {readWav} from './wav.mjs';
import {loadTractHost as loadTractPulse} from '../tract-host.mjs';
import {Dfn3Engine} from '../dfn3.mjs';
import {loadManifest, saveManifest} from './manifest-io.mjs';
const args = process.argv.slice(2).filter(a => a !== '--write'), write = process.argv.includes('--write');
const pairs = []; for (let i = 0; i + 1 < args.length; i += 2) pairs.push([args[i], args[i + 1]]);
const LSB = 1 / 32768, MAX_LSB = 4, MAX_ESR = -60;
export const VARIANTS = {
  def: {}, pf: {postFilterBeta: 0.02}, pf10: {postFilterBeta: 0.1}, al12: {attenLimDb: 12},
  thr: {minDbThresh: -10, maxDbErbThresh: 30, maxDbDfThresh: 20}, mix: {postFilterBeta: 0.02, attenLimDb: 18, minDbThresh: -10, maxDbErbThresh: 30, maxDbDfThresh: 20},
};
const PROTO = new URL('../../../samples/playground/', import.meta.url);
const m = loadManifest(); const def = m.models.find(d => d.id === 'dfn3-48k');
const files = ['dfn3_enc.nnef.tgz', 'dfn3_erb_dec.nnef.tgz', 'dfn3_df_dec.nnef.tgz'].map(f => fs.readFileSync(new URL('weights/audio/' + f, PROTO)));
const pulse = await loadTractPulse(fs.readFileSync(new URL('../pulsefx_audio.wasm', import.meta.url)));
const results = {};
for (const [inPath, refDir] of pairs) { const x = readWav(inPath).data;
for (const [name, params] of Object.entries(VARIANTS)) {
  const key = path.basename(inPath) + ':' + name;
  const refFile = path.join(refDir, 'ref_' + name, path.basename(inPath)); if (!fs.existsSync(refFile)) { console.log('skip', name); continue; }
  const ref = readWav(refFile).data;
  const t0 = performance.now(); const e = new Dfn3Engine({...def, params}, pulse, files); const loadMs = performance.now() - t0;
  const N = e.N, H = e.H, frame = new Float32Array(N), acc = new Float64Array(N), y = new Float32Array(x.length), ms = [], lsnrs = [];
  for (let t = 0; t * H + H <= x.length; t++) {
    frame.copyWithin(0, H); frame.set(x.subarray(t * H, t * H + H), N - H);       // libDF analysis_mem: previous N-H samples + the new hop
    const a = performance.now(); const o = e.process(frame); ms.push(performance.now() - a); lsnrs.push(e.lsnr);
    y.set(o, t * H);                                                                // H finished samples (Tract Istft OLA)
  }
  const n = Math.min(y.length, ref.length); let md = 0, at = 0, sq = 0, rs = 0, within1 = 0;
  for (let i = 0; i < n; i++) { const q = Math.max(-1, Math.min(32767 / 32768, y[i])); const d = Math.abs(q - ref[i]); if (d > md) { md = d; at = i; } if (d <= 1.01 * LSB) within1++; sq += d * d; rs += ref[i] ** 2; }
  ms.sort((a, b) => a - b);
  const r = {params, samples: n, maxAbsDiff: +md.toExponential(2), maxLsb: +(md / LSB).toFixed(2), at, errToSignalDb: +(10 * Math.log10(sq / rs + 1e-30)).toFixed(1), within1LsbPct: +(100 * within1 / n).toFixed(3),
    stages: e.stageCounts, lsnrRange: [Math.min(...lsnrs), Math.max(...lsnrs)].map(v => +v.toFixed(1)), loadMs: +loadMs.toFixed(0), medianHopMs: +ms[ms.length >> 1].toFixed(3), p95HopMs: +ms[Math.floor(ms.length * 0.95)].toFixed(3)};
  r.pass = r.maxLsb <= MAX_LSB && r.errToSignalDb <= MAX_ESR; results[key] = r; e.drop();
  console.log(key, JSON.stringify(r));
}}
const pass = Object.keys(results).length === pairs.length * Object.keys(VARIANTS).length && Object.values(results).every(r => r.pass);
console.log(JSON.stringify({pass}));
if (write) {
  const worst = Object.values(results).reduce((a, r) => Math.max(a, r.maxLsb), 0), esr = Object.values(results).reduce((a, r) => Math.max(a, r.errToSignalDb), -999);
  const st = Object.values(results).reduce((a, r) => { for (const k in r.stages) a[k] = (a[k] || 0) + r.stages[k]; return a; }, {});
  def.parity = `waveform vs official deep-filter 0.5.6 CLI (PCM16 output, so 1 LSB = 3.05e-5): ${pairs.length} clips x ${Object.keys(VARIANTS).length} control settings (defaults, post-filter 0.02 / 0.1, atten-lim 12 dB, thresholds -10/30/20, mixed); worst max |diff| ${worst} LSB, worst error-to-signal ${esr} dB; frames per stage over all runs ${JSON.stringify(st)}; JS glue + Tract pulse wasm (node, box), 28 Nov 2026`;
  if (pass) { delete def.enabled; delete def.reason; } else { def.enabled = false; def.reason = `parity failed: worst ${worst} LSB / ${esr} dB`; }
  saveManifest(m); console.log('models.json updated');
}
