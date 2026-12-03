// pulsefx-audio test-page panel (page-side). Builds the Audio section in the side panel, the live before/after scope and
// the Audio budget readout. Owns the source (sample clip or getUserMedia) and the monitor; pulsefx-audio gets a track in
// and gives a track out. Self-contained: no edits to app.js; index.html only hosts #fxAudioSection and loads this file.
import {createAudioEffects, loadAudioManifest, listAudioModels, VAD_MODES} from '/pulsefx-audio/index.mjs';
import {createLogger} from '/pulsefx-core/logger.mjs';
import {AudioScope} from './audio-scope.js';
import {AV_WINDOW, avSkew, matchExtraDelay} from '/pulsefx-core/av-sync.mjs';
import {minLatencySamples} from '/pulsefx-audio/pipeline.mjs';
import {setModelState} from './model-state.js';
import {pageLink, exposeTestHooks} from './page-bridge.mjs';

const $ = id => document.getElementById(id);
const log = createLogger('pulsefx-audio');
const WASM = '/pulsefx-audio/pulsefx_audio.wasm', WEIGHTS = '/samples/playground/weights/audio/', SAMPLES = '/samples/playground/audio-samples/';
const css = `
#fxAudioSection .fxa-ctl label.row select { width:58%; }
#fxAudioSection .fxa-ctl input[type=range] { width:46%; }
#fxAudioSection .fxa-val { font:12px ui-monospace,monospace; width:52px; text-align:right; }
#fxAudioSection .fxa-btns { display:flex; gap:6px; margin:6px 0; flex-wrap:wrap; }
#fxAudioSection button.fxa { background:#243044; color:var(--accent); border:1px solid #2f4a76; border-radius:6px; padding:4px 10px; font:inherit; font-size:12px; cursor:pointer; }
#fxAudioSection button.fxa.ab-b { background:#2a3a2a; color:#7fe0a8; border-color:#2f6a46; }
#fxAudioSection button.fxa.ab-a { background:#3a2e1e; color:#e0b252; border-color:#5a4a20; }
#fxAudioSection button.fxa:disabled { opacity:.5; cursor:not-allowed; }
#fxAudioSection .fxa-info { font-size:10.5px; line-height:1.35; color:var(--muted); margin:-2px 0 6px; }
#fxaScope { margin-top:8px; }
#fxaScope .fxa-row { margin:2px 0 4px; } #fxaScope .fxa-lab { font-size:10px; color:var(--muted); margin-bottom:1px; }
#fxaScope canvas { width:100%; display:block; border:1px solid #2a2a2a; border-radius:4px; background:#000; image-rendering:pixelated; }
#fxaScope .strip canvas { height:10px; } #fxaScope .fxa-axis { font-size:10px; color:#777; margin-top:2px; }
#fxaStats { font:10.5px/1.45 ui-monospace,monospace; white-space:pre-wrap; color:#cfcfcf; background:#141414; border:1px solid #2a2a2a; border-radius:6px; padding:6px 8px; margin-top:6px; }
#fxaAV { font:10.5px/1.45 ui-monospace,monospace; white-space:pre-wrap; color:#cfcfcf; background:#141414; border:1px solid #2a2a2a; border-radius:6px; padding:6px 8px; margin-top:6px; }
#fxaAV .ok { color:#7fe0a8; } #fxaAV .warn { color:#e0b252; } #fxaAV .bad { color:#ff8a80; }
#fxAudioSection .fxa-ctlgrp { border-left:2px solid #2a3a50; padding-left:6px; margin:2px 0 6px; }
#fxAudioSection .fxa-ctlgrp .fxa-gl { font-size:10px; color:var(--muted); margin:2px 0; }
#fxaScopeFloat { left:22px; top:22px; width:640px; box-sizing:border-box; overflow:auto; } #fxaScopeFloat #fxaScope canvas { height:auto; }
`;
const html = `
<h2>Audio · noise suppression <span class="tag sdk" title="sdk/pulsefx-audio on Tract wasm (worker) + AudioWorklet">pulsefx-audio · Tract wasm</span></h2>
<div class="fxa-ctl">
  <label class="row">Input <select id="fxaInput"><option value="clip">Sample clip (noisy speech)</option><option value="mic">Microphone</option></select></label>
  <label class="row" id="fxaClipRow">Sample <select id="fxaClip"></select></label>
  <div class="fxa-info" id="fxaSampleInfo"></div>
  <div class="fxa-btns"><button class="fxa" id="fxaStart">Start audio</button><button class="fxa" id="fxaAB" disabled title="A/B: A = original (delayed by the same latency), B = processed. Key: b">B · processed</button><button class="fxa" id="fxaPop" title="Show the before/after view larger, over the stage">Pop out view</button></div>
  <label class="row">Noise suppression <span class="switch"><input type="checkbox" id="fxaNs" checked><span></span></span></label>
  <div class="mrow" id="fxaModelRow"><span class="m-lab">Model</span><select id="fxaModel"></select><span id="fxaState" data-state="idle"><span></span>Idle</span></div>
  <div class="bar" id="fxaBar" hidden><i></i></div>
  <div class="fxa-info" id="fxaModelInfo"></div>
  <label class="row" title="Where the model's inference runs (models.json execution, per model). worker: the audio worker + the jitter buffer. worklet: inside the AudioWorklet, no jitter buffer; falls back to the worker on late quanta. auto: worklet if the model is light enough on this device, else worker.">Runs in <select id="fxaExec"><option value="">models.json default</option><option value="auto">auto</option><option value="worklet">worklet (no buffer)</option><option value="worker">worker</option></select></label>
  <div class="fxa-info" id="fxaExecInfo"></div>
  <div id="fxaModelCtl" class="fxa-ctlgrp" hidden></div>
  <label class="row" title="SDK-side limit: enhanced*(1-a) + input*a with a = 10^(-limit/20). None of these models has a native strength input. 100 dB = no limit.">Attenuation limit <input type="range" id="fxaLim" min="0" max="100" value="100"><span class="fxa-val" id="fxaLimVal">none</span></label>
  <label class="row">Voice gate (VAD) <span class="switch"><input type="checkbox" id="fxaVad"><span></span></span></label>
  <label class="row" title="Which voice-activity detector drives the gate. Built from the type 'vad' entries of sdk/pulsefx-audio/models.json.">VAD <select id="fxaVadEngine"></select></label>
  <div class="fxa-info" id="fxaVadInfo"></div>
  <label class="row" title="Runs a second VAD next to the gate VAD, for its probability only (it never gates). Shown in the strip under the VAD gate strip."><span>Compare with <select id="fxaVadCmpEngine"></select></span> <span class="switch"><input type="checkbox" id="fxaVadCmp"><span></span></span></label>
  <label class="row">Gate mode <select id="fxaMode"></select></label>
  <label class="row">Gate threshold <input type="range" id="fxaThr" min="10" max="90" value="50"><span class="fxa-val" id="fxaThrVal">0.50</span></label>
  <div id="fxaAdaptive" hidden>
    <label class="row">Min speech <input type="range" id="fxaMinSp" min="0" max="500" step="16" value="0"><span class="fxa-val" id="fxaMinSpVal">0 ms</span></label>
    <label class="row">Min silence <input type="range" id="fxaMinSil" min="0" max="500" step="16" value="100"><span class="fxa-val" id="fxaMinSilVal">100 ms</span></label>
    <label class="row">Speech pad <input type="range" id="fxaPad" min="0" max="200" step="10" value="30"><span class="fxa-val" id="fxaPadVal">30 ms</span></label>
    <div class="fxa-info">Adaptive gate (shown for the adaptive entries) is our own logic (design after go-mediatoolkit vad, MIT, see NOTICE-THIRD-PARTY.md). Threshold = base + shift: up with the noise floor, down for a quiet talker; the limits below are design settings, not measurements.</div>
  </div>
  <div id="fxaVadCtl" class="fxa-ctlgrp"></div>
  <label class="row" title="Jitter buffer between the audio worker and the speakers. Adaptive: starts at one render quantum above the worker's turnaround (5.3 ms), grows on late frames, shrinks slowly when stable. Off: fixed at its current size.">Adaptive buffer <span class="switch"><input type="checkbox" id="fxaAdapt" checked><span></span></span></label>
  <label class="row" title="Delays the audio (never the video) so it is not more than 45 ms ahead of the picture (ITU-R BT.1359 detectability limit). Uses the video delay measured by pulsefx-video, so the camera effects must be running. Off by default; adds latency only when the audio is ahead by more than 45 ms.">Match A/V <span class="switch"><input type="checkbox" id="fxaMatch"><span></span></span></label>
  <label class="row" title="Mic only: plays the output on this device. Use headphones to avoid feedback.">Monitor output <span class="switch"><input type="checkbox" id="fxaMon" checked><span></span></span></label>
</div>
<div id="fxaScopeHome"><div id="fxaScope"></div></div>
<div id="fxaStats">audio: stopped</div>
<div id="fxaAV">A/V: audio stopped</div>
<p class="note" id="fxaNote">Track in, track out: the page owns the source; pulsefx-audio (sdk/pulsefx-audio) runs Tract wasm in a worker behind an AudioWorklet at 48 kHz. With an NS model the model always runs; the VAD only gates its output (hangover, pre-roll, crossfade, attenuate the denoised signal — it never passes the raw input through). Fails open. Mic capture has the browser's own echo cancellation, noise suppression and auto gain turned off.</p>`;

