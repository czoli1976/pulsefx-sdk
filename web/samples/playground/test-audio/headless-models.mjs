// Headless Chromium: switch through every enabled NS model, assert the active model id (and worklet id) and that
// output keeps flowing and changes when the model (or its latency) changes.  node headless-models.mjs [port] [outDir]
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require = createRequire(process.env.PUPPETEER_PACKAGE || '');
const puppeteer = require('puppeteer-core');
const port = process.argv[2] || 8747, out = process.argv[3] || '/tmp/fxa-models';
fs.mkdirSync(out, {recursive: true});
const browser = await puppeteer.launch({executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--window-size=1500,1000']});
const page = await browser.newPage(); await page.setViewport({width: 1500, height: 1000});
const logs = []; page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`)); page.on('pageerror', e => logs.push('[pageerror] ' + e.message));
await page.goto(`http://127.0.0.1:${port}/samples/playground/`, {waitUntil: 'networkidle2'});
await page.waitForSelector('#fxaStart');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const snap = () => page.evaluate(() => {
  const S = window.__fxAudio, a = S.session?.getStats().audio; if (!a) return null;
  const bins = S.scope?.levels?.out?.bins || S.scope?.outBins || null;
  let spectrum = null;
  try {
    const an = S.scope?.anOut || S.scope?.analysers?.[1];
    if (an && an.getFloatFrequencyData) { const buf = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(buf); spectrum = Array.from(buf.subarray(0, 64)); }
  } catch {}
  return {
    id: a.model?.id, run: a.model?.framesRun, skip: a.model?.framesSkipped, skipReason: a.model?.skipReason,
    lat: a.latency?.algorithmicMs, rms: a.levels?.output?.rmsDb, inRms: a.levels?.input?.rmsDb,
    rate: a.model?.rate, hopMs: a.model?.hopMs, phase: a.execution?.phase, effective: a.execution?.effective,
    workletId: a.worklet?.execution?.id ?? a.execution?.inlineId ?? null, workerModel: a.workerModel ?? null,
    error: a.modelError || null, info: document.getElementById('fxaModelInfo')?.textContent, spectrum,
    picker: document.getElementById('fxaModel').value,
  };
});
const ids = await page.evaluate(() => [...document.getElementById('fxaModel').options].filter(o => !o.disabled && o.value).map(o => o.value));
await page.$eval('#fxaStart', e => e.click());
await page.waitForFunction(() => window.__fxAudio.session && window.__fxAudio.outTrack, {timeout: 120000});
const result = {steps: [], ids};
for (const id of ids) {
  await page.select('#fxaModel', id);
  // lazy / first-load models (DFN3, large DPDFNet) need longer; already-warm models settle faster
  const wait = /dfn3|dpdfnet8|dpdfnet4|dpdfnet2-48/.test(id) ? 12000 : 7000;
  await sleep(wait);
  // wait until stats report this id, up to 8 s more
  const t0 = Date.now();
  let s = await snap();
  while (s && s.id !== id && Date.now() - t0 < 8000) { await sleep(500); s = await snap(); }
  result.steps.push({name: id, wait, ...s});
}
// Revisit after a 48 kHz lazy model (dfn3 is last in the dropdown) so a stale
// "dfn3-48k loaded in N ms" cannot hide behind a first-visit-only walk.
const revisitIds = ['dfn3-48k', 'dpdfnet2-16k', 'fastenhancer-t-48k', 'dpdfnet2-48k-hr', 'dpdfnet2-16k', 'ulunas-16k'].filter(id => ids.includes(id));
result.revisit = [];
for (const id of revisitIds) {
  await page.select('#fxaModel', id);
  const wait = /dfn3|dpdfnet8|dpdfnet4|dpdfnet2-48/.test(id) ? 8000 : 5000;
  await sleep(wait);
  const t0 = Date.now();
  let s = await snap();
  while (s && s.id !== id && Date.now() - t0 < 8000) { await sleep(500); s = await snap(); }
  result.revisit.push({name: id, wait, ...s});
}
const loadNoteOk = s => {
  const info = s.info || '', id = s.id;
  if (!info || !id) return false;
  const loaded = [...info.matchAll(/([A-Za-z0-9._-]+) loaded in [0-9.]+ ms/g)].map(m => m[1]);
  const cached = [...info.matchAll(/([A-Za-z0-9._-]+) cached\/already loaded/g)].map(m => m[1]);
  const loading = [...info.matchAll(/loading ([A-Za-z0-9._-]+)/g)].map(m => m[1]);
  if (loaded.some(x => x !== id) || cached.some(x => x !== id) || loading.length) return false;
  return loaded.includes(id) || cached.includes(id);
};
const wantLat = {
  'fastenhancer-t-48k': 21.3125, 'fastenhancer-b-48k': 21.3125,
  'gtcrn-16k': 36, 'dtln-16k': 36, 'ulunas-16k': 36,
  'dpdfnet-baseline-16k': 64, 'dpdfnet2-16k': 64, 'dpdfnet4-16k': 64, 'dpdfnet8-16k': 64,
  'dpdfnet2-48k-hr': 59.979, 'dpdfnet8-48k-hr': 59.979,
  'dpdfnet2-8k': 70, 'dpdfnet8-8k': 70,
  'dfn3-48k': 39.979,
};
const by = id => result.steps.find(s => s.name === id);
const specDist = (a, b) => {
  if (!a?.spectrum || !b?.spectrum) return null;
  let n = 0, d = 0; for (let i = 0; i < Math.min(a.spectrum.length, b.spectrum.length); i++) { const x = a.spectrum[i], y = b.spectrum[i]; if (!Number.isFinite(x) || !Number.isFinite(y) || x < -120 && y < -120) continue; d += (x - y) ** 2; n++; }
  return n ? Math.sqrt(d / n) : null;
};
const feT = by('fastenhancer-t-48k'), feB = by('fastenhancer-b-48k');
result.checks = {
  everyModelListed: ids.length >= 14,
  everyIdActive: result.steps.every(s => s.id === s.name && s.picker === s.name),
  workletMatchesOrOff: result.steps.every(s => !s.workletId || s.phase === 'off' || s.phase === 'leaving' || s.workletId === s.id),
  noLoadError: result.steps.every(s => !s.error),
  outputFlows: result.steps.every(s => s.run > 20 && s.inRms > -90),
  vadDoesNotSkip: result.steps.every(s => (s.skip ?? 0) === 0 || s.skipReason === 'standby' || s.run > 50),
  latencyMatches: result.steps.every(s => wantLat[s.name] == null || Math.abs(s.lat - wantLat[s.name]) < 0.05),
  // FastEnhancer T and B share the same latency; their output spectra must not be identical if both actually ran
  tinyVsBaseOutputDiffers: !feT || !feB || (specDist(feT, feB) == null) || specDist(feT, feB) > 0.5,
  activeShownInPanel: result.steps.every(s => !s.info || s.info.includes(s.name)),
  loadNoteMatchesActive: result.steps.every(loadNoteOk) && result.revisit.every(loadNoteOk),
  noStaleDfn3On16k: !(result.revisit.find(s => s.name === 'dpdfnet2-16k')?.info || '').includes('dfn3-48k'),
  nativeRateWording: [...result.steps, ...result.revisit].every(s => {
    if (!s.info || !s.rate) return false;
    if (/output is limited to/.test(s.info)) return false;
    if (s.rate >= 48000) return /Native 48 kHz: full band/.test(s.info);
    const nyq = (s.rate / 1000) / 2;
    return new RegExp(`output stays 48 kHz, but content above ${nyq} kHz is removed`).test(s.info);
  }),
  noPageErrors: !logs.some(l => /pageerror/.test(l)),
};
result.logs = logs;
fs.writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 1));
await browser.close();
for (const s of result.steps) console.log(s.name.padEnd(28), JSON.stringify({id: s.id, run: s.run, skip: s.skip, lat: s.lat && +(+s.lat).toFixed(3), rms: s.rms && +s.rms.toFixed(1), effective: s.effective, phase: s.phase, workletId: s.workletId, error: s.error, note: (s.info||'').match(/((?:loading [^·]+)|(?:[A-Za-z0-9._-]+ loaded in [0-9.]+ ms)|(?:[A-Za-z0-9._-]+ cached\/already loaded))/)?.[0]}));
for (const s of result.revisit) console.log('revisit', s.name.padEnd(20), JSON.stringify({id: s.id, note: (s.info||'').match(/((?:loading [^·]+)|(?:[A-Za-z0-9._-]+ loaded in [0-9.]+ ms)|(?:[A-Za-z0-9._-]+ cached\/already loaded))/)?.[0], infoTail: (s.info||'').slice(-160)}));
console.log('checks', JSON.stringify(result.checks));
console.log(logs.filter(l => /error|warn|failed/i.test(l)).slice(0, 30).join('\n'));
const failed = Object.entries(result.checks).filter(([, v]) => v !== true);
if (failed.length) { console.error('FAILED', failed.map(([k]) => k).join(', ')); process.exit(1); }
