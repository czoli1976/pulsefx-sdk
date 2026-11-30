// Headless Chromium check of the audio panel: sample clip -> fx-audio (Tract wasm worker + AudioWorklet) -> output.
// Usage: node headless-audio.mjs [port] [outDir]. Needs puppeteer (from /workspace/fx-mockup/pptr) and /usr/bin/google-chrome.
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require = createRequire('/workspace/fx-mockup/pptr/package.json');
const puppeteer = require('puppeteer-core');
const port = process.argv[2] || 8747, out = process.argv[3] || '/tmp/fxa-headless';
fs.mkdirSync(out, {recursive: true});
const browser = await puppeteer.launch({executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
         `--use-file-for-fake-audio-capture=/workspace/fx-demo3/prototype/audio-samples/noisy-speech-48k.wav`, '--window-size=1500,1000']});
const page = await browser.newPage(); await page.setViewport({width: 1500, height: 1000});
const logs = []; page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`)); page.on('pageerror', e => logs.push('[pageerror] ' + e.message));
await page.goto(`http://127.0.0.1:${port}/prototype/`, {waitUntil: 'networkidle2'});
await page.waitForSelector('#fxaStart');
const stats = () => page.evaluate(() => { const S = window.__fxAudio; const a = S.fx?.getStats().audio; return a && {model: a.model, vad: {...a.vad, history: undefined}, latency: a.latency, levels: a.levels, worklet: a.worklet, blockMs: a.blockMs, missingWet: a.missingWet, scope: {columns: S.scope.columns, drawMs: S.scope.drawMs, levels: S.scope.levels}, settings: a.settings, avText: document.getElementById('fxaAV').textContent, budgetText: document.querySelector('#audioBudget .note')?.textContent}; });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const result = {steps: []};
const step = async (name, ms) => { await sleep(ms); const s = await stats(); result.steps.push({name, ...s}); return s; };
await page.$eval('#fxaStart', e => e.click());
await page.waitForFunction(() => window.__fxAudio.fx && window.__fxAudio.outTrack, {timeout: 60000});
result.info = await page.evaluate(() => window.__fxAudio.fx.info);
result.vadDefaultOff = await page.evaluate(() => !document.getElementById('fxaVad').checked && window.__fxAudio.fx.getStats().audio.vad.enabled === false);
await page.$eval('#fxaVad', e => { if (!e.checked) e.click(); });
await step('fastenhancer-t-48k passthrough gate, 8 s', 8000);
await page.$eval('#fxaPop', e => e.click()); await sleep(2500);
await page.screenshot({path: `${out}/audio-scope-popout.png`});
await page.$eval('#fxaPop', e => e.click()); await page.$eval('#fxAudioSection', e => e.scrollIntoView()); await sleep(1500);
const sec = await page.$('#fxAudioSection'); await sec.screenshot({path: `${out}/audio-panel.png`});
for (const id of ['fastenhancer-b-48k', 'gtcrn-16k', 'dtln-16k']) { await page.select('#fxaModel', id); await step(`${id} 5 s`, 5000); }
// lazy models: fetched + instantiated on first selection while audio is running
const lazyInfo = {};
for (const id of ['dpdfnet2-16k', 'ulunas-16k', 'dpdfnet8-48k-hr']) {
  await page.select('#fxaModel', id); await step(`${id} 7 s (first load)`, 7000);
  lazyInfo[id] = await page.evaluate(() => document.getElementById('fxaModelInfo').textContent);
}
const picker = await page.evaluate(() => [...document.getElementById('fxaModel').options].map(o => ({id: o.value, text: o.textContent, disabled: o.disabled})));
await page.select('#fxaModel', 'fastenhancer-t-48k');
// VAD engines (manifest-driven select): switch to Earshot while running, compare against Silero, switch back
const vadPicker = await page.evaluate(() => [...document.getElementById('fxaVadEngine').options].map(o => ({id: o.value, text: o.textContent, disabled: o.disabled, selected: o.selected})));
await step('silero gate 4 s', 4000);
await page.select('#fxaVadEngine', 'earshot-v2'); await step('earshot-v2 gate 6 s', 6000);
await page.$eval('#fxaVadCmp', e => e.click()); await step('earshot gate + silero compare 6 s', 6000);
const vadText = await page.evaluate(() => ({info: document.getElementById('fxaVadInfo').textContent, stats: document.getElementById('fxaStats').textContent.split('\n').filter(l => /^(VAD|vad2|gate)/.test(l)), thr: document.getElementById('fxaThrVal').textContent}));
await page.evaluate(() => document.getElementById('fxAudioSection').scrollIntoView()); await page.screenshot({path: `${out}/audio-vad-compare.png`});
await page.$eval('#fxaPop', e => e.click()); await sleep(1200); await page.screenshot({path: `${out}/audio-vad-compare-popout.png`}); await page.$eval('#fxaPop', e => e.click());
await page.$eval('#fxaVadCmp', e => e.click()); await page.select('#fxaVadEngine', 'silero-v6.3-16k'); await step('back to silero 4 s', 4000);
await page.select('#fxaVadEngine', 'silero-v6.3-16k-adaptive'); await step('adaptive gate 6 s', 6000);
const adaptUi = await page.evaluate(() => ({rowsHidden: document.getElementById('fxaAdaptive').hidden, stats: document.getElementById('fxaStats').textContent.split('\n').filter(l => /^(gate|adapt|       threshold)/.test(l))}));
await page.$eval('#fxaMinSp', e => { e.value = 64; e.dispatchEvent(new Event('input', {bubbles: true})); }); await step('adaptive minSpeech 64 ms 3 s', 3000);
await page.screenshot({path: `${out}/audio-adaptive-gate.png`});
await page.select('#fxaVadEngine', 'energy-adaptive-16k'); await step('energy vad 6 s', 6000);
const energyUi = await page.evaluate(() => ({thrDisabled: document.getElementById('fxaThr').disabled, adaptiveHidden: document.getElementById('fxaAdaptive').hidden, stats: document.getElementById('fxaStats').textContent.split('\n').filter(l => /^(VAD|energy|gate)/.test(l)), cmp: [...document.getElementById('fxaVadCmpEngine').options].map(o => o.value)}));
await page.screenshot({path: `${out}/audio-energy-vad.png`});
await page.$eval('#fxaVad', e => e.click()); await step('vad master off 3 s', 3000);
const offUi = await page.evaluate(() => ({engineDisabled: document.getElementById('fxaVadEngine').disabled}));
await page.$eval('#fxaVad', e => e.click()); await step('vad master on 3 s', 3000);
await page.select('#fxaVadEngine', 'silero-v6.3-16k'); await step('fixed gate again 3 s', 3000);
await page.select('#fxaMode', 'suppress-always'); await step('suppress-always 4 s', 4000);
await page.select('#fxaMode', 'attenuate'); await step('attenuate 4 s', 4000);
await page.select('#fxaMode', 'passthrough');
await page.$eval('#fxaAB', e => e.click()); const ab = await step('A/B = A (bypass) 2 s', 2000);
await page.$eval('#fxaAB', e => e.click()); await step('A/B = B 2 s', 2000);
await page.$eval('#fxaVad', e => e.click()); await step('VAD off 3 s', 3000); await page.$eval('#fxaVad', e => e.click());
await page.$eval('#fxaNs', e => e.click()); await step('NS off 2 s', 2000); await page.$eval('#fxaNs', e => e.click());
await step('final 3 s', 3000);
// A/V: the box has no camera effects running (no GPU), so the video delay is injected SYNTHETICALLY (140 ms, test-only) to exercise the readout and the match controller
await page.evaluate(() => { window.__fxRealLive = window.__fx.live; window.__fx.live = () => ({stats: {delay: {n: 60, mean: 140, max: 150, basis: 'captureTime'}}}); });
const avOff = await step('A/V readout, synthetic video 140 ms, match off', 1500);
await page.$eval('#fxaMatch', e => e.click()); const avOn = await step('match on (6 s to slide in)', 6000);
await page.$eval('#fxAudioSection', e => e.scrollIntoView()); await sleep(300); await (await page.$('#fxAudioSection')).screenshot({path: `${out}/audio-panel-av-match.png`});
await page.$eval('#fxaMatch', e => e.click()); const avBack = await step('match off (5 s to slide out)', 5000);
await page.evaluate(() => { window.__fx.live = window.__fxRealLive; });
await page.$eval('#fxaPop', e => e.click()); await sleep(1500); await page.screenshot({path: `${out}/audio-scope-final.png`});
// sample picker: each clip restarts the audio; the label must show the measured rate and bandwidth
const clipInfo = {};
for (const c of ['vctk-16k', 'librivox', 'vctk-fullband']) {
  await page.select('#fxaClip', c); await page.waitForFunction(() => window.__fxAudio.fx && window.__fxAudio.outTrack, {timeout: 60000});
  const st = await step(`clip ${c} 4 s`, 4000);
  clipInfo[c] = await page.evaluate(() => document.getElementById('fxaSampleInfo').textContent); st.clipInfo = clipInfo[c];
  if (c === 'vctk-fullband') { await page.$eval('#fxAudioSection', e => e.scrollIntoView()); await sleep(300); await page.screenshot({path: `${out}/audio-samples-picker.png`, clip: {x: 1150, y: 0, width: 350, height: 1000}}); }
}
const modelInfoText = await page.evaluate(() => { const sel = document.getElementById('fxaModel'); const r = {}; const fx = window.__fxAudio.fx, orig = fx.setModel, origEn = fx.setEnabled; fx.setModel = () => {}; fx.setEnabled = () => {}; for (const o of sel.options) { if (!o.value) continue; sel.value = o.value; sel.onchange({target: sel}); r[o.value] = document.getElementById('fxaModelInfo').textContent; } fx.setModel = orig; fx.setEnabled = origEn; sel.value = 'fastenhancer-t-48k'; sel.onchange({target: sel}); return r; });
// mic path (Chrome fake capture device fed with the same clip)
await page.$eval('#fxaPop', e => e.click()); await page.select('#fxaInput', 'mic');
await page.waitForFunction(() => window.__fxAudio.fx && window.__fxAudio.outTrack, {timeout: 60000});
await step('mic (fake device, clip) 5 s', 5000);
result.logs = logs;
// checks: audio flowed end to end, the gate toggled, modes behaved, nothing under-ran while the scope was drawing
const by = n => result.steps.find(s => s.name.startsWith(n));
const lat = id => by(id)?.latency?.algorithmicMs;
const baseOn = avOn.latency.totalMs - avOn.latency.extraMs, wantExtra = 140 - baseOn - 30;
const first = result.steps[0], sa = by('suppress-always'), fin = by('final');
result.checks = {
  outputHasAudio: first.levels.output.rmsDb > -90 && first.scope.levels.out.rms > -90,
  gateToggled: fin.vad.onsets >= 2,
  // NS model must keep inferring while the VAD is on (passthrough at start, and suppress-always later). framesSkipped is only for standby / NS off, not the VAD.
  nsRunsWhileVadOn: first.model.framesRun > 50 && (first.model.framesSkipped ?? 0) === 0,
  suppressAlwaysStillRuns: sa.model.framesRun > (by('fixed gate again').model.framesRun ?? 0) && (sa.model.framesSkipped ?? 0) === (by('fixed gate again').model.framesSkipped ?? 0),
  // with a small adaptive buffer a few late quanta at start-up / under load are expected and counted (fail-open); reported, not asserted to be 0
  underrunQuantaTotal: Math.max(...result.steps.map(s => s.worklet?.underrunQuanta ?? 0)),
  scopeDrew: fin.scope.columns > 1000,
  perModelLatency: Math.abs(lat('fastenhancer-b-48k') - 21.3125) < 0.01 && Math.abs(lat('gtcrn-16k') - 36) < 0.01 && Math.abs(lat('dtln-16k') - 36) < 0.01 && lat('fastenhancer-b-48k') < lat('gtcrn-16k'),
  modelSwitchKeepsAudio: ['fastenhancer-b-48k', 'gtcrn-16k', 'dtln-16k'].every(id => by(id).levels.output.rmsDb > -90 && by(id).missingWet === 0 || console.log('switch check failed for', id)),
  bufferStartsSmall: first.latency.buffer.adaptive && result.steps.every(s => s.latency.buffer.samples >= 192) && result.steps[0].latency.bufferMs < 24,
  avReadoutPresent: /A\/V\s+audio .* ms = model\+resampler/.test(avOff.avText) && /video 140 ms/.test(avOff.avText) && /ahead of picture/.test(avOff.avText),
  matchSlidesIn: Math.abs(avOn.latency.extraMs - wantExtra) < 8 && /inside the \+45/.test(avOn.avText),
  matchOffRestores: avOff.latency.extraMs === 0 && avBack.latency.extraMs === 0,
  budgetShowsBuffer: /buffer [\d.]+/.test(avOn.budgetText) && /A\/V/.test(avOn.budgetText),
  sampleLabels: /48 kHz file .* ≈19\.5 kHz bandwidth .* noise full-band/.test(clipInfo['vctk-fullband']) && /16 kHz source, ≈8\.5 kHz/.test(clipInfo['vctk-16k']) && /≈11 kHz bandwidth .*MP3/.test(clipInfo.librivox),
  modelRateLabels: Object.values(modelInfoText).every(t => /Native (8|16|48) kHz/.test(t)) && /output stays 48 kHz, but content above 8 kHz is removed/.test(modelInfoText['gtcrn-16k']) && /output stays 48 kHz, but content above 4 kHz is removed/.test(modelInfoText['dpdfnet2-8k']) && /full band/.test(modelInfoText['fastenhancer-t-48k']) && Object.entries(modelInfoText).every(([id, t]) => !/output is limited to/.test(t)),
  lazyModelsRun: ['dpdfnet2-16k', 'ulunas-16k', 'dpdfnet8-48k-hr'].every(id => { const s = by(id); const ok = s && s.model.id === id && s.model.framesRun > 20 && s.missingWet === 0 && (s.levels.output.rmsDb > -90 || s.vad.state === 'nonspeech'); if (!ok) console.log('lazy check failed for', id, s && {id: s.model?.id, run: s.model?.framesRun, rms: s.levels?.output?.rmsDb, gate: s.vad?.state}); return ok; }),
  lazyLatency: Math.abs(lat('dpdfnet2-16k') - 64) < 0.01 && Math.abs(lat('ulunas-16k') - 36) < 0.01 && Math.abs(lat('dpdfnet8-48k-hr') - 59.979) < 0.01,
  lazyInfoShowsLoadAndLatency: Object.values(lazyInfo).every(t => /loaded in \d+/.test(t) && /own latency [\d.]+ ms/.test(t)),
  pickerListsAllWithReasons: picker.filter(o => o.id).length >= 14 && picker.filter(o => o.id && o.disabled).every(o => / — \S/.test(o.text)) && picker.some(o => o.id === 'dfn3-48k' && !o.disabled) && picker.filter(o => o.id && !o.disabled).length === 14 && picker[0].id === '' && /None: no noise suppression/.test(picker[0].text),
  vadPickerFromManifest: vadPicker.map(o => o.id).join() === 'silero-v6.3-16k,silero-v6.3-16k-adaptive,energy-adaptive-16k,earshot-v2' && vadPicker.every(o => !o.disabled) && vadPicker.find(o => o.selected)?.id === 'silero-v6.3-16k' && vadPicker[0].text.startsWith('Silero v6.3 (fixed threshold)') && /go-mediatoolkit/.test(vadPicker[2].text),
  earshotGates: by('earshot-v2 gate').vad.engine === 'earshot-v2' && by('earshot-v2 gate').vad.chunkMs === 16 && by('earshot-v2 gate').vad.onsets >= 1 && by('earshot-v2 gate').vad.msPerChunk?.n > 50 && by('earshot-v2 gate').levels.output.rmsDb > -90,
  vadCompareShadow: by('earshot gate + silero').vad.shadow?.engine === 'silero-v6.3-16k' && by('earshot gate + silero').vad.shadow.msPerChunk?.n > 20 && Number.isFinite(by('earshot gate + silero').vad.shadow.probability) && /vad2/.test(vadText.stats.join('\n')),
  backToSilero: by('back to silero').vad.engine === 'silero-v6.3-16k' && by('back to silero').vad.chunkMs === 32 && !by('back to silero').vad.shadow && by('back to silero').levels.output.rmsDb > -90,
  adaptiveGate: by('adaptive gate').vad.engine === 'silero-v6.3-16k-adaptive' && by('adaptive gate').vad.gateMode === 'adaptive' && Number.isFinite(by('adaptive gate').vad.adaptive?.floorDb) && by('adaptive gate').vad.adaptive.frames > 300 && !adaptUi.rowsHidden && adaptUi.stats.some(l => /adaptive \(ours\)/.test(l)) && by('adaptive gate').levels.output.rmsDb > -90 && by('adaptive minSpeech').vad.onsets >= by('adaptive gate').vad.onsets,
  energyVad: by('energy vad').vad.engine === 'energy-adaptive-16k' && by('energy vad').vad.chunkMs === 10 && by('energy vad').vad.detector?.kind === 'energy' && by('energy vad').vad.gateMode === 'fixed' && by('energy vad').vad.onsets >= 1 && energyUi.thrDisabled && energyUi.adaptiveHidden && !energyUi.cmp.includes('energy-adaptive-16k') && energyUi.stats.some(l => /^energy/.test(l)) && by('energy vad').levels.output.rmsDb > -90,
  vadDefaultOff: result.vadDefaultOff === true,
  vadMasterToggle: by('vad master off').vad.enabled === false && offUi.engineDisabled && by('vad master on').vad.enabled === true && by('vad master on').vad.engine === 'energy-adaptive-16k',
  fixedGateAgain: by('fixed gate again').vad.gateMode === 'fixed' && by('fixed gate again').vad.adaptive === null,
  micPath: by('mic').levels.input.rmsDb > -90 && by('mic').model.framesRun > 0,
};
fs.writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 1));
await browser.close();
for (const s of result.steps) console.log(s.name.padEnd(36), JSON.stringify({model: s.model?.id, frame: s.model?.frameMs && [s.model.frameMs.median, s.model.frameMs.p95, s.model.frameMs.max].map(v => +v.toFixed(3)),
  tract: s.model?.inferenceMs && +s.model.inferenceMs.median.toFixed(3), vad: s.vad?.msPerChunk && [s.vad.msPerChunk.median, s.vad.msPerChunk.p95].map(v => +v.toFixed(3)), gate: s.vad?.state, mode: s.vad?.mode, onsets: s.vad?.onsets,
  run: s.model?.framesRun, skip: s.model?.framesSkipped, lin: s.levels?.input?.rmsDb?.toFixed(1), lout: s.levels?.output?.rmsDb?.toFixed(1), cols: s.scope?.columns, draw: s.scope?.drawMs?.toFixed(2), lat: s.latency && [s.latency.algorithmicMs, s.latency.bufferMs, s.latency.extraMs, s.latency.totalMs].map(v => +v.toFixed(2)), buf: s.latency?.buffer && {g: s.latency.buffer.grows, s: s.latency.buffer.shrinks, late: s.latency.buffer.lateQuanta}, under: s.worklet?.underrunQuanta, headroomMin: s.worklet?.headroomMinSamples}));
console.log('AV off:\n'+avOff.avText+'\nAV on:\n'+avOn.avText+'\nbudget: '+avOn.budgetText); console.log(JSON.stringify(clipInfo,null,1), JSON.stringify(modelInfoText,null,1)); console.log('info', JSON.stringify(result.info)); console.log('adaptUi', JSON.stringify(adaptUi), 'energyUi', JSON.stringify(energyUi)); console.log('vad', JSON.stringify(vadPicker), JSON.stringify(vadText, null, 1)); console.log('lazyInfo', JSON.stringify(lazyInfo, null, 1), 'picker', JSON.stringify(picker)); console.log('checks', JSON.stringify(result.checks)); console.log(logs.filter(l => /error|warn|fx-audio/i.test(l)).slice(0, 20).join('\n'));