const S = {fx: null, ctx: null, src: null, inTrack: null, outTrack: null, scope: null, monitor: null, manifest: null, vadHist: [], shadowHist: [], last: null, ab: 'B', starting: false, modelError: null, modelErrorId: null, loadNote: null};
pageLink.audio = S;
if (exposeTestHooks) window.__fxAudio = S;

function el() {
  const host = $('fxAudioSection'); if (!host) return false;
  const st = document.createElement('style'); st.textContent = css; document.head.append(st);
  host.innerHTML = html; return true;
}
const fmt = (v, d = 2) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d));
const sm = s => (s ? `${fmt(s.median)} / ${fmt(s.p95)} / ${fmt(s.max)}` : '—');

// ---- A/V delay: what each SDK adds to its own track, and the gap between them ----
// audio = model + resampler + jitter buffer (+ match delay) from pulsefx-audio; video = capture -> output canvas, measured per frame by
// pulsefx-video (basis 'captureTime' when the browser gives a capture timestamp, else 'frame-callback' = estimate). Neither includes
// the camera/mic hardware, the output device or the display.
function avNow() {
  const a = S.fx?.getStats().audio; if (!a) return null;
  const lat = a.latency, audioMs = lat.totalMs, audioBaseMs = lat.totalMs - (lat.extraMs || 0);
  const vs = pageLink.videoLive?.()?.stats?.delay;
  const videoMs = vs && vs.n > 0 && vs.mean != null ? vs.mean : null;
  return {audioMs, audioBaseMs, extraMs: lat.extraMs || 0, videoMs, videoBasis: vs?.basis ?? null, videoN: vs?.n ?? 0, videoMax: vs?.max ?? null, ...avSkew({audioMs, videoMs})};
}
function avText(av, a) {
  if (!av) return {text: 'A/V: audio stopped', cls: ''};
  const L = a.latency, out = S.ctx?.outputLatency, base = S.ctx?.baseLatency;
  const lines = [`A/V    audio ${fmt(av.audioMs, 1)} ms = model+resampler ${fmt(L.algorithmicMs, 1)} + buffer ${fmt(L.bufferMs, 1)}${av.extraMs ? ' + match ' + fmt(av.extraMs, 1) : ''}`];
  if (av.videoMs == null) lines.push('       video: not running (start the camera effects to measure its delay)');
  else lines.push(`       video ${fmt(av.videoMs, 0)} ms (mean of ${Math.min(60, av.videoN)}, max ${fmt(av.videoMax, 0)}) capture → output canvas${av.videoBasis === 'captureTime' ? ' · measured from the camera capture timestamp' : ' · ESTIMATE: from the frame-callback time, excludes camera/driver delay'}`);
  let cls = '';
  if (av.skewMs != null) {
    cls = av.status === 'in-sync' ? 'ok' : 'bad';
    const dir = av.skewMs > 0 ? 'audio ahead of picture' : av.skewMs < 0 ? 'audio behind picture' : 'aligned';
    lines.push(`       gap ${av.skewMs > 0 ? '+' : ''}${fmt(av.skewMs, 0)} ms (${dir}) · ${av.status === 'in-sync' ? 'inside' : 'OUTSIDE'} the +${AV_WINDOW.audioAheadMs} / −${AV_WINDOW.audioBehindMs} ms window${av.status === 'audio-late' ? ' (video is the faster track; match only delays audio)' : ''}`);
  }
  lines.push(`       excludes camera/mic hardware, output device, display · browser reports outputLatency ${out != null ? fmt(out * 1000, 0) + ' ms' : 'n/a'}, baseLatency ${base != null ? fmt(base * 1000, 1) + ' ms' : 'n/a'}`);
  return {text: lines.join('\n'), cls};
}
function matchStep() {      // every 500 ms: keep the gap inside the window by delaying the audio only (pulsefx-core/av-sync.mjs matchExtraDelay)
  const fx = S.fx; if (!fx) return;
  if (!$('fxaMatch').checked) { if (fx.extraDelayMs) fx.setExtraDelayMs(0); return; }
  const av = avNow(); if (!av) return;
  const r = matchExtraDelay({audioBaseMs: av.audioBaseMs, videoMs: av.videoMs, currentExtraMs: fx.extraDelayMs});
  if (r.changed) { fx.setExtraDelayMs(r.extraMs); log.info(`A/V match -> extra audio delay ${r.extraMs.toFixed(0)} ms (${r.reason})`); }
}
let lastScopeDelay = 0;
// ---- manifest-driven controls (models.json `controls`, resolved by listAudioModels) ----
const CTL = {};                                 // path -> value set by the user this session (re-applied on start)
const fmtCtl = (c, v) => (c.step < 0.01 ? (+v).toFixed(3) : c.step < 1 ? (+v).toFixed(2) : String(Math.round(v))) + (c.unit ? ' ' + c.unit : '');
const ctlId = path => 'fxaC_' + path.replace(/\./g, '_');
function entryById(id) { return listAudioModels({manifest: S.manifest}).find(m => m.id === id); }
/** Render one entry's sliders into host. values: path -> current value (else the entry default). */
function renderControls(host, entry, values = {}, title = '') {
  const cs = (entry?.controls || []).filter(c => !(host.id === 'fxaVadCtl' && c.target === 'model'));
  host.hidden = !cs.length; if (!cs.length) { host.innerHTML = ''; return; }
  host.innerHTML = (title ? `<div class="fxa-gl">${title}</div>` : '') + cs.map(c => {
    const v = values[c.path] ?? CTL[c.path] ?? c.default ?? c.min;
    return `<label class="row" data-path="${c.path}" ${c.showIf ? `data-show='${JSON.stringify(c.showIf)}'` : ''} title="${(c.note || c.path).replace(/"/g, '&quot;')} · ${c.path} (models.json controls.${c.group})">${c.label} <input type="range" id="${ctlId(c.path)}" min="${c.min}" max="${c.max}" step="${c.step}" value="${v}"><span class="fxa-val" id="${ctlId(c.path)}Val">${fmtCtl(c, v)}</span></label>`;
  }).join('');
  for (const c of cs) $(ctlId(c.path)).oninput = e => { const v = +e.target.value; $(ctlId(c.path) + 'Val').textContent = fmtCtl(c, v); CTL[c.path] = v; S.fx?.setControl(c.path, v); };
  applyShowIf();
}
function applyShowIf() { for (const r of document.querySelectorAll('#fxAudioSection [data-show]')) { const cond = JSON.parse(r.dataset.show); r.hidden = !Object.entries(cond).every(([k, v]) => k === 'vad.mode' ? $('fxaMode').value === v : true); } }
function vadControls(gate) { const e = entryById($('fxaVadEngine').value); const vals = {}; if (gate) for (const c of e?.controls || []) if (c.target === 'vad') { const k = c.key.split('.'); const v = k.reduce((a, x) => a?.[x], gate); if (v != null) vals[c.path] = v; } for (const c of e?.controls || []) if (gate) delete CTL[c.path]; renderControls($('fxaVadCtl'), e, vals, `${e?.label?.replace(/ \(.*$/, '') ?? 'VAD'} controls (models.json)`); }
function modelControls(params) {
  const e = entryById($('fxaModel').value), vals = {}; if (params) for (const c of e?.controls || []) if (c.target === 'model' && params[c.key] != null) vals[c.path] = params[c.key];
  renderControls($('fxaModelCtl'), e, vals, e?.controls?.length ? `${e.label} controls (official runtime parameters)` : '');
  const native = (e?.controls || []).some(c => c.path === 'model.attenLimDb');
  $('fxaLim').disabled = native; $('fxaLim').closest('label').title = native ? 'This model has its own (mask-domain) attenuation limit below; the generic slider is routed to it.' : 'SDK-side limit: enhanced*(1-a) + input*a with a = 10^(-limit/20). 100 dB = no limit.';
}
function applyStoredControls() {                // after start: the detector / model values the user set before
  const det = {}, mod = {}; for (const [p, v] of Object.entries(CTL)) { const [t, ...k] = p.split('.'); if (t === 'detector') det[k.join('.')] = v; else if (t === 'model') mod[k.join('.')] = v; }
  if (Object.keys(det).length) S.fx.setVadParams(det); if (Object.keys(mod).length) S.fx.setModelParams(mod);
}
function storedVad() { const o = {}; for (const [p, v] of Object.entries(CTL)) { const [t, ...k] = p.split('.'); if (t !== 'vad') continue; if (k.length === 2) (o[k[0]] ??= {})[k[1]] = v; else o[k[0]] = v; } return o; }
function execInfo() {
  const el = $('fxaExecInfo'); if (!el) return; const e = entryById($('fxaModel').value); const x = S.last?.execution, w = S.last?.worklet?.execution;
  const want = $('fxaExec').value || e?.execution || 'auto';
  if (!S.fx || !x) { el.textContent = `models.json: ${e?.execution ?? '—'}${$('fxaExec').value ? ' · override: ' + $('fxaExec').value : ''}`; return; }
  const wkLive = w && w.phase && w.phase !== 'off';
  el.textContent = `requested ${x.requested ?? want} · running in ${x.effective}${x.phase && x.phase !== 'off' ? ' (' + x.phase + ')' : ''} · ${x.reason ?? ''}${x.fallbacks ? ' · fallbacks ' + x.fallbacks : ''}${wkLive && w.procMs ? ` · worklet ${w.procMs.median}/${w.procMs.p95}/${w.procMs.max} ms per ${w.budgetMs} ms quantum (median/p95/max, ${w.timer})` : ''}${wkLive && w.loadMs != null ? ' · load stall ' + w.loadMs + ' ms' : ''}${x.error ? ' · ' + x.error : ''}`;
}

