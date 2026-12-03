// node ab-run.mjs <absolute sdk root> <outDir> [ids...]: real pipeline, real sample clip (+0.5 s digital silence), standby + NS-off toggles.
import fs from 'node:fs';
const [root, out, ...ids0] = process.argv.slice(2);
const L = await import(root + '/pulsefx-audio/tools/node-loader.mjs');
const {readWav} = await import(root + '/pulsefx-audio/tools/wav.mjs');
const {AudioPipeline} = await import(root + '/pulsefx-audio/pipeline.mjs');
const src = readWav(new URL('audio-samples/noisy-speech-48k.wav', L.PROTO).pathname).data;
const S = 48000, clip = new Float32Array(Math.round(12 * S));
clip.set(src.subarray(0, Math.round(6.5 * S)), 0); clip.set(src.subarray(Math.round(6.5 * S), Math.round(6.5 * S) + clip.length - Math.round(7 * S)), Math.round(7 * S));  // 6.5..7.0 s digital zeros
const ids = ids0.length ? ids0 : ['fastenhancer-t-48k', 'fastenhancer-b-48k', 'gtcrn-16k', 'dtln-16k', 'dpdfnet2-16k', 'dpdfnet2-48k-hr', 'dpdfnet2-8k', 'ulunas-16k', 'dfn3-48k'];
fs.mkdirSync(out, {recursive: true});
for (const id of ids) {
  for (const scen of ['always', 'toggles']) {
    const e = await L.engine(id);
    const p = new AudioPipeline({engine: e, vad: null, vadOptions: {mode: 'suppress-always'}});
    const y = new Float32Array(clip.length);
    for (let o = 0; o < clip.length; o += 128) {
      const t = o / S;
      if (scen === 'toggles') {
        if (o === 128 * Math.round(3 * S / 128)) p.set({standby: true});
        if (o === 128 * Math.round(5 * S / 128)) p.set({standby: false});
        if (o === 128 * Math.round(8.5 * S / 128)) p.set({enabled: false});
        if (o === 128 * Math.round(10 * S / 128)) p.set({enabled: true});
      }
      p.process(clip.subarray(o, o + 128), y.subarray(o, o + 128));
    }
    const s = p.stats();
    fs.writeFileSync(`${out}/${id}-${scen}.f32`, Buffer.from(y.buffer));
    console.log(JSON.stringify({id, scen, replays: s.model.replays, framesRun: s.model.framesRun, errors: s.model.errors, lastError: s.model.lastError}));
    e.drop();
  }
}
