// Earshot wasm wrapper vs the native earshot 2.0.0 crate (same Detector, native build, runtime SIMD) on the page's noisy full-band clip (first 10 s, 16 kHz).
//   node parity-earshot.mjs [--write]   (needs /tmp/parity/in16.f32 from make-parity-input.py and /tmp/parity/earshot.native.f32 from earshot-wasm/native-ref)
import fs from 'node:fs';
import {EarshotVad} from '../engines.mjs';
import {loadManifest, saveManifest} from './manifest-io.mjs';
const f32 = p => { const b = fs.readFileSync(p); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
const x = f32('/tmp/parity/in16.f32'), ref = f32('/tmp/parity/earshot.native.f32');
const v = await EarshotVad.load(fs.readFileSync(new URL('../../../prototype/wasm/fx_earshot.wasm', import.meta.url)), {id: 'earshot-v2'});
const n = Math.floor(x.length / 256), pw = v.runFrames(x.subarray(0, n * 256));
v.reset(); const ps = new Float32Array(n); const ms = [];
for (let i = 0; i < n; i++) { ps[i] = v.run(x.subarray(i * 256, (i + 1) * 256)); ms.push(v.lastMs * 1000); }
let md = 0, md2 = 0, flips = 0; for (let i = 0; i < n; i++) { md = Math.max(md, Math.abs(pw[i] - ref[i])); md2 = Math.max(md2, Math.abs(ps[i] - ref[i])); if ((pw[i] >= 0.5) !== (ref[i] >= 0.5)) flips++; }
const t = performance.now(), R = 2000; for (let r = 0; r < R; r++) v.runFrames(x.subarray(0, n * 256)); const perFrameUs = (performance.now() - t) / R / n * 1000;
const res = {frames: n, refFrames: ref.length, maxAbsDiffBatch: md, maxAbsDiffPerFrame: md2, decisionFlipsAt0_5: flips, perFrameMedianUs_run: +ms.sort((a, b) => a - b)[ms.length >> 1].toFixed(2), perFrameUs_batch: +perFrameUs.toFixed(2),
  speechFramesAt0_5: Array.from(ref).filter(p => p >= 0.5).length};
console.log(JSON.stringify(res));
const pass = n === ref.length && md < 5e-4 && flips === 0;   // output is Q15 fixed-point: the native AVX2 path and wasm simd128 round differently by a few LSB (1 LSB = 3.05e-5) console.log('EARSHOT parity', pass ? 'PASS' : 'FAIL');
if (process.argv.includes('--write')) {
  const m = loadManifest(), d = m.models.find(e => e.id === 'earshot-v2');
  d.parity = `probability vs the native earshot 2.0.0 crate: max |diff| ${md.toExponential(1)} over ${n} frames (10 s), ${flips} decision flips at 0.5; wasm (node)`;
  if (pass) { delete d.enabled; delete d.reason; } else { d.enabled = false; d.reason = `parity failed: max |diff| ${md.toExponential(1)}`; }
  saveManifest(m);
}