function readout() {
  const fx = S.fx; if (!fx) return;
  const a = fx.getStats().audio, w = a.worklet || {}, m = a.model, v = a.vad;
  const hop = m?.hopMs, budget = m?.frameMs && hop ? (100 * m.frameMs.median / hop) : null;
  const lines = [
    `active ${m?.id ?? '—'} · ${m ? m.rate / 1000 + ' kHz · hop ' + fmt(hop) + ' ms' : ''} · ${a.settings?.enabled ? (a.settings?.bypass ? 'A (original)' : 'B (processed)') : 'NS off'}${($('fxaModel').value && m?.id && $('fxaModel').value !== m.id) ? ' · PICKER ' + $('fxaModel').value + ' (not yet active)' : ''}${a.modelError ? ' · ERROR ' + a.modelError : ''}`,
    `frame  ${sm(m?.frameMs)} ms (${fmt(budget, 1)}% of hop)`,
    `tract  ${sm(m?.inferenceMs)} ms`,
    ...(m?.report?.kind === 'dfn3' && String(m.id || '').includes('dfn3') ? [`dfn3   lsnr ${fmt(m.report.lsnr, 1)} dB · stage ${m.report.stage ?? '—'} · beta ${m.report.params.postFilterBeta} · limit ${m.report.params.attenLimDb >= 100 ? 'none' : m.report.params.attenLimDb + ' dB'} · thresholds ${m.report.params.minDbThresh}/${m.report.params.maxDbErbThresh}/${m.report.params.maxDbDfThresh} dB`, `       frames: erb+df ${m.report.stageCounts.erbdf} · erb ${m.report.stageCounts.erb} · none ${m.report.stageCounts.none} · zero ${m.report.stageCounts.zero} · silent ${m.report.stageCounts.silent}`] : []),
    `exec   ${a.execution ? a.execution.effective + (a.execution.phase !== 'off' ? ' · ' + a.execution.phase : '') + ' · requested ' + a.execution.requested + (a.execution.fallbacks ? ' · fallbacks ' + a.execution.fallbacks : '') : '—'}${w.execution?.procMs ? ' · worklet ' + sm(w.execution.procMs) + ' ms per quantum' : ''}`,
    `replay ${sm(m?.replayMs)} ms (pre-roll)`,
    `VAD    ${v?.engine ?? '—'} · ${sm(v?.msPerChunk)} ms per ${fmt(v?.chunkMs, 0)} ms frame`,
    ...(v?.shadow ? [`vad2   ${v.shadow.engine} (compare, no gating) · ${sm(v.shadow.msPerChunk)} ms per ${fmt(v.shadow.chunkMs, 0)} ms frame · p ${fmt(v.shadow.probability)} vs ${fmt(v.probability)}`] : []),
    `       median / p95 / max, measured on this device`,
    `gate   ${v?.enabled ? v.state + ' · ' + v.mode + ' · ' + (v.gateMode === 'adaptive' ? 'adaptive (ours)' : 'fixed') : 'VAD off'} · p ${fmt(v?.probability)}`,
    ...(v?.detector?.kind === 'energy' ? [`energy ${fmt(v.detector.frameDb, 1)} dBFS (band) · floor ${fmt(v.detector.floorDb, 1)} dBFS${v.detector.voiced ? ' (frozen, voiced)' : ''} · on +${v.detector.onDb} / off +${v.detector.offDb} dB, abs ${v.detector.absFloorDb} dBFS · onset ${v.detector.onsetMs} ms · floor fall/rise ${v.detector.fallMs}/${v.detector.riseMs} ms`] : []),
    ...(v?.adaptive ? [`adapt  floor ${fmt(v.adaptive.floorDb, 1)} dBFS · talker ${fmt(v.adaptive.speechDb, 1)} dBFS${v.adaptive.frozen ? ' (floor frozen)' : ''}`, `       threshold ${fmt(v.adaptive.threshold, 2)} (base ${fmt(v.adaptive.baseThreshold, 2)}, shift ${v.adaptive.shift >= 0 ? '+' : ''}${fmt(v.adaptive.shift, 2)}) · stay ${fmt(v.adaptive.negativeThreshold, 2)}`] : []),
    `       onsets ${v?.onsets ?? 0} · speech ${fmt(100 * (v?.speechRatio ?? 0), 0)}% · gate open ${fmt(100 * (v?.suppressionDuty ?? 0), 0)}%`,
    `hops   run ${m?.framesRun ?? 0} · skipped ${m?.framesSkipped ?? 0}${m?.skipReason ? ' (' + m.skipReason + ')' : ''} · replays ${m?.replays ?? 0}`,
    `lat    ${fmt(a.latency?.algorithmicMs, 1)} model+resampler (${a.latency?.samples ?? '—'} smp, own minimum${a.latency?.switching ? ', switching' : ''}) + ${fmt(a.latency?.bufferMs, 1)} buffer${a.latency?.extraMs ? ' + ' + fmt(a.latency.extraMs, 1) + ' match' : ''} = ${fmt(a.latency?.totalMs, 1)} ms`,
    `buffer ${a.latency?.buffer?.adaptive ? 'adaptive' : 'fixed'} ${fmt(a.latency?.bufferMs, 2)} ms [${fmt(a.latency?.buffer?.minMs, 1)}..${fmt(a.latency?.buffer?.maxMs, 0)}] · grew ${a.latency?.buffer?.grows ?? 0}× · shrank ${a.latency?.buffer?.shrinks ?? 0}× · late quanta ${a.latency?.buffer?.lateQuanta ?? 0}`,
    `       headroom min ${w.headroomMinSamples != null ? fmt(w.headroomMinSamples / 48, 2) + ' ms' : '—'} (>0: replies arrive before they are needed) · sizes are design settings, not measurements`,
    `       (+ device I/O, not measured)`,
    `in     ${fmt(a.levels?.input?.rmsDb, 0)} dBFS rms · ${fmt(a.levels?.input?.peakDb, 0)} pk`,
    `out    ${fmt(a.levels?.output?.rmsDb, 0)} dBFS rms · ${fmt(a.levels?.output?.peakDb, 0)} pk`,
    `under  ${w.underrunSamples ?? 0} smp (${w.underrunQuanta ?? 0} quanta, fail-open to delayed input)`,
    `scope  ${fmt(S.scope?.drawMs, 2)} ms/draw (main thread) · wasm ${fmt((a.memoryBytes || 0) / 1048576, 0)} MB`,
  ];
  $('fxaStats').textContent = lines.join('\n'); execInfo(); if (S.fx) modelInfo();
  const av = avNow(), avt = avText(av, a), avEl = $('fxaAV'); avEl.innerHTML = `<span class="${avt.cls}">${avt.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span>`;
  const want = S.fx.latencySamples / 48000;   // the scope's 'before' delay line follows the live total latency (model switch, buffer, match)
  if (S.scope?.delay && Math.abs(want - lastScopeDelay) > 0.0005) { lastScopeDelay = want; S.scope.delay.delayTime.setTargetAtTime(want, S.ctx.currentTime, 0.05); }
  const bud = $('audioBudget');
  if (bud) {
    const note = bud.querySelector('.note'); if (note) note.innerHTML = `<b>${m?.id ?? ''}</b> · frame ${fmt(m?.frameMs?.median)} ms of ${fmt(hop)} ms hop (${fmt(budget, 1)}%) · VAD ${fmt(v?.msPerChunk?.median)} ms/32 ms · gate ${v?.enabled ? v.state : 'off'} · latency ${fmt(a.latency?.totalMs, 1)} ms (model ${fmt(a.latency?.algorithmicMs, 1)} + buffer ${fmt(a.latency?.bufferMs, 1)}${a.latency?.buffer?.adaptive ? ' adaptive' : ' fixed'}${a.latency?.extraMs ? ' + match ' + fmt(a.latency.extraMs, 0) : ''}) · A/V ${av?.skewMs != null ? (av.skewMs > 0 ? '+' : '') + fmt(av.skewMs, 0) + ' ms' + (av.videoBasis === 'captureTime' ? '' : ' (est.)') + (av.withinWindow ? '' : ' OUT') : 'video n/a'} · underruns ${w.underrunQuanta ?? 0}`;
    const bar = bud.querySelector('.bar i'); if (bar && budget != null) bar.style.width = Math.min(100, budget) + '%';
    const tag = bud.querySelector('h3 .tag'); if (tag) { tag.classList.remove('off'); tag.lastChild && (tag.lastChild.textContent = 'on'); }
  }
  const pill = $('pAudio'); if (pill) { pill.classList.remove('off'); pill.lastChild.textContent = a.settings?.enabled ? (m?.id || 'on') : 'NS off'; pill.title = 'pulsefx-audio running'; }
}

