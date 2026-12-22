// Headless Chromium check of the "finish" delta: execution modes (worklet / worker / auto, fallback), DeepFilterNet3 + its controls,
// manifest-driven VAD / detector sliders, DPDFNet 8 kHz.   node headless-finish.mjs [port] [outDir]
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require = createRequire(process.env.PUPPETEER_PACKAGE || '');
const puppeteer = require('puppeteer-core');
const port = process.argv[2] || 8747, out = process.argv[3] || '/tmp/fxa-finish';
fs.mkdirSync(out, {recursive: true});
const browser = await puppeteer.launch({executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--window-size=1500,1000']});
const page = await browser.newPage(); await page.setViewport({width: 1500, height: 1000});
const logs = []; page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`)); page.on('pageerror', e => logs.push('[pageerror] ' + e.message));
await page.goto(`http://127.0.0.1:${port}/samples/playground/`, {waitUntil: 'networkidle2'});
await page.waitForSelector('#fxaStart');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stats = () => page.evaluate(() => { const S = window.__fxAudio; const a = S.session?.getStats().audio; return a && {model: a.model, vad: {...a.vad, history: undefined, shadow: undefined}, latency: a.latency, levels: a.levels, worklet: {...a.worklet, buffer: undefined}, execution: a.execution, missingWet: a.missingWet, settings: a.settings, execInfo: document.getElementById('fxaExecInfo').textContent, statsText: document.getElementById('fxaStats').textContent}; });
const result = {steps: []};
const step = async (name, ms) => { await sleep(ms); const s = await stats(); result.steps.push({name, ...s}); return s; };
const slider = (id, v) => page.$eval('#' + id, (e, v) => { e.value = v; e.dispatchEvent(new Event('input', {bubbles: true})); }, v);
const ctl = path => 'fxaC_' + path.replace(/\./g, '_');
const ui = () => page.evaluate(() => ({vadCtl: [...document.querySelectorAll('#fxaVadCtl [data-path]')].map(r => ({path: r.dataset.path, hidden: r.hidden, val: r.querySelector('.fxa-val').textContent})),
  modelCtl: [...document.querySelectorAll('#fxaModelCtl [data-path]')].map(r => ({path: r.dataset.path, val: r.querySelector('.fxa-val').textContent})), limDisabled: document.getElementById('fxaLim').disabled,
  picker: [...document.getElementById('fxaModel').options].map(o => ({id: o.value, disabled: o.disabled, text: o.textContent}))}));
await page.$eval('#fxaStart', e => e.click());
await page.waitForFunction(() => window.__fxAudio.session && window.__fxAudio.outTrack, {timeout: 60000});
const s0 = await step('default model, models.json execution, 10 s', 10000);
result.ui0 = await ui();
// DeepFilterNet3 is the default (heavy, worker). The worklet and auto checks use FastEnhancer Tiny, which stays selectable.
await page.select('#fxaModel', 'fastenhancer-t-48k');
await page.select('#fxaExec', '');
const sFe = await step('fastenhancer-t-48k models.json execution, 8 s', 8000);
// --- execution: force the worklet, then force a fallback, then the worker
await page.select('#fxaExec', 'worklet'); const sW = await step('execution worklet 8 s', 8000);
const sW2 = await step('execution worklet +4 s', 4000);
await page.evaluate(() => window.__fxAudio.session.audio.setExecutionOptions({lateFraction: 0, lateCount: 1})); const sF = await step('forced late quanta 5 s', 5000);
await page.evaluate(() => window.__fxAudio.session.audio.setExecutionOptions({lateFraction: 0.75, lateCount: 3}));
await page.select('#fxaExec', 'worklet'); await page.select('#fxaExec', 'worker'); const sK = await step('execution worker 6 s', 6000);
await page.select('#fxaExec', 'auto'); const sA = await step('execution auto 6 s', 6000);
await page.select('#fxaExec', '');
// --- GTCRN in the worklet (16 kHz path inline)
await page.select('#fxaModel', 'gtcrn-16k'); await page.select('#fxaExec', 'worklet'); const sG = await step('gtcrn-16k worklet 9 s', 9000);
await page.select('#fxaExec', '');
// --- DeepFilterNet3
await page.select('#fxaModel', 'dfn3-48k'); const sD = await step('dfn3-48k 10 s (first load)', 10000);
result.uiD = await ui();
await slider(ctl('model.postFilterBeta'), 0.05); await slider(ctl('model.minDbThresh'), -10); await slider(ctl('model.maxDbDfThresh'), 20); await slider(ctl('model.attenLimDb'), 24);
const sD2 = await step('dfn3 controls changed 4 s', 4000);
// --- VAD sliders (Silero fixed), attenuate dB only in attenuate mode
const uiV = await ui();
await slider(ctl('vad.hangoverMs'), 400); await slider(ctl('vad.negativeThreshold'), 0.25); await slider(ctl('vad.preRollMs'), 128);
await page.select('#fxaMode', 'attenuate'); const uiAtt = await ui(); await slider(ctl('vad.attenuateDb'), -20);
const sV = await step('silero fixed sliders 3 s', 3000);
await page.select('#fxaMode', 'passthrough');
await page.select('#fxaVadEngine', 'silero-v6.3-16k-adaptive'); await sleep(1500);
await slider(ctl('vad.adaptive.riseMs'), 8000); await slider(ctl('vad.adaptive.fallMs'), 100); await slider(ctl('vad.adaptive.maxThreshold'), 0.7);
const sAd = await step('adaptive sliders 3 s', 3000); const uiAd = await ui();
await page.select('#fxaVadEngine', 'energy-adaptive-16k'); await sleep(1500);
const uiE = await ui();
await slider(ctl('detector.onDb'), 10); await slider(ctl('detector.absFloorDb'), -50); await slider(ctl('detector.onsetMs'), 50); await slider(ctl('detector.riseMs'), 6000);
const sE = await step('energy detector sliders 3 s', 3000);
await page.select('#fxaVadEngine', 'silero-v6.3-16k');
// --- DPDFNet 8 kHz
await page.select('#fxaModel', 'dpdfnet2-8k'); const s8 = await step('dpdfnet2-8k 9 s (first load)', 9000);
await page.evaluate(() => document.getElementById('fxAudioSection').scrollIntoView()); await page.screenshot({path: `${out}/audio-finish.png`, fullPage: false});
const fin = await step('final 3 s', 3000);
const ex = s => s.execution || {};
result.checks = {
  defaultIsDfn3: s0.model?.id === 'dfn3-48k' && ex(s0).requested === 'worker' && ex(s0).effective === 'worker' && ex(s0).phase === 'active' && /running in worker/.test(s0.execInfo),
  fastenhancerAuto: ex(sFe).requested === 'auto' && /auto: /.test(ex(sFe).reason || '') && ex(sFe).effective === 'worklet' && ex(sFe).phase === 'active' && sFe.latency.bufferMs < 0.5 && /running in worklet/.test(sFe.execInfo),
  workletActive: ex(sW2).effective === 'worklet' && ex(sW2).phase === 'active' && sW2.worklet.execution?.phase === 'active',
  workletDropsBuffer: sW2.latency.bufferMs < 0.5 && sW2.latency.totalMs < sK.latency.totalMs,
  workletAudio: sW2.levels.output.rmsDb > -90 && sW2.model?.framesRun > 50,
  workletTimingReported: sW2.worklet.execution?.procMs?.n > 100 && Number.isFinite(sW2.worklet.execution.procMs.p95),
  fallbackOnLate: ex(sF).fallbacks >= 1 && ex(sF).effective === 'worker' && sF.latency.bufferMs > 2 && sF.levels.output.rmsDb > -90,
  workerMode: ex(sK).effective === 'worker' && ex(sK).requested === 'worker',
  autoDecides: ex(sA).requested === 'auto' && /auto: /.test(ex(sA).reason || ''),
  gtcrnInlineOrFallback: sG.model?.id === 'gtcrn-16k' && sG.levels.output.rmsDb > -90 && (ex(sG).phase === 'active' || (ex(sG).lastTransition?.reason === 'late' && ex(sG).effective === 'worker')),   // either outcome is correct behaviour; which one happens depends on the device
  dfn3Runs: sD.model?.id === 'dfn3-48k' && sD.model.report?.kind === 'dfn3' && Number.isFinite(sD.model.report.lsnr) && Math.abs(sD.latency.algorithmicMs - 39.979) < 0.01 && sD.levels.output.rmsDb > -90 && ex(sD).effective === 'worker',
  dfn3Controls: result.uiD.modelCtl.map(c => c.path).join() === 'model.attenLimDb,model.postFilterBeta,model.minDbThresh,model.maxDbErbThresh,model.maxDbDfThresh' && result.uiD.limDisabled,
  dfn3ControlsLive: sD2.model.report.params.postFilterBeta === 0.05 && sD2.model.report.params.minDbThresh === -10 && sD2.model.report.params.maxDbDfThresh === 20 && sD2.model.report.params.attenLimDb === 24 && /dfn3 +lsnr/.test(sD2.statsText),
  vadSlidersFromManifest: ['vad.negativeThreshold', 'vad.preRollMs', 'vad.crossfadeMs', 'vad.attenuateDb', 'vad.hangoverMs'].every(p => uiV.vadCtl.some(c => c.path === p)) && uiV.vadCtl.find(c => c.path === 'vad.attenuateDb').hidden && !uiAtt.vadCtl.find(c => c.path === 'vad.attenuateDb').hidden,
  vadSlidersLive: sV.settings.vad.hangoverMs === 400 && sV.settings.vad.negativeThreshold === 0.25 && sV.settings.vad.preRollMs === 128 && sV.settings.vad.attenuateDb === -20,
  adaptiveSlidersLive: sAd.vad.engine === 'silero-v6.3-16k-adaptive' && sAd.settings.vad.adaptive.riseMs === 8000 && sAd.settings.vad.adaptive.fallMs === 100 && sAd.settings.vad.adaptive.maxThreshold === 0.7 && uiAd.vadCtl.some(c => c.path === 'vad.adaptive.minThreshold'),
  energySlidersLive: uiE.vadCtl.some(c => c.path === 'detector.onDb') && !uiE.vadCtl.some(c => c.path === 'vad.negativeThreshold') && sE.vad.detector.onDb === 10 && sE.vad.detector.absFloorDb === -50 && sE.vad.detector.onsetMs === 50 && sE.vad.detector.riseMs === 6000,
  dpdfnet8k: s8.model?.id === 'dpdfnet2-8k' && Math.abs(s8.latency.algorithmicMs - 70) < 0.01 && s8.levels.output.rmsDb > -90 && s8.model.framesRun > 50 && s8.missingWet === 0,
  pickerAllEnabled: result.ui0.picker.length === 14 && result.ui0.picker.every(o => !o.disabled),
  noPageErrors: !logs.some(l => /pageerror/.test(l)),
};
result.logs = logs;
fs.writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 1));
await browser.close();
for (const s of result.steps) console.log(s.name.padEnd(34), JSON.stringify({model: s.model?.id, exec: s.execution && [s.execution.requested, s.execution.effective, s.execution.phase, s.execution.fallbacks], wk: s.worklet?.execution?.procMs, load: s.worklet?.execution?.loadMs, lat: s.latency && [s.latency.algorithmicMs, s.latency.bufferMs, s.latency.totalMs].map(v => +(+v).toFixed(2)), under: s.worklet?.underrunQuanta, lout: s.levels?.output?.rmsDb?.toFixed(1), run: s.model?.framesRun, frame: s.model?.frameMs && [s.model.frameMs.median, s.model.frameMs.p95].map(v => +v.toFixed(3))}));
console.log('auto reason:', result.steps.find(s => s.name.startsWith('execution auto'))?.execution?.reason, '| default:', s0.execution?.reason, JSON.stringify(s0.execution?.benchMs));
console.log('checks', JSON.stringify(result.checks)); console.log(logs.filter(l => /error|warn/i.test(l)).slice(0, 20).join('\n'));
