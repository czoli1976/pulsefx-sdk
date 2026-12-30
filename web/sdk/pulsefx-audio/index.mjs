// pulsefx-audio public API (test-page SDK copy). Track in, track out: the page owns getUserMedia (or any other source),
// hands pulsefx-audio a MediaStreamTrack and gets a processed MediaStreamTrack back. Inference runs on Tract (wasm) in a
// light models default to auto (worklet when not heavy and the on-device p95 per hop is < 0.5 × 2.667 ms), heavy models default to the worker; a model whose models.json `execution` is 'worklet' (or 'auto' and light enough) runs inside the AudioWorklet instead,
// without the jitter buffer, and falls back to the worker on late quanta (pulsefx-audio-worklet.js). 48 kHz AudioContext required (Chrome resamples the mic into it).
import {VAD_DEFAULTS, VAD_MODES, VAD_GATE_MODES} from './gate.mjs';
import {ADAPTIVE_DEFAULTS} from './adaptive.mjs';
import {PIPELINE_DEFAULTS} from './pipeline.mjs';
import {JITTER_DEFAULTS} from './jitter.mjs';
import {normalizeManifest, listAudioModels, MODEL_TYPES, EXECUTION_MODES, CONTROL_TARGETS, resolveControls} from './manifest.mjs';
import {ENERGY_DEFAULTS} from './engines.mjs';
import {DFN3_DEFAULTS} from './dfn3.mjs';
import {createLogger} from '../pulsefx-core/logger.mjs';
export {VAD_DEFAULTS, VAD_MODES, VAD_GATE_MODES, ADAPTIVE_DEFAULTS, PIPELINE_DEFAULTS, JITTER_DEFAULTS, ENERGY_DEFAULTS, DFN3_DEFAULTS, listAudioModels, normalizeManifest, resolveControls, MODEL_TYPES, EXECUTION_MODES, CONTROL_TARGETS};
/** Noise-suppression id used when `model` is omitted. Matches the `default: true` entry in models.json (DeepFilterNet3, pulsed Tract). */
export const DEFAULT_NS_MODEL = 'dfn3-48k';
const log = createLogger('pulsefx-audio');

const HERE = new URL('./', import.meta.url);
/** models.json, normalised (a single `models` list with `type: 'ns' | 'vad'`; the earlier {suppression, vad} shape is still accepted). */
export async function loadAudioManifest(url = new URL('models.json', HERE)) { const r = await fetch(url); if (!r.ok) throw new Error(`models.json: HTTP ${r.status}`); return normalizeManifest(await r.json()); }

/**
 * @param {object} o
 * @param {AudioContext} [o.audioContext]  must run at 48000 Hz; created if omitted
 * @param {string|URL} o.wasmUrl            Tract wasm (the page's fx_tract_wasm.wasm)
 * @param {string|URL} o.weightsUrl         folder holding the files named in models.json
 * @param {string} [o.model]                suppression model id (default: manifest `default`, DeepFilterNet3 `dfn3-48k`)
 * @param {object} [o.vad]                  VAD_DEFAULTS overrides
 * @param {number} [o.bufferMs=5.33]        initial jitter buffer (one 128-sample render quantum above a prompt worker); adaptive unless o.adaptive === false
 * @param {boolean} [o.adaptive=true]       grow the buffer on late frames, shrink it slowly when stable (jitter.mjs JITTER_DEFAULTS; o.jitter overrides)
 * @param {'model'|'constant'} [o.latency='model']  model = every model runs at its own minimum latency (a switch crossfades over
 *                                           switchFadeMs); constant = all models padded to the slowest one (no latency change on a switch)
 * @param {number} [o.extraDelayMs=0]       extra audio delay (A/V match), changeable with setExtraDelayMs()
 */