function probAt() {   // probability of the gate VAD and of the comparison VAD that apply to the sample now leaving the speakers
  const w = S.fx?._worklet; if (!w || !S.ctx) return null;
  const play = w.n + (S.ctx.currentTime - w.time) * 48000 - S.fx.latencySamples;
  const pick = a => { let b = null; for (const h of a) { if (h.i <= play) b = h; else break; } return b?.p ?? null; };
  return {a: pick(S.vadHist), b: S.last?.vad?.shadow ? pick(S.shadowHist) : null};
}
const vadList = () => (S.vadList ??= listAudioModels({type: 'vad', manifest: S.manifest}));      // the SDK's public list (frameMs, base, gate, enabled, reason)
const vadById = id => S.manifest ? vadList().find(v => v.id === id) : undefined;
function otherVad() { return $('fxaVadCmpEngine').value || null; }
/** Comparison partners: enabled VADs on a different detector instance than the gate's (the two Silero entries share one). */
function fillCmp() {
  const cur = vadById($('fxaVadEngine').value), keep = $('fxaVadCmpEngine').value;
  const opts = vadList().filter(v => v.enabled && v.base !== cur?.base);
  $('fxaVadCmpEngine').innerHTML = opts.map(v => `<option value="${v.id}">${v.label.replace(/ \(.*$/, '')}</option>`).join('');
  $('fxaVadCmpEngine').value = opts.some(v => v.id === keep) ? keep : (opts.find(v => v.engine === 'earshot-wasm') || opts[0])?.id || '';
}
function setProbLabel() { if (S.scope?.probLab) S.scope.probLab.textContent = `VAD probability (bar height = p): top = ${$('fxaVadEngine').value} (gate), bottom = ${$('fxaVadCmp').checked ? otherVad() : 'comparison off'}`; }
/** Put an engine's gate defaults into the controls: threshold, the adaptive sliders (shown only for gateMode 'adaptive'), threshold disabled for a binary detector. */
function applyGateUi(g, def) {
  if (!g) return;
  const set = (id, v, unit) => { $(id).value = v; $(id + 'Val').textContent = unit === 'ms' ? v + ' ms' : v.toFixed(2); };
  if (g.threshold != null) { $('fxaThr').value = Math.round(g.threshold * 100); $('fxaThrVal').textContent = g.threshold.toFixed(2); }
  if (g.minSpeechMs != null) set('fxaMinSp', g.minSpeechMs, 'ms'); if (g.minSilenceMs != null) set('fxaMinSil', g.minSilenceMs, 'ms'); if (g.speechPadMs != null) set('fxaPad', g.speechPadMs, 'ms');
  $('fxaAdaptive').hidden = g.gateMode !== 'adaptive';
  $('fxaThr').disabled = def?.engine === 'dsp-energy';
}
function vadInfo() {
  const el = $('fxaVadInfo'), v = vadById($('fxaVadEngine').value); if (!el || !v) return;
  const what = v.engine === 'earshot-wasm' ? 'Rust crate compiled to its own wasm (not Tract)' : v.engine === 'dsp-energy' ? 'pure DSP, no model, binary decision (design after go-mediatoolkit, MIT)' : 'Silero v6.3 on Tract wasm';
  const g = v.gate || {}, logic = g.gateMode === 'adaptive' ? `adaptive gate (ours): min speech ${g.minSpeechMs} ms, min silence ${g.minSilenceMs} ms, pad ${g.speechPadMs} ms, threshold follows the noise floor` : `fixed gate: enter ${g.threshold}, stay ${g.negativeThreshold}, ${g.hangoverMs} ms hangover`;
  el.textContent = `${what} · ${v.frameMs} ms frames · ${logic}${!v.enabled ? ' · NOT ENABLED: ' + (v.reason || 'parity pending') : ''}`;
}
function vadAt() {   // VAD decision that applies to the sample now leaving the speakers (decision index + total latency)
  const w = S.fx?._worklet; if (!w || !S.ctx) return null;
  const play = w.n + (S.ctx.currentTime - w.time) * 48000 - S.fx.latencySamples;
  let best = null; for (const h of S.vadHist) { if (h.i <= play) best = h; else break; }
  if (!best) return null;
  const v = S.last?.vad; return {state: v?.enabled ? (best.s ? (S.last.vad.state === 'warming' ? 'warming' : 'speech') : 'nonspeech') : null, run: best.run};
}

