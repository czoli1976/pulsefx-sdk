// Engine-level check against the research references: run an engine over the gtcrn repo's mix.wav with the
// Python reference framing (centre reflect pad), overlap-add with the same normalisation, compare to native tract wav.
import fs from 'node:fs';
import {readWav} from './wav.mjs';
import {engine} from './node-loader.mjs';
const W = '/workspace/fx-audio-check/';
export async function runRef(id, x, padRight) {
  const e = await engine(id); const N = e.N, H = e.H;
  const pr = padRight ? H : 0; const xr = new Float32Array(x.length + pr); xr.set(x);
  const xp = new Float32Array(xr.length + N); const h = N / 2;
  for (let i = 0; i < h; i++) xp[i] = xr[h - i];
  xp.set(xr, h); for (let i = 0; i < h; i++) xp[h + xr.length + i] = xr[xr.length - 2 - i];
  const nf = 1 + Math.floor((xp.length - N) / H); const y = new Float64Array((nf - 1) * H + N), ws = new Float64Array(y.length);
  if (e.hopOut) {                     // spectral engines emit finished hops (Tract Istft: OLA / running sum of w^2 == y / ws below)
    const s = new Float32Array(nf * H); for (let f = 0; f < nf; f++) s.set(e.process(xp.subarray(f * H, f * H + N)), f * H);
    const out = new Float32Array(x.length); out.set(s.subarray(h, Math.min(s.length, h + x.length))); e.drop(); return out;
  }
  const w = e.win;
  for (let f = 0; f < nf; f++) { const o = e.process(xp.subarray(f * H, f * H + N)); for (let i = 0; i < N; i++) { y[f * H + i] += o[i]; ws[f * H + i] += w ? w[i] * w[i] : 1; } }
  const out = new Float32Array(x.length); for (let i = 0; i < x.length; i++) out[i] = y[h + i] / Math.max(ws[h + i], 1e-8);
  e.drop(); return out;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const mix = readWav(W + 'repo-gtcrn/test_wavs/mix.wav').data;
  const cmp = (a, b) => { let m = 0, p = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) { m = Math.max(m, Math.abs(a[i] - b[i])); p = Math.max(p, Math.abs(b[i])); } return `maxdiff ${m.toExponential(2)} peak ${p.toFixed(3)}`; };
  const g = await runRef('gtcrn-16k', mix, false); console.log('gtcrn vs native tract wav', cmp(g, readWav(W + 'work/gtcrn_enh_gtcrn_simple_cpu.wav').data));
  const ref48 = readWav(W + 'work/fe_k48_t_cpu.wav'); console.log('fe ref rate', ref48.rate, ref48.data.length);
}