export async function createAudioEffects(o = {}) {
  const onState = typeof o.onState === 'function' ? o.onState : () => {};
  onState({state: 'preparing', id: o.model || null});
  const ctx = o.audioContext || new AudioContext({sampleRate: 48000, latencyHint: 'interactive'});
  if (ctx.sampleRate !== 48000) throw new RangeError(`pulsefx-audio needs a 48000 Hz AudioContext (got ${ctx.sampleRate})`);
  if (o.vad?.enabled) throw new Error('The voice gate is not in this release.');
  const manifest = o.manifest ? normalizeManifest(o.manifest) : await loadAudioManifest();
  const model = o.model || manifest.suppression.find(m => m.default)?.id || DEFAULT_NS_MODEL;
  const vadEngine = o.vadEngine || manifest.vad?.id || null;
  const events = new EventTarget();
  const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, {detail}));
  await ctx.audioWorklet.addModule(new URL('pulsefx-audio-worklet.js', HERE));
  const worker = new Worker(new URL('pulsefx-audio-worker.mjs', HERE), {type: 'module', name: 'pulsefx-audio'});
  const chan = new MessageChannel();
  let stats = null, worklet = null, ready, nodes = [], vadState = null, info = null, api = null;
  const settings = {...PIPELINE_DEFAULTS, ...(o.settings || {})};
  const jitterOpts = {...(o.jitter || {})}; if (o.bufferMs != null) jitterOpts.initial = Math.round(o.bufferMs * 48);
  const adaptive = o.adaptive !== false; let extraSamples = Math.round((o.extraDelayMs || 0) * 48);
  const readyP = new Promise((res, rej) => { ready = {res, rej}; });
  let modelWait = null;
  const abortError = message => Object.assign(new Error(message), {name: 'AbortError'});
  function finishModelWait(error, detail) {
    if (!modelWait) return;
    const wait = modelWait;
    modelWait = null;
    clearTimeout(wait.timer);
    if (error) wait.reject(error);
    else wait.resolve(detail);
  }
  worker.onmessage = e => {
    const m = e.data;
    if (m.type === 'ready') { ready.res(m); emit('ready', m); }
    else if (m.type === 'stats') {
      stats = m.stats;
      const s = stats.vad?.state; if (s !== vadState) { vadState = s; emit('gatechange', {state: s}); }
      if (api) emit('stats', api.getStats());
    }
    else if (m.type === 'event') emit(m.event.type, m.event);
    else if (m.type === 'model') {
      if (!info) return;
      info.loaded = info.loaded || [];
      if (m.id && !info.loaded.includes(m.id)) info.loaded.push(m.id);
      info.model = m.id;
      emit('modelchange', m);
      if (modelWait && (m.requested ?? m.id) === modelWait.id) finishModelWait(null, m);
    }
    else if (m.type === 'vadchange') { if (!info) return; info.vadEngine = m.id; emit('vadchange', m); }
    else if (m.type === 'loading') { worklet?.port.postMessage({type: 'hold', on: true}); emit('modelloading', m); }          // the load stalls the worker once: do not let it grow the jitter buffer
    else if (m.type === 'loaded') { setTimeout(() => worklet?.port.postMessage({type: 'hold', on: false}), 400); emit('modelloaded', m); }
    else if (m.type === 'state') { onState(m); emit('state', m); }
    else if (m.type === 'log') {
      const lv = m.level === 'debug' || m.level === 'info' || m.level === 'warn' || m.level === 'error' ? m.level : 'info';
      log[lv](m.msg);
      emit('log', m);
    }
    else if (m.type === 'execution') { if (info) info.execution = m; emit('execution', m); }
    else if (m.type === 'modelparams') { if (info) info.modelParams = m.params; emit('modelparams', m); }
    else if (m.type === 'vadparams') emit('vadparams', m);
    else if (m.type === 'error') {
      worklet?.port.postMessage({type: 'hold', on: false});
      emit('error', m);
      if (!stats) ready.rej(new Error(m.message));
      if (modelWait) finishModelWait(new Error(m.message));
    }
  };
  worker.onerror = e => {
    const message = e.message || 'pulsefx-audio worker failed';
    emit('error', {message});
    ready.rej(new Error(message));
    if (modelWait) finishModelWait(new Error(message));
  };
  worker.postMessage({type: 'init', port: chan.port2, wasmUrl: String(new URL(o.wasmUrl, location.href)), weightsUrl: String(new URL(o.weightsUrl, location.href)),
    manifest, model, vadEngine, vad: {...(o.vad || {})}, settings, latencyMode: o.latency || 'model'}, [chan.port2]);
  try {
    info = await readyP;
  } catch (error) {
    worker.terminate();
    throw error;
  }

  api = {
    audioContext: ctx, events, manifest, info,
    addEventListener: (...a) => events.addEventListener(...a), removeEventListener: (...a) => events.removeEventListener(...a),
    /** The audio models of this instance (same records as listAudioModels, plus `loaded`). `type`: 'ns' | 'vad' (omit for both). `enabled` false = listed but not
     *  selectable (parity with its reference not yet shown); `reason` says why. `lazy` models are fetched on first use. Mirrors video's fx.models(). */
    models: opts => listAudioModels({...opts, manifest}).map(m => ({...m, loaded: m.type === 'vad' ? (info.vads || []).includes(m.id) : info.loaded.includes(m.id)})),
    /** Track in, track out. One input track per instance. */
    async process(track) {
      if (worklet) throw new Error('pulsefx-audio: process() already called; create another instance for a second track');
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      worklet = new AudioWorkletNode(ctx, 'pulsefx-audio', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
        processorOptions: {jitter: jitterOpts, adaptive, extraSamples, latencySamples: info.latencySamples}});
      worklet.port.onmessage = e => { if (e.data.type === 'worklet') api._worklet = e.data; };
      worklet.port.postMessage({type: 'port', port: chan.port1}, [chan.port1]);
      const dest = ctx.createMediaStreamDestination();
      src.connect(worklet).connect(dest); nodes = [src, worklet, dest];
      if (ctx.state !== 'running') await ctx.resume().catch(() => {});
      api._track = dest.stream.getAudioTracks()[0];
      return api._track;
    },
    /** Swap the input track without rebuilding the worker or the compiled model. */
    async replaceInput(track) {
      if (!worklet) return api.process(track);
      try { nodes[0]?.disconnect(); } catch {}
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      src.connect(worklet);
      nodes[0] = src;
      if (ctx.state !== 'running') await ctx.resume().catch(() => {});
      onState({state: 'live', id: info.model || null});
      api._track = nodes[2].stream.getAudioTracks()[0];
      return api._track;
    },
    /** id of a type 'ns' model, or null / '' to drop the model (passthrough at the previous model's delay).
     *  Resolves when that model is active. Rejects if the load fails. A newer call rejects the previous one with AbortError. */
    setModel(id) {
      const next = id || null;
      if (modelWait) finishModelWait(abortError('audio model switch superseded'));
      const pending = new Promise((resolve, reject) => {
        modelWait = {
          id: next, resolve, reject,
          timer: setTimeout(() => finishModelWait(new Error(`audio model ${next ?? 'none'} did not become active`)), 30000),
        };
      });
      worker.postMessage({type: 'model', id: next});
      return pending;
    },
    /** Switch the voice-activity detector (type 'vad' entry of models.json). Gate thresholds restart from that engine's defaults. */
    /** Run a second VAD next to the gate engine, reporting its probability only (stats.vad.shadow). id = a type 'vad' model, or null to stop. */
    setVadShadow() { throw new Error('The voice gate is not in this release.'); },
    /** setVad({enabled, engine}): VAD master on/off and/or the detector (an id of a type 'vad' entry in models.json: listAudioModels({type: 'vad'})).
     *  Choosing an engine also loads that entry's gate defaults (gateMode fixed | adaptive, thresholds, hangover). */
    setVad() { throw new Error('The voice gate is not in this release.'); },
    setVadEngine() { throw new Error('The voice gate is not in this release.'); },
    set(opts) {
      if (opts?.vad) throw new Error('The voice gate is not in this release.');
      Object.assign(settings, opts);
      worker.postMessage({type: 'set', opts});
    },
    setEnabled(on) { api.set({enabled: !!on}); },
    /** The current suppression model's own runtime controls (listAudioModels() `controls` with target 'model'), e.g. DeepFilterNet3
     *  {attenLimDb, postFilterBeta, minDbThresh, maxDbErbThresh, maxDbDfThresh}. Live; the 'modelparams' event returns the values in force. */
    setModelParams(params) { worker.postMessage({type: 'model-params', params: {...params}}); },
    /** The VAD detector's own live parameters (controls with target 'detector'), e.g. Energy VAD {onDb, offDb, absFloorDb, onsetMs, fallMs, riseMs}. */
    setVadParams() { throw new Error('The voice gate is not in this release.'); },
    /** One control from listAudioModels() `controls`, by its path: 'vad.hangoverMs', 'vad.adaptive.riseMs', 'detector.onDb', 'model.postFilterBeta'. */
    setControl(path, value) {
      const [target, ...rest] = String(path).split('.'); const key = rest.join('.');
      if (!CONTROL_TARGETS.includes(target) || !key) throw new TypeError(`setControl: path must start with ${CONTROL_TARGETS.join(' | ')}.`);
      const nest = (keys, v) => keys.length === 1 ? {[keys[0]]: v} : {[keys[0]]: nest(keys.slice(1), v)};
      if (target === 'vad' || target === 'detector') throw new Error('The voice gate is not in this release.');
      api.setModelParams({[key]: value});
    },
    /** Where the current model's inference runs: 'worklet' | 'worker' | 'auto', or null to go back to its models.json `execution`. The 'execution'
     *  event and getStats().audio.execution report the outcome (requested, effective, phase, reason, fallbacks). */
    /** Tuning of the worklet's late-quantum fallback (pulsefx-audio-worklet.js INLINE_DEFAULTS): {lateFraction, lateCount, lateWindow, hardFraction, warmMs, graceMs, workerWarmMs, xfadeMs}. */
    setExecutionOptions(options) { worklet?.port.postMessage({type: 'inline-options', options: {...options}}); },
    setExecution(mode) {
      if (mode != null && !EXECUTION_MODES.includes(mode)) throw new TypeError(`setExecution: mode must be one of ${EXECUTION_MODES.join(', ')} or null`);
      worker.postMessage({type: 'execution', mode: mode || null});
    },
    setBypass(on) { api.set({bypass: !!on}); },
    /** Extra audio delay on top of model + buffer (A/V match). Slides in without a click. */
    setExtraDelayMs(ms) { extraSamples = Math.max(0, Math.round(ms * 48)); worklet?.port.postMessage({type: 'extra', samples: extraSamples}); },
    /** Adaptive buffering on/off (off = hold the current buffer size). */
    setAdaptiveBuffer(on) { worklet?.port.postMessage({type: 'jitter', options: {adaptive: !!on}}); },
    get extraDelayMs() { return extraSamples / 48; },
    /** Model + resampler + current jitter buffer + extra delay, in samples at 48 kHz (what the page adds to the audio). */
    get latencySamples() { const w = api._worklet; return (stats?.latency.samples ?? info.latencySamples) + (w ? w.delaySamples ?? w.bufferSamples : jitterOpts.initial ?? JITTER_DEFAULTS.initial); },
    getStats() {
      const w = api._worklet || {};
      const ex = stats?.execution || null, inlineOn = w.execution?.phase === 'active' && ex?.inlineStats;
      const A = inlineOn ? w.latencySamples : stats?.latency.samples ?? info.latencySamples;
      const Bs = w.bufferSamples ?? jitterOpts.initial ?? JITTER_DEFAULTS.initial, Es = w.extraSamples ?? extraSamples;
      const Ds = w.delaySamples != null ? w.delaySamples - Es : Bs;      // the buffer actually in force (slides to 0 while the worklet runs the model)
      const inl = inlineOn ? {model: ex.inlineStats.model, vad: {...stats.vad, ...ex.inlineStats.vad, shadow: stats.vad?.shadow ?? null}} : {};
      return {audio: {...(stats || {}), ...inl, execution: ex ? {...ex, inlineStats: undefined, worklet: w.execution || null} : null, worklet: w,
        latency: {...(stats?.latency || {}), algorithmicMs: A / 48, bufferMs: Ds / 48, bufferTargetMs: Bs / 48, extraMs: Es / 48, totalMs: (A + Ds + Es) / 48,
        buffer: w.buffer || null, underrunSamples: w.underrunSamples ?? 0, underrunQuanta: w.underrunQuanta ?? 0,
        note: 'algorithmic = this model\'s own frame + resampler; buffer = adaptive worklet jitter buffer (0 while the model runs in the worklet); extra = A/V match delay; excludes the browser/device I/O latency'}}};
    },
    _vad: {...VAD_DEFAULTS, ...(o.vad || {})}, _worklet: null,
    async dispose() {
      finishModelWait(abortError('audio session stopped'));
      nodes.forEach(n => { try { n.disconnect(); } catch {} });
      worklet?.port.postMessage({type: 'stop'}); worker.postMessage({type: 'dispose'});
      setTimeout(() => worker.terminate(), 200);
      if (!o.audioContext) await ctx.close().catch(() => {});
    },
  };
  return api;
}