const clipFile = () => S.samples?.clips?.[$('fxaClip').value]?.file || 'noisy-speech-48k.wav';
const CLIP_LABEL = {'vctk-fullband': 'Full-band speech (VCTK, 48 kHz studio) + noise', 'vctk-16k': '16 kHz speech (same VCTK speech, 8 kHz band) + noise', librivox: 'LibriVox speech (MP3, ≈11 kHz) + noise', 'hard-cases': 'Hard noise cases (traffic, cafe, wind, rain, music, transients)'};
function sampleInfo() {
  const el = $('fxaSampleInfo'); if (!el) return;
  const kind = $('fxaInput').value; $('fxaClipRow').style.display = kind === 'clip' ? '' : 'none';
  if (kind === 'mic') { const r = S.inTrack?.getSettings?.().sampleRate; el.textContent = `Microphone: captured by the browser${r ? ' at ' + r / 1000 + ' kHz' : ''}, played into a 48 kHz AudioContext. Browser noise suppression, echo cancellation and AGC are off. Bandwidth depends on the device (not measured).`; return; }
  const c = S.samples?.clips?.[$('fxaClip').value], n = S.samples?.noise; if (!c) { el.textContent = ''; return; }
  const sp = c.speech, srcNote = c.speechNativeRateHz ? `speech from a ${c.speechNativeRateHz / 1000} kHz source, ≈${sp.bandwidthKHz} kHz bandwidth (measured)` : `speech ≈${sp.bandwidthKHz} kHz bandwidth (measured${$('fxaClip').value === 'librivox' ? '; MP3 source' : ''})`;
  el.textContent = `Sample: ${c.fileRateHz / 1000} kHz file · ${srcNote} · noise full-band (≈${n.bandwidthKHz} kHz). Speech energy above 12 kHz: ${sp.energyAboveDb['12']} dB, above 16 kHz: ${sp.energyAboveDb['16']} dB. Source: ${c.source}.`;
}
// NS picker state, driven by the audio SDK's events and stats (active id, load notes, settings.enabled),
// not by the dropdown value alone. Native <select> options cannot hold pills, so the state is also
// written into the option label (e.g. "DPDFNet-2 16 kHz · ready"). The pill next to the select uses
// the same helper and label set as the segmentation #mState pill; 'running'/'live' map to 'ready'.
const NS_NONE = '';
let modelsFilled = false;
function nsOn() { return !!(S.fx && ($('fxaNs')?.checked !== false) && (S.last?.settings?.enabled !== false)); }
function nsStateFor(id) {
  if (!id) return 'off';
  if (S.modelError && (!S.modelErrorId || S.modelErrorId === id)) return 'error';
  if (!nsOn() && S.fx) return 'off';
  if (!S.fx) return 'idle';
  if (S.loadNote?.id === id && S.loadNote.state === 'loading') return 'preparing';
  const active = S.last?.model?.id || S.fx?.info?.model || null;
  if (active === id && nsOn()) return 'ready';
  if (S.fx.info?.loaded?.includes(id) || (S.loadNote?.id === id && (S.loadNote.state === 'loaded' || S.loadNote.state === 'cached'))) return 'ready';
  if ($('fxaModel')?.value === id && active && active !== id) return 'preparing';
  return 'idle';
}
function modelOptionText(m) {
  const base = `${m.label}${m.enabled === false ? ' — ' + (m.reason || 'parity pending') : m.heavy ? ' (heavy)' : ''}`;
  const st = nsStateFor(m.id);
  return st && st !== 'idle' ? `${base} · ${st}` : base;
}
async function fileOk(url) {
  try { return (await fetch(url, {method: 'HEAD'})).ok; } catch { return false; }
}
function audioFiles(entry) {
  if (entry?.files?.length) return entry.files;
  const parent = entry?.instanceOf && (S.manifest.models || []).find(m => m.id === entry.instanceOf);
  return parent?.files || [];
}
function remoteWeights(entry) {
  const urls = Array.isArray(entry?.url) ? entry.url : [];
  const files = audioFiles(entry);
  if (!files.length) return false;
  if (urls.length === 1 && /\.tar\.gz($|\?)/i.test(urls[0]) && files.length > 1) return true;
  return files.every((_, i) => /^https:\/\//i.test(urls[i] || '') && !/\.tar\.gz($|\?)/i.test(urls[i]));
}
function audioFileUrl(entry, file) {
  const raw = (S.manifest.models || []).find(m => m.id === entry?.id) || entry;
  if (raw?.location === 'wasm' || String(file).endsWith('.wasm')) return '/pulsefx-audio/' + String(file).split('/').pop();
  return WEIGHTS + file;
}
async function markMissingAudio() {
  const label = ' — not included';
  const sel = $('fxaModel');
  if (sel && S.manifest) {
    for (const o of [...sel.options]) {
      const m = S.manifest.suppression.find(x => x.id === o.value);
      const files = audioFiles(m);
      if (!files.length || o.disabled || remoteWeights(m)) continue;
      if ((await Promise.all(files.map(f => fileOk(audioFileUrl(m, f))))).every(Boolean)) continue;
      o.disabled = true;
      if (!o.textContent.includes('not in this preview')) o.textContent += label;
    }
    if (sel.selectedOptions[0]?.disabled) {
      const next = [...sel.options].find(o => !o.disabled);
      if (next) sel.value = next.value;
    }
  }
  const clips = $('fxaClip');
  if (clips && S.samples?.clips) {
    for (const o of [...clips.options]) {
      const file = S.samples.clips[o.value]?.file;
      if (!file || await fileOk(SAMPLES + file)) continue;
      o.disabled = true;
      if (!o.textContent.includes('not in this preview')) o.textContent += label;
    }
    if (clips.selectedOptions[0]?.disabled) {
      const next = [...clips.options].find(o => !o.disabled);
      if (next) clips.value = next.value;
    }
    if ($('fxaInput')) $('fxaInput').value = 'clip';
    sampleInfo();
  }
  const vad = $('fxaVadEngine');
  if (vad) {
    for (const o of [...vad.options]) {
      const entry = vadById(o.value);
      const files = audioFiles(entry);
      if (!files.length || remoteWeights(entry)) continue;
      if ((await Promise.all(files.map(f => fileOk(audioFileUrl(entry, f))))).every(Boolean)) continue;
      o.disabled = true;
      if (!o.textContent.includes('not in this preview')) o.textContent += label;
    }
    if (vad.selectedOptions[0]?.disabled) {
      const next = [...vad.options].find(o => !o.disabled);
      if (next) vad.value = next.value;
    }
  }
}
function fillModelSelect() {
  const sel = $('fxaModel'); if (!sel || !S.manifest) return;
  const keep = modelsFilled ? sel.value : null;
  const noneLab = `None: no noise suppression${nsStateFor(NS_NONE) === 'off' ? ' · off' : ''}`;
  sel.innerHTML = `<option value="${NS_NONE}">${noneLab}</option>` + S.manifest.suppression.map(m => `<option value="${m.id}" ${m.enabled === false ? 'disabled' : ''} title="${(m.enabled === false ? 'Not enabled: ' + (m.reason || 'parity pending') + '. ' : '') + m.licence.replace(/"/g, '&quot;')}">${modelOptionText(m)}</option>`).join('');
  if (keep != null && [...sel.options].some(o => o.value === keep)) sel.value = keep;
  else {
    const def = S.manifest.suppression.find(m => m.default && m.enabled !== false) || S.manifest.suppression.find(m => m.enabled !== false);
    if (def) sel.value = def.id;
  }
  modelsFilled = true;
}
function refreshModelOptions() {
  const sel = $('fxaModel'); if (!sel?.options.length) return fillModelSelect();
  for (const o of sel.options) {
    if (!o.value) o.textContent = `None: no noise suppression${nsStateFor(NS_NONE) === 'off' ? ' · off' : ''}`;
    else { const m = entryById(o.value); if (m) o.textContent = modelOptionText(m); }
  }
}
function applySdkState(s) {
  if (!s) return;
  S.sdkState = {state: s.state, id: s.id ?? null, fraction: s.fraction};
  updateNsPill();
}
function updateNsPill() {
  const picked = $('fxaModel')?.value ?? NS_NONE;
  if (S.modelError && (!S.modelErrorId || S.modelErrorId === picked)) { setModelState($('fxaState'), 'error', 0, $('fxaBar')); return; }
  const s = S.sdkState;
  const state = !picked || !s ? 'idle' : (s.id && s.id !== picked ? 'idle' : s.state);
  setModelState($('fxaState'), state || 'idle', s?.fraction, $('fxaBar'));
}
function applyModelPick(id) {
  S.modelError = null; S.modelErrorId = null;
  if (!id) {
    S.loadNote = null;
    if ($('fxaNs')) $('fxaNs').checked = false;
    S.fx?.setEnabled(false);
    S.fx?.setModel(null);   // drop the leftover lane (and its 16k/8k resamplers); delay stays at the previous model's A
  } else {
    beginLoadNote(id);
    if ($('fxaNs') && !$('fxaNs').checked) { $('fxaNs').checked = true; S.fx?.setEnabled(true); }
    else if (S.fx && S.last?.settings?.enabled === false) { if ($('fxaNs')) $('fxaNs').checked = true; S.fx.setEnabled(true); }
    S.fx?.setModel(id);
  }
  modelInfo(); modelControls(); execInfo();
}
function syncVadUi() {
  const on = !!$('fxaVad')?.checked;
  if ($('fxaMode')) $('fxaMode').disabled = !on;
  if ($('fxaVadEngine')) $('fxaVadEngine').disabled = !on;
}

function beginLoadNote(id) {
  if (!id) { S.loadNote = null; return; }
  S.loadNote = S.fx?.info?.loaded?.includes(id) ? {id, state: 'cached'} : {id, state: 'loading'};
}
function modelInfo() {
  refreshModelOptions(); updateNsPill();
  const el = $('fxaModelInfo'), picked = $('fxaModel').value;
  if (!el) return;
  if (!picked) {
    el.textContent = 'NS off: no noise-suppression model is running (passthrough). The previous model\'s delay is kept so the audio does not jump; the VAD can still run if the voice gate is on. Video is unaffected.';
    return;
  }
  const m = S.manifest?.suppression.find(x => x.id === picked); if (!m) return;
  const k = m.rate / 1000;
  const active = S.last?.model?.id || S.fx?.info?.model || null;
  const workletId = S.last?.worklet?.execution?.id || S.last?.execution?.inlineId || null;
  const phase = S.last?.execution?.phase;
  let t = `active: ${active ?? '—'} · selected: ${picked}`;
  if (active && picked && active !== picked) t += ' · waiting for the selected model to load or take over';
  if (workletId && phase && phase !== 'off' && workletId !== active) t += ` · worklet still on ${workletId} (${phase})`;
  t += m.rate >= 48000 ? ` · Native ${k} kHz: full band, output to 24 kHz` : ` · Native ${k} kHz: the SDK resamples 48 → ${k} → 48 kHz; output stays 48 kHz, but content above ${k / 2} kHz is removed`;
  try { t += ` · own latency ${(minLatencySamples({rate: m.rate, N: m.nfft, H: m.hop, lag: m.lag || 0}) / 48).toFixed(1)} ms (frame${m.lag ? ' + model look-ahead' : ''}${m.rate < 48000 ? ' + resampler' : ''}, before the jitter buffer)`; } catch {}
  if (m.rate === 8000) t += ' (the 16 → 8 kHz stage low-passes at ≈3.7 kHz: narrowband, telephone-like)';
  if (m.runtime === 'tract-pulse') t += ' · runs on the pulsed Tract build (pulsefx_audio.wasm, second ≈19 MB wasm, fetched on first use)';
  if (m.enabled !== false) t += ` · runs in: ${m.execution || (m.heavy ? 'worker' : 'auto')} (models.json; change with "Runs in")`;
  if (m.enabled === false) t += ` · NOT ENABLED: ${m.reason || 'parity pending'}`;
  else { if (m.heavy) t += ' · heavy model: may not keep up on a slow CPU (late frames play the original audio)'; if (m.lazy) t += S.fx?.info?.loaded?.includes(m.id) ? ' · already downloaded' : ' · downloaded on first use'; }
  const n = S.loadNote;
  if (n && n.id === picked) {
    if (n.state === 'loading') t += ` · loading ${n.id}…`;
    else if (n.state === 'loaded' && n.ms != null) t += ` · ${n.id} loaded in ${n.ms} ms`;
    else if (n.state === 'cached') t += ` · ${n.id} cached/already loaded`;
  }
  if (S.modelError && (!S.modelErrorId || S.modelErrorId === picked)) t += ` · LOAD ERROR: ${S.modelError}`;
  el.textContent = t;
}
async function fetchCached(url, cacheName) {
  const cache = globalThis.caches ? await caches.open(cacheName).catch(() => null) : null;
  const hit = cache && await cache.match(url).catch(() => null);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  if (cache) await cache.put(url, new Response(buf.slice(0))).catch(() => {});
  return buf;
}
async function makeInput(kind) {
  if (kind === 'mic') {
    const ms = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1}});
    return {track: ms.getAudioTracks()[0], stop: () => ms.getTracks().forEach(t => t.stop())};
  }
  const buf = await S.ctx.decodeAudioData(await fetchCached(SAMPLES + clipFile(), 'pulsefx-audio-samples'));
  const src = S.ctx.createBufferSource(); src.buffer = buf; src.loop = true;
  const dest = S.ctx.createMediaStreamDestination(); src.connect(dest); src.start();
  return {track: dest.stream.getAudioTracks()[0], stop: () => { try { src.stop(); } catch {} }};
}

