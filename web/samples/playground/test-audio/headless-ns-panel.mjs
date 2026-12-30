// Headless check: NS status pill follows real SDK state, and "None: no noise suppression"
// stops inference mid-run (audio still flows, video is untouched) then a model can go live again.
// Usage: node headless-ns-panel.mjs [port] [outDir]
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require = createRequire(process.env.PUPPETEER_PACKAGE || '');
const puppeteer = require('puppeteer-core');
const port = process.argv[2] || 8747, out = process.argv[3] || '/tmp/fxa-ns-panel';
fs.mkdirSync(out, {recursive: true});
const browser = await puppeteer.launch({executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--window-size=1500,1000']});
const page = await browser.newPage(); await page.setViewport({width: 1500, height: 1000});
const logs = []; page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`)); page.on('pageerror', e => logs.push('[pageerror] ' + e.message));
await page.goto(`http://127.0.0.1:${port}/samples/playground/`, {waitUntil: 'networkidle2'});
await page.waitForSelector('#fxaStart');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const snap = () => page.evaluate(() => {
  const S = window.__fxAudio, a = S.session?.getStats().audio;
  const pill = document.getElementById('fxaState');
  const opt = [...document.getElementById('fxaModel').options].find(o => o.value === document.getElementById('fxaModel').value);
  return {
    picker: document.getElementById('fxaModel').value,
    pill: pill?.lastChild?.textContent ?? pill?.textContent,
    pillState: pill?.dataset.state,
    optionText: opt?.textContent,
    nsChecked: document.getElementById('fxaNs').checked,
    vadChecked: document.getElementById('fxaVad').checked,
    id: a?.model?.id ?? null,
    run: a?.model?.framesRun ?? null,
    skip: a?.model?.framesSkipped ?? null,
    skipReason: a?.model?.skipReason ?? null,
    enabled: a?.settings?.enabled ?? null,
    rms: a?.levels?.output?.rmsDb ?? null,
    inRms: a?.levels?.input?.rmsDb ?? null,
    latencySamples: a?.latency?.samples ?? null,
    videoRunning: window.__fx?.running?.() ?? null,
    videoModel: window.__fx?.live?.()?.modelId ?? null,
  };
});

const result = {steps: [], checks: {}};
result.idle = await snap();
await page.$eval('#fxaStart', e => e.click());
const loadingSeen = await page.waitForFunction(() => {
  const p = document.getElementById('fxaState');
  return p && (p.dataset.state === 'loading' || p.dataset.state === 'downloading' || p.dataset.state === 'preparing' || p.dataset.state === 'live' || p.dataset.state === 'ready');
}, {timeout: 60000}).then(() => page.evaluate(() => document.getElementById('fxaState').dataset.state)).catch(() => null);
result.duringStart = {firstState: loadingSeen, ...(await snap())};
await page.waitForFunction(() => window.__fxAudio.session && window.__fxAudio.outTrack, {timeout: 120000});
await sleep(4000);
result.afterStart = await snap();

// Switch to FastEnhancer Base, which stays selectable, and watch the pill, then the active id.
const target = 'fastenhancer-b-48k';
await page.select('#fxaModel', target);
const pillDuring = [];
const t0 = Date.now();
while (Date.now() - t0 < 12000) {
  const s = await snap();
  pillDuring.push({t: Date.now() - t0, pill: s.pill, pillState: s.pillState, id: s.id, picker: s.picker});
  if (s.id === target && s.pillState === 'ready') break;
  await sleep(200);
}
result.switchSteps = pillDuring;
result.afterSwitch = await snap();

const videoBefore = await snap();
const runBefore = videoBefore.run;
const latencyBeforeNone = videoBefore.latencySamples;
await page.select('#fxaModel', '');
await sleep(2500);
result.afterNone = await snap();
await sleep(2000);
result.afterNoneLater = await snap();

await page.select('#fxaModel', 'fastenhancer-t-48k');
const t1 = Date.now();
let back;
while (Date.now() - t1 < 12000) {
  back = await snap();
  if (back.id === 'fastenhancer-t-48k' && back.enabled && back.pillState === 'ready') break;
  await sleep(200);
}
result.afterBack = back;

result.checks = {
  vadUncheckedOnLoad: result.idle.vadChecked === false,
  noneIsFirst: await page.evaluate(() => document.getElementById('fxaModel').options[0].value === '' && /None: no noise suppression/.test(document.getElementById('fxaModel').options[0].textContent)),
  pillSawLoadingOrReadyAtStart: loadingSeen === 'loading' || loadingSeen === 'ready',
  pillReadyAfterStart: result.afterStart.pillState === 'ready' && result.afterStart.id && result.afterStart.picker === result.afterStart.id,
  optionTextHasReady: / · ready$/.test(result.afterStart.optionText || ''),
  switchPillAndActiveMatch: result.afterSwitch.picker === target && result.afterSwitch.id === target && result.afterSwitch.pillState === 'ready' && / · ready$/.test(result.afterSwitch.optionText || ''),
  switchSawLoadingOrLanded: pillDuring.some(s => s.pillState === 'loading') || result.afterSwitch.id === target,
  nonePillOff: result.afterNone.pillState === 'off' && result.afterNone.picker === '' && !result.afterNone.nsChecked,
  noneStopsInference: result.afterNone.enabled === false && result.afterNone.id == null && result.afterNoneLater.id == null,
  noneDropsLane: result.afterNone.id == null && result.afterNoneLater.run == null,
  noneKeepsLatency: latencyBeforeNone > 0 && result.afterNone.latencySamples === latencyBeforeNone && result.afterNoneLater.latencySamples === latencyBeforeNone,
  noneAudioFlows: result.afterNone.rms != null && result.afterNone.rms > -90 && result.afterNoneLater.rms > -90,
  videoUnchanged: result.afterNone.videoRunning === videoBefore.videoRunning && result.afterNone.videoModel === videoBefore.videoModel,
  backLive: result.afterBack?.id === 'fastenhancer-t-48k' && result.afterBack.enabled === true && result.afterBack.pillState === 'ready' && (result.afterBack.run ?? 0) > 0,
};
fs.writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 2));
await browser.close();
const failed = Object.entries(result.checks).filter(([, v]) => !v);
console.log('checks', JSON.stringify(result.checks, null, 2));
console.log('afterStart', JSON.stringify(result.afterStart));
console.log('afterSwitch', JSON.stringify(result.afterSwitch));
console.log('afterNone', JSON.stringify(result.afterNone));
console.log('afterBack', JSON.stringify(result.afterBack));
if (failed.length) { console.error('FAILED', failed.map(([k]) => k).join(', ')); process.exit(1); }
console.log('headless-ns-panel: ok');
