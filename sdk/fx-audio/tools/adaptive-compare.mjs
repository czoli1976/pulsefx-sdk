// Fixed vs adaptive gate on the real Silero v6.3 (Tract wasm in node, box) over the VCTK full-band clip with its noise scaled.
// Usage: node tools/adaptive-compare.mjs [json]. Reference speech frames = 32 ms frames of the CLEAN speech within 35 dB of its loudest frame
// (a crude energy reference, not a hand label). Decisions are the gate state after each Silero chunk (hangover included).
//  recall    = share of reference-speech chunks the gate is in 'speech'   (higher is better)
//  falseOpen = share of chunks that are >= 300 ms from any reference speech where the gate is in 'speech' (lower is better)
import {readWav} from './wav.mjs';
import {vad, PROTO} from './node-loader.mjs';
import {AudioPipeline} from '../pipeline.mjs';
import {IdentityEngine} from '../engines.mjs';
const rd = f => readWav(new URL('audio-samples/' + f, PROTO).pathname).data;
const clean = rd('clean-vctk-fullband-48k.wav'), noisy = rd('noisy-vctk-fullband-48k.wav'), n = Math.min(clean.length, noisy.length);
const noise = Float32Array.from({length: n}, (_, i) => noisy[i] - clean[i]);
const rms = (a, s, e) => { let t = 0; for (let i = s; i < e; i++) t += a[i] * a[i]; return Math.sqrt(t / Math.max(1, e - s)); };
const db = x => 20 * Math.log10(x + 1e-12);
const V = await vad('silero-v6.3-16k');
const CH = 1536;                                   // 32 ms at 48 kHz
const nch = Math.floor(n / CH), lv = Array.from({length: nch}, (_, i) => rms(clean, i * CH, (i + 1) * CH)), top = Math.max(...lv);
const ref = lv.map(v => db(v) > db(top) - 35);
const far = ref.map((_, i) => { for (let k = Math.max(0, i - 10); k <= Math.min(nch - 1, i + 10); k++) if (ref[k]) return false; return true; });
const speechRms = db(rms(clean, 0, n)), noiseRms = db(rms(noise, 0, n));
function runCase(mix, opts) {
  V.reset(); const p = new AudioPipeline({engine: new IdentityEngine({rate: 48000, N: 1024, H: 512}), vad: V, vadOptions: opts});
  const st = []; const upd = p.gate.update.bind(p.gate); p.gate.update = (...a) => { const r = upd(...a); st.push(r.state === 'speech'); return r; };
  const y = new Float32Array(mix.length); for (let o = 0; o < mix.length; o += 128) p.process(mix.subarray(o, o + 128), y.subarray(o, o + 128));
  const a = p.stats().vad.adaptive, m = Math.min(st.length, nch); let rs = 0, rh = 0, fs = 0, fh = 0;
  for (let i = 0; i < m; i++) { if (ref[i]) { rs++; if (st[i]) rh++; } if (far[i]) { fs++; if (st[i]) fh++; } }
  return {recall: rh / rs, falseOpen: fh / Math.max(1, fs), onsets: p.gate.onsets, floorDb: a?.floorDb, speechDb: a?.speechDb, shift: a?.shift, threshold: a?.threshold, refChunks: rs, farChunks: fs};
}
const rows = [];
for (const talkerDb of [0, -20]) for (const noiseDb of [-10, 0, 10, 20]) {
  const gs = 10 ** (talkerDb / 20), gn = 10 ** (noiseDb / 20) * gs;
  const mix = Float32Array.from({length: n}, (_, i) => Math.max(-1, Math.min(1, gs * clean[i] + gn * noise[i])));
  const snr = speechRms - noiseRms - noiseDb;
  for (const [name, opts] of [['fixed', {}], ['adaptive', {gateMode: 'adaptive'}]]) rows.push({talkerDb, noiseDb, snrDb: +snr.toFixed(1), gate: name, ...runCase(mix, opts)});
}
if (process.argv[2] === 'json') console.log(JSON.stringify(rows));
else {
  console.log(`clip: VCTK full-band, ${(n / 48000).toFixed(1)} s, speech ${speechRms.toFixed(1)} dBFS rms, noise ${noiseRms.toFixed(1)} dBFS rms (file SNR ${(speechRms - noiseRms).toFixed(1)} dB); reference speech chunks ${ref.filter(Boolean).length}/${nch}, chunks >= 300 ms from any speech ${far.filter(Boolean).length}`);
  console.log('talker  noise  SNR    gate      recall  falseOpen  onsets  floor   talker   shift   thr');
  for (const r of rows) console.log(`${String(r.talkerDb).padStart(5)}  ${String(r.noiseDb).padStart(5)}  ${String(r.snrDb).padStart(5)}  ${r.gate.padEnd(8)}  ${(100 * r.recall).toFixed(1).padStart(5)}%  ${(100 * r.falseOpen).toFixed(1).padStart(6)}%  ${String(r.onsets).padStart(5)}  ${r.floorDb == null ? '   -  ' : r.floorDb.toFixed(1).padStart(6)}  ${r.speechDb == null ? '   -   ' : r.speechDb.toFixed(1).padStart(6)}  ${r.shift == null ? '  -  ' : r.shift.toFixed(2).padStart(5)}  ${r.threshold == null ? ' -' : r.threshold.toFixed(2)}`);
}