function wireFx() {
  S.fx.addEventListener('modelparams', e => modelControls(e.detail.params));
  S.fx.addEventListener('execution', () => execInfo());
  S.fx.addEventListener('stats', () => { S.last = S.fx.getStats().audio; const h = S.last.vad?.history || []; for (const e of h) if (!S.vadHist.length || e.i > S.vadHist[S.vadHist.length - 1].i) S.vadHist.push(e); if (S.vadHist.length > 400) S.vadHist.splice(0, S.vadHist.length - 400); const hs = S.last.vad?.shadow?.history || []; for (const e of hs) if (!S.shadowHist.length || e.i > S.shadowHist[S.shadowHist.length - 1].i) S.shadowHist.push(e); if (S.shadowHist.length > 400) S.shadowHist.splice(0, S.shadowHist.length - 400); updateNsPill(); });
  S.fx.addEventListener('vadchange', e => { S.vadHist = []; S.shadowHist = []; applyGateUi(e.detail.gate, vadById(e.detail.id)); vadControls(e.detail.gate); vadInfo(); fillCmp(); if ($('fxaVadCmp').checked) S.fx.setVadShadow(otherVad()); setProbLabel(); });
  S.fx.addEventListener('state', e => applySdkState(e.detail));
  // Worker logs are recorded by createAudioEffects through pulsefx-core/logger.mjs.
  S.fx.addEventListener('error', e => { log.error(e.detail.message); S.modelError = e.detail.message; S.modelErrorId = e.detail.id || $('fxaModel').value || null; modelInfo(); $('fxaStats').textContent = ( $('fxaStats').textContent || '') + '\nerror: ' + e.detail.message; });
  S.fx.addEventListener('modelloading', e => { if (e.detail?.id && e.detail.id === $('fxaModel').value) S.loadNote = {id: e.detail.id, state: 'loading'}; modelInfo(); });
  S.fx.addEventListener('modelloaded', e => { if (e.detail?.id && S.modelError && (S.modelErrorId === e.detail.id || String(S.modelError).includes(e.detail.id))) { S.modelError = null; S.modelErrorId = null; } if (e.detail?.id && e.detail.id === $('fxaModel').value) S.loadNote = {id: e.detail.id, state: 'loaded', ms: e.detail.ms}; modelInfo(); });
  S.fx.addEventListener('modelchange', e => { if (e.detail?.id && e.detail.id === $('fxaModel').value) { S.modelError = null; S.modelErrorId = null; if (!S.loadNote || S.loadNote.id !== e.detail.id) S.loadNote = {id: e.detail.id, state: 'cached'}; else if (S.loadNote.state === 'loading') S.loadNote = {id: e.detail.id, state: 'cached'}; } modelInfo(); const mod = {}; for (const [p, v] of Object.entries(CTL)) if (p.startsWith('model.') && entryById($('fxaModel').value)?.controls?.some(c => c.path === p)) mod[p.slice(6)] = v; if (Object.keys(mod).length) S.fx.setModelParams(mod); });
  ['speechstart', 'speechend'].forEach(t => S.fx.addEventListener(t, () => { S.events = (S.events || 0) + 1; }));
}
function hookOutput() {
  const outNode = S.ctx.createMediaStreamSource(new MediaStream([S.outTrack])), inNode = S.ctx.createMediaStreamSource(new MediaStream([S.inTrack]));
  S.monitor = S.ctx.createGain(); S.monitor.gain.value = $('fxaMon').checked ? 1 : 0; outNode.connect(S.monitor).connect(S.ctx.destination);
  S.outNode = outNode; S.inNode = inNode;
  S.scope.attach(S.ctx, inNode, outNode, S.fx.latencySamples / 48000); S.scope.vadAt = vadAt; S.scope.probAt = probAt; setProbLabel(); S.scope.start();
  S.timer = setInterval(readout, 250); S.matchTimer = setInterval(matchStep, 500); $('fxaAdapt').checked || S.fx.setAdaptiveBuffer(false);
  $('fxaStart').textContent = 'Stop audio'; $('fxaAB').disabled = false;
  S.running = true;
}
async function start() {
  if (S.starting) return; S.starting = true; $('fxaStart').disabled = true;
  const reuse = !!(S.fx && S.ctx);
  const picked = $('fxaModel').value;
  if (!reuse) {
    $('fxaStats').textContent = 'audio: loading Tract wasm and models…';
    S.loadNote = picked ? {id: picked, state: 'loading'} : null;
    updateNsPill();
  } else applySdkState({state: 'live', id: S.fx.info.model || picked || null});
  try {
    if (!reuse) {
      S.ctx = new AudioContext({sampleRate: 48000, latencyHint: 'interactive'});
      S.fx = await createAudioEffects({audioContext: S.ctx, manifest: S.manifest, wasmUrl: WASM, weightsUrl: WEIGHTS, model: picked, vadEngine: $('fxaVadEngine').value, onState: applySdkState,
        vad: {enabled: $('fxaVad').checked, mode: $('fxaMode').value, threshold: +$('fxaThr').value / 100, ...($('fxaAdaptive').hidden ? {} : {minSpeechMs: +$('fxaMinSp').value, minSilenceMs: +$('fxaMinSil').value, speechPadMs: +$('fxaPad').value}), ...storedVad()}, settings: {enabled: $('fxaNs').checked, attenLimDb: +$('fxaLim').value}});
      applyStoredControls(); if ($('fxaExec').value) S.fx.setExecution($('fxaExec').value);
      wireFx();
    } else if (S.ctx.state !== 'running') await S.ctx.resume().catch(() => {});
    S.src = await makeInput($('fxaInput').value); S.inTrack = S.src.track; sampleInfo();
    S.outTrack = reuse ? await S.fx.replaceInput(S.inTrack) : await S.fx.process(S.inTrack);
    hookOutput();
    log.info(`running ${S.fx.info.model}, loaded ${S.fx.info.loaded.join(', ')}, init ${S.fx.info.initMs} ms, latency ${S.fx.getStats().audio.latency.totalMs.toFixed(1)} ms${reuse ? ' (reused)' : ''}`);
    { const mid = S.fx.info.model, ms = S.fx.info.loadMs?.[mid]; S.loadNote = mid ? (ms != null ? {id: mid, state: 'loaded', ms} : {id: mid, state: 'cached'}) : null;
      if (S.fx.info.modelError) { S.modelError = S.fx.info.modelError; S.modelErrorId = S.fx.info.requested || picked || null; log.error('pulsefx-audio: ' + S.fx.info.modelError); }
      modelInfo(); }
  } catch (e) { console.error(e); $('fxaStats').textContent = 'audio: failed to start: ' + (e.message || e); await stop(true); }
  finally { S.starting = false; $('fxaStart').disabled = false; }
}
async function stop(dispose) {
  clearInterval(S.timer); clearInterval(S.matchTimer); lastScopeDelay = 0; S.scope?.stop(); S.scope?.detach(); S.src?.stop();
  try { S.monitor?.disconnect(); } catch {}
  try { S.outNode?.disconnect(); } catch {}
  try { S.inNode?.disconnect(); } catch {}
  if (dispose) { await S.fx?.dispose(); if (S.ctx) await S.ctx.close().catch(() => {}); S.fx = null; S.ctx = null; }
  else if (S.ctx) await S.ctx.suspend().catch(() => {});
  Object.assign(S, {running: false, src: null, inTrack: null, outTrack: null, outNode: null, inNode: null, monitor: null, vadHist: [], shadowHist: [], last: null});
  $('fxaStart').textContent = 'Start audio'; $('fxaAB').disabled = true; $('fxaStats').textContent = 'audio: stopped'; $('fxaAV').textContent = 'A/V: audio stopped';
  const pill = $('pAudio'); if (pill) { pill.classList.add('off'); pill.lastChild.textContent = 'off'; }
  applySdkState({state: 'idle', id: null});
  modelInfo();
}
function setAB(which) {
  S.ab = which; const b = $('fxaAB'); b.textContent = which === 'A' ? 'A · original' : 'B · processed'; b.className = 'fxa ' + (which === 'A' ? 'ab-a' : 'ab-b');
  S.fx?.setBypass(which === 'A');
}

