// Node-side loader: the same Tract wasm and weights the page serves, read from disk (tests and offline tools).
import fs from 'node:fs';
import {loadTractHost} from '../tract-host.mjs';
import {createEngine, SileroVad, EarshotVad} from '../engines.mjs';
import {normalizeManifest} from '../manifest.mjs';
export const PROTO = new URL('../../../samples/playground/', import.meta.url);
export const manifest = normalizeManifest(JSON.parse(fs.readFileSync(new URL('../models.json', import.meta.url))));
let _t = null;
// The audio worker's own host (tract-host.mjs), so engines get istft / state snapshots as in the page.
export async function tract() { return (_t ??= await loadTractHost(fs.readFileSync(new URL('../../pulsefx-video/pulsefx_video_face.wasm', import.meta.url)))); }
export const weight = f => fs.readFileSync(new URL('weights/audio/' + f, PROTO));
let _p = null;
export async function pulse() { return (_p ??= await loadTractHost(fs.readFileSync(new URL('../pulsefx_audio.wasm', import.meta.url)))); }
export async function engine(id) { const def = manifest.suppression.find(m => m.id === id); return createEngine(def, await tract(), def.files.map(weight), def.runtime === 'tract-pulse' ? {pulse: await pulse()} : {}); }
export async function vad(id) {
  const v = id ? manifest.vads.find(x => x.id === id) : manifest.vad;
  if (v.engine === 'earshot-wasm') return EarshotVad.load(fs.readFileSync(new URL('../' + v.files[0], import.meta.url)), v);
  return new SileroVad(await tract(), weight(v.files[0]), v);
}
