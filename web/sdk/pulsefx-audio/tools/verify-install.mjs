// Checks an installed fx-demo3 tree: every enabled models.json entry's files exist where the page serves them and match their sha256;
// the VAD list is typed; index.html carries the pulsefx-audio markers. Usage: node sdk/pulsefx-audio/tools/verify-install.mjs [projectRoot]
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..'));
const man = JSON.parse(fs.readFileSync(path.join(root, 'sdk/pulsefx-audio/models.json')));
const models = Array.isArray(man.models) ? man.models : [...(man.suppression || []), ...[].concat(man.vad || [])];
let bad = 0, n = 0; const say = (ok, m) => { n++; if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + m); };
for (const m of models) {
  if (m.enabled === false) { say(true, `${m.id}: not enabled (${m.reason || 'pending'}), nothing to check`); continue; }
  const files = m.files || []; if (!files.length) { say(true, `${m.id}: no files (${m.engine === 'dsp-energy' ? 'pure DSP' : 'alias of ' + m.instanceOf})`); continue; }
  files.forEach((f, i) => {
    const p = path.join(root, 'prototype', m.location === 'wasm' ? 'wasm' : 'weights/audio', f);
    if (!fs.existsSync(p)) return say(false, `${m.id}: ${f} missing (${p})`);
    const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); say(!m.sha256?.[i] || h === m.sha256[i], `${m.id}: ${f} sha256 ${h.slice(0, 12)}…${m.sha256?.[i] ? (h === m.sha256[i] ? ' matches' : ' DIFFERS from models.json') : ' (none recorded)'}`);
  });
}
for (const m of models.filter(m => m.enabled !== false && m.wasm)) {          // e.g. dfn3-48k: the pulsed Tract build
  const p = path.join(root, 'samples/playground/wasm', path.basename(m.wasm));
  if (!fs.existsSync(p)) { say(false, `${m.id}: ${m.wasm} missing (${p})`); continue; }
  const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); say(!m.wasmSha256 || h === m.wasmSha256, `${m.id}: ${path.basename(m.wasm)} sha256 ${h.slice(0, 12)}…${m.wasmSha256 ? (h === m.wasmSha256 ? ' matches' : ' DIFFERS from models.json') : ' (none recorded)'}`);
}
for (const f of ['tract-host.mjs', 'dfn3.mjs']) say(fs.existsSync(path.join(root, 'sdk/pulsefx-audio', f)), `sdk/pulsefx-audio/${f} present`);
const types = new Set(models.map(m => m.type)); say(types.has('ns') && types.has('vad'), `models.json has types ${[...types].join(', ')}`);
const html = path.join(root, 'samples/playground/index.html');
if (fs.existsSync(html)) { const h = fs.readFileSync(html, 'utf8'); say(h.includes('<!-- pulsefx-audio:begin') && h.includes('<!-- pulsefx-audio:end'), 'index.html: pulsefx-audio:begin/end markers'); say(/audio-panel\.js/.test(h), 'index.html: audio-panel.js script tag'); say(/side-handle\.js/.test(h), 'index.html: side-handle.js still present (props)'); say(!/Face effects \(not on main\)/.test(h), 'index.html: Face effects section not restored'); }
console.log(bad ? `${bad} of ${n} checks FAILED` : `all ${n} checks passed`); process.exit(bad ? 1 : 0);