async function init() {
  if (!el()) return;
  S.manifest = await loadAudioManifest();
  S.samples = await (await fetch(SAMPLES + 'samples.json')).json().catch(() => null);
  $('fxaClip').innerHTML = Object.keys(S.samples?.clips || {}).map(k => `<option value="${k}">${CLIP_LABEL[k] || k}</option>`).join('');
  $('fxaClip').value = [...$('fxaClip').options].some(o => o.value === 'librivox') ? 'librivox' : 'vctk-fullband';
  if ($('fxaInput')) $('fxaInput').value = 'clip';
  sampleInfo();
  fillModelSelect();
  modelInfo();
  markMissingAudio();
  $('fxaVadEngine').innerHTML = vadList().map(v => `<option value="${v.id}" ${v.default ? 'selected' : ''} ${!v.enabled ? 'disabled' : ''} title="${(v.licence || '').replace(/"/g, '&quot;')}">${v.label}${!v.enabled ? ' — ' + (v.reason || 'parity pending') : ''} · ${v.frameMs} ms</option>`).join('');
  vadInfo(); fillCmp(); applyGateUi(vadById($('fxaVadEngine').value)?.gate, vadById($('fxaVadEngine').value));
  $('fxaMode').innerHTML = VAD_MODES.map(m => `<option value="${m}">${m}</option>`).join('');
  vadControls(vadById($('fxaVadEngine').value)?.gate); modelControls(); execInfo(); syncVadUi(); modelInfo();
  $('fxaExec').onchange = e => { S.fx?.setExecution(e.target.value || null); execInfo(); };
  S.scope = new AudioScope($('fxaScope'));
  $('fxaStart').onclick = () => (S.running ? stop() : start());
  $('fxaAB').onclick = () => setAB(S.ab === 'A' ? 'B' : 'A');
  document.addEventListener('keydown', e => { if (e.key === 'b' && S.fx && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) setAB(S.ab === 'A' ? 'B' : 'A'); });
  $('fxaNs').onchange = e => { S.fx?.setEnabled(e.target.checked); modelInfo(); };
  $('fxaModel').onchange = e => applyModelPick(e.target.value);
  $('fxaClip').onchange = async () => { sampleInfo(); if (S.running) { await stop(); await start(); } };
  $('fxaLim').oninput = e => { const v = +e.target.value; $('fxaLimVal').textContent = v >= 100 ? 'none' : v + ' dB'; S.fx?.set({attenLimDb: v}); };
  $('fxaVadEngine').onchange = e => {
    const d = vadById(e.target.value); vadInfo(); fillCmp();
    if (S.fx) S.fx.setVad({engine: e.target.value});            // the worker answers with 'vadchange' (gate defaults of the entry, comparison re-pointed)
    else { applyGateUi(d?.gate, d); vadControls(d?.gate); }
    setProbLabel();
  };
  $('fxaVadCmpEngine').onchange = () => { if ($('fxaVadCmp').checked) { S.fx?.setVadShadow(otherVad()); S.shadowHist = []; } setProbLabel(); };
  $('fxaVadCmp').onchange = e => { S.fx?.setVadShadow(e.target.checked ? otherVad() : null); S.shadowHist = []; setProbLabel(); };
  $('fxaVad').onchange = e => { S.fx ? S.fx.setVad({enabled: e.target.checked}) : 0; syncVadUi(); };
  for (const [id, key] of [['fxaMinSp', 'minSpeechMs'], ['fxaMinSil', 'minSilenceMs'], ['fxaPad', 'speechPadMs']]) $(id).oninput = e => { $(id + 'Val').textContent = e.target.value + ' ms'; S.fx?.set({vad: {[key]: +e.target.value}}); };
  $('fxaMode').onchange = e => { S.fx?.set({vad: {mode: e.target.value}}); applyShowIf(); };
  $('fxaThr').oninput = e => { const t = +e.target.value / 100; $('fxaThrVal').textContent = t.toFixed(2); S.fx?.set({vad: {threshold: t}}); };
  $('fxaAdapt').onchange = e => S.fx?.setAdaptiveBuffer(e.target.checked);
  $('fxaMon').onchange = e => { if (S.monitor) S.monitor.gain.value = e.target.checked ? 1 : 0; };
  $('fxaInput').onchange = async e => { sampleInfo(); $('fxaMon').checked = e.target.value !== 'mic'; if (S.running) { await stop(); await start(); } };
  // ---- Pop-out view: a floating panel inside the stage, opened fully inside the visible area, dragged by its header, clamped on resize, position remembered.
  const POS_KEY = 'fxa.popout.pos';
  const stageEl = () => document.querySelector('main.stage') || document.body;
  /** The area the float may occupy: the stage box intersected with the viewport (the stage can extend past the window). */
  const bounds = () => {
    const st = stageEl(), r = st.getBoundingClientRect(), pad = 4;
    const l = Math.max(r.left, 0), t = Math.max(r.top, 0), rt = Math.min(r.right, innerWidth), bt = Math.min(r.bottom, innerHeight);
    return {l: l + pad, t: t + pad, r: rt - pad, b: bt - pad, ox: r.left, oy: r.top};      // ox/oy: stage origin (the float is positioned against it)
  };
  const clampPos = (f, x, y) => {                      // x, y relative to the stage's padding box
    const B = bounds(), w = f.offsetWidth, h = f.offsetHeight;
    const minX = B.l - B.ox, maxX = Math.max(minX, B.r - B.ox - w), minY = B.t - B.oy, maxY = Math.max(minY, B.b - B.oy - h);
    return {x: Math.min(Math.max(x, minX), maxX), y: Math.min(Math.max(y, minY), maxY)};
  };
  const place = (f, x, y) => { const p = clampPos(f, x, y); Object.assign(f.style, {left: p.x + 'px', top: p.y + 'px', right: 'auto', bottom: 'auto'}); return p; };
  const savePos = f => { try { localStorage.setItem(POS_KEY, JSON.stringify({x: parseFloat(f.style.left), y: parseFloat(f.style.top), w: f.offsetWidth, h: f.offsetHeight})); } catch {} };
  const closePop = () => {
    const f = $('fxaScopeFloat'); if (!f) return;
    f._ro?.disconnect(); removeEventListener('resize', f._onResize); $('fxaScopeHome').append($('fxaScope')); f.remove(); $('fxaPop').textContent = 'Pop out view';
  };
  const openPop = () => {
    const f = document.createElement('div'); f.className = 'float'; f.id = 'fxaScopeFloat';
    f.innerHTML = '<h3><span>Audio · before / after NS</span><button class="fclose" title="Close (put the view back in the panel)" aria-label="Close">×</button></h3>';
    const h = f.querySelector('h3'), x = f.querySelector('.fclose');
    x.addEventListener('pointerdown', e => e.stopPropagation()); x.onclick = closePop;
    f.append($('fxaScope')); stageEl().append(f); $('fxaPop').textContent = 'Put view back';
    const B = bounds(); f.style.width = Math.min(520, Math.max(240, B.r - B.l)) + 'px';     // never wider than the visible stage
    f.style.maxHeight = Math.max(120, B.b - B.t) + 'px';
    let saved = null; try { saved = JSON.parse(localStorage.getItem(POS_KEY)); } catch {}
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      if (saved.w) f.style.width = Math.min(saved.w, B.r - B.l) + 'px'; if (saved.h) f.style.height = Math.min(saved.h, B.b - B.t) + 'px';
      place(f, saved.x, saved.y);
    } else {                                           // first open: centred over the visible stage
      const w = f.offsetWidth, hh = f.offsetHeight;
      place(f, (B.l + B.r) / 2 - w / 2 - B.ox, (B.t + B.b) / 2 - hh / 2 - B.oy);
    }
    h.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const r = f.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, o = bounds();
      f.classList.add('dragging'); h.setPointerCapture(e.pointerId);
      const move = ev => { const b = bounds(); place(f, ev.clientX - dx - b.ox, ev.clientY - dy - b.oy); };
      const up = () => { f.classList.remove('dragging'); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); savePos(f); };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
      e.preventDefault();
    });
    f._onResize = () => {                              // keep it inside after a window resize: limit its size to the visible stage first, then its position
      const b = bounds(); f.style.maxHeight = Math.max(120, b.b - b.t) + 'px'; f.style.maxWidth = Math.max(240, b.r - b.l) + 'px';
      place(f, parseFloat(f.style.left), parseFloat(f.style.top));
    };       // keep it inside after a window resize
    addEventListener('resize', f._onResize);
    f._ro = new ResizeObserver(() => { f._onResize(); }); f._ro.observe(f);                        // and after the user resizes the float itself
    f.addEventListener('pointerup', () => { if (f.style.left) savePos(f); });                     // remembers a resize-handle drag too
  };
  $('fxaPop').onclick = () => { $('fxaScopeFloat') ? closePop() : openPop(); };
}
init().catch(e => console.error('pulsefx-audio panel', e));
