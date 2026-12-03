// Tract-vs-reference parity of an pulsefx-audio engine, end to end through the page's own JS glue (windowing, FFT, state, ISTFT, overlap-add).
//   node parity-engine.mjs <model-id> <ref.f32> <input.f32> [--write]
// ref.f32 = the official reference implementation's committed output stream at the model's native rate, input.f32 = the exact input it
// was fed (raw float32, native rate). The engine is driven frame by frame with the reference's own framing: frame t = x[t*H .. t*H+N),
// output[t*H .. (t+1)*H) = first H samples of the overlap-add accumulator (what dpdfnet.StreamEnhancer commits). --write stores the
// result in models.json (`parity`) and sets `enabled` only when the waveform diff is below the threshold; otherwise leaves it disabled with the reason.
import fs from 'node:fs';
import {engine} from './node-loader.mjs';
import {loadManifest, saveManifest} from './manifest-io.mjs';
const [id, refPath, inPath] = process.argv.slice(2, 5), write = process.argv.includes('--write');
const THRESH = 1e-4;                                             // max |waveform diff| (float32 full scale 1.0)
const f32 = p => { const b = fs.readFileSync(p); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
const x = f32(inPath), ref = f32(refPath);
const e = await engine(id); const N = e.N, H = e.H;
const nf = Math.floor((x.length - N) / H) + 1, acc = new Float64Array(N), y = new Float32Array(nf * H), ms = [];
for (let t = 0; t < nf; t++) {
  const t0 = performance.now(); const o = e.process(x.subarray(t * H, t * H + N)); ms.push(performance.now() - t0);
  if (e.hopOut) { y.set(o, t * H); continue; }                    // spectral engines: H finished samples (Tract Istft OLA)
  for (let i = 0; i < N; i++) acc[i] += o[i];
  for (let i = 0; i < H; i++) y[t * H + i] = acc[i];
  acc.copyWithin(0, H); acc.fill(0, N - H);
}
const n = Math.min(y.length, ref.length); let md = 0, peak = 0, at = 0, sq = 0, rs = 0;
for (let i = 0; i < n; i++) { const d = Math.abs(y[i] - ref[i]); if (d > md) { md = d; at = i; } peak = Math.max(peak, Math.abs(ref[i])); sq += (y[i] - ref[i]) ** 2; rs += ref[i] ** 2; }
ms.sort((a, b) => a - b);
const res = {id, frames: nf, samples: n, refLen: ref.length, jsLen: y.length, maxAbsDiff: md, at, refPeak: peak, errToSignalDb: 10 * Math.log10(sq / rs + 1e-30), medianFrameMs: ms[ms.length >> 1], p95FrameMs: ms[Math.floor(ms.length * 0.95)], pass: md <= THRESH && y.length === ref.length};
console.log(JSON.stringify(res));
if (write) {
  const m = loadManifest(); const def = m.models.find(d => d.id === id);
  def.parity = `waveform vs official reference: max |diff| ${md.toExponential(1)} (peak ${peak.toFixed(2)}), ${nf} frames, ${(nf * H / e.rate).toFixed(1)} s; JS glue + Tract wasm (node)`;
  if (res.pass) { delete def.enabled; delete def.reason; } else { def.enabled = false; def.reason = `parity failed: max |diff| ${md.toExponential(1)} > ${THRESH}`; }
  saveManifest(m);
}
e.drop();
