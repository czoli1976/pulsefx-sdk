// UL-UNAS parity against the repo's OWN shipped reference: audio/noisy/*.wav -> audio/enhanced/*.wav (written by the official PyTorch checkpoint, offline,
// center=True reflect STFT, periodic Hann, torch.istft normalisation). The page's JS glue + Tract wasm are run with the same framing.
//   node parity-ulunas.mjs [--write]
import fs from 'node:fs';
import {readWav} from './wav.mjs';
import {runRef} from './engine-ref.mjs';
import {loadManifest, saveManifest} from './manifest-io.mjs';
const REPO = '/workspace/fx-audio-check/more/ul-unas/audio/', THRESH = 1e-3, res = [];
for (const f of ['0119', '0174']) {
  const noisy = readWav(`${REPO}noisy/${f}.wav`), ref = readWav(`${REPO}enhanced/${f}.wav`).data;
  const y = await runRef('ulunas-16k', noisy.data, false);
  let md = 0, pk = 0, sq = 0, rs = 0; const n = Math.min(y.length, ref.length);
  for (let i = 0; i < n; i++) { md = Math.max(md, Math.abs(y[i] - ref[i])); pk = Math.max(pk, Math.abs(ref[i])); sq += (y[i] - ref[i]) ** 2; rs += ref[i] ** 2; }
  res.push({file: f, rate: noisy.rate, samples: n, refLen: ref.length, jsLen: y.length, maxAbsDiff: md, refPeak: pk, errToSignalDb: 10 * Math.log10(sq / rs)});
}
console.log(JSON.stringify(res));
const worst = Math.max(...res.map(r => r.maxAbsDiff)), pass = worst <= THRESH && res.every(r => r.rate === 16000 && r.jsLen === r.refLen);
console.log('ULUNAS parity', pass ? 'PASS' : 'FAIL', 'worst max|diff|', worst.toExponential(2));
if (process.argv.includes('--write')) {
  const m = loadManifest(), def = m.models.find(d => d.id === 'ulunas-16k');
  def.parity = `waveform vs the repo's shipped PyTorch-checkpoint outputs (audio/enhanced/0119.wav, 0174.wav, 10 s each): max |diff| ${worst.toExponential(1)}; JS glue + Tract wasm (node), GRU state reset per frame`;
  if (pass) { delete def.enabled; delete def.reason; } else { def.enabled = false; def.reason = `parity failed: max |diff| ${worst.toExponential(1)} > ${THRESH}`; }
  saveManifest(m);
}
