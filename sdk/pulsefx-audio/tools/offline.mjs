// Offline run of the real pipeline (Tract wasm in node/V8, box CPU) over the sample clip: per-model timings,
// gate activity and output WAVs in /tmp/pulsefx-audio-offline/. Usage: node tools/offline.mjs [modelId ...]
import fs from 'node:fs';
import {readWav, writeWav} from './wav.mjs';
import {engine, vad, manifest, PROTO} from './node-loader.mjs';
import {AudioPipeline} from '../pipeline.mjs';
const clip = readWav(new URL('audio-samples/noisy-speech-48k.wav', PROTO).pathname).data;
const ids = process.argv.slice(2).length ? process.argv.slice(2) : manifest.suppression.map(m => m.id);
fs.mkdirSync('/tmp/pulsefx-audio-offline', {recursive: true});
const V = await vad();
for (const id of ids) for (const mode of ['suppress-always', 'passthrough']) {
  V.reset(); const e = await engine(id);
  const p = new AudioPipeline({engine: e, vad: V, vadOptions: {mode}});
  const y = new Float32Array(clip.length); const t0 = performance.now();
  for (let o = 0; o < clip.length; o += 128) p.process(clip.subarray(o, o + 128), y.subarray(o, o + 128));
  const wall = performance.now() - t0, s = p.stats();
  writeWav(`/tmp/pulsefx-audio-offline/${id}-${mode}.wav`, y, 48000);
  const r = v => v ? `${v.median.toFixed(3)}/${v.p95.toFixed(3)}/${v.max.toFixed(2)}` : '-';
  console.log(JSON.stringify({id, mode, realtimeFactor: +(wall / (clip.length / 48)).toFixed(3), latencyMs: +s.latency.algorithmicMs.toFixed(2),
    frameMs_med_p95_max: r(s.model.frameMs), inferMs: r(s.model.inferenceMs), hopMs: +s.model.hopMs.toFixed(2), vadMs: r(s.vad.msPerChunk),
    framesRun: s.model.framesRun, framesSkipped: s.model.framesSkipped, replays: s.model.replays, onsets: s.vad.onsets, missingWet: s.missingWet, errors: s.model.errors, lastError: s.model.lastError}));
  e.drop();
}
