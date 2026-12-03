// pulsefx-audio manifest: ONE `models` list in models.json, each entry with a `type` ('ns' noise suppression | 'vad' voice-activity detector).
// normalizeManifest() also accepts the earlier shape ({suppression: [...], vad: {...}}) and adds the convenience views the worker and the page use
// (`suppression`, `vads`, `vad` = the default VAD). listAudioModels() is the public, parse-free view, mirroring video's listModels().
import bundled from './models.json' with {type: 'json'};
import {minLatencySamples} from './pipeline.mjs';
import {VAD_DEFAULTS} from './gate.mjs';
import {ENERGY_DEFAULTS} from './engines.mjs';
import {DFN3_DEFAULTS} from './dfn3.mjs';

export const MODEL_TYPES = Object.freeze(['ns', 'vad']);
/** Where a suppression model's inference runs (models.json `execution`, per model): the audio worker, the AudioWorklet itself, or auto. */
export const EXECUTION_MODES = Object.freeze(['worklet', 'worker', 'auto']);
export const CONTROL_TARGETS = Object.freeze(['vad', 'detector', 'model']);
const getPath = (o, path) => path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
/** Default value of a control for one entry: the entry's own gate / params first, then the SDK defaults. */
function controlDefault(e, path) {
  const [target, ...rest] = path.split('.'), k = rest.join('.');
  if (target === 'vad') {
    const g = {...VAD_DEFAULTS, ...(e.gate || {}), adaptive: {...VAD_DEFAULTS.adaptive, ...(e.gate?.adaptive || {})}};
    if (k === 'negativeThreshold' && g.negativeThreshold == null) return +Math.max(0.01, g.threshold - 0.15).toFixed(2);
    return getPath(g, k);
  }
  if (target === 'detector') return getPath({...(e.engine === 'dsp-energy' ? ENERGY_DEFAULTS : {}), ...(e.params || {})}, k);
  if (target === 'model') return getPath({...(e.kind === 'dfn3' ? DFN3_DEFAULTS : {}), ...(e.params || {})}, k);
  return undefined;
}
/** The entry's slider descriptors: models.json `controls` groups resolved to [{path, target, key, label, min, max, step, unit, default, showIf}]. */
export function resolveControls(e, groups = {}) {
  const out = [];
  for (const g of e.controls || []) {
    const list = groups[g]; if (!list) throw new Error(`models.json: ${e.id}: unknown controls group ${g}`);
    for (const c of list) {
      const [target, ...rest] = c.path.split('.');
      if (!CONTROL_TARGETS.includes(target)) throw new Error(`models.json: controls ${g}: ${c.path}: target must be one of ${CONTROL_TARGETS.join(', ')}`);
      out.push({...c, group: g, target, key: rest.join('.'), default: controlDefault(e, c.path)});
    }
  }
  return out;
}
const TYPE_ALIAS = {suppression: 'ns', ns: 'ns', vad: 'vad'};

export function normalizeManifest(m = bundled) {
  let models;
  if (Array.isArray(m.models)) models = m.models.map(e => ({...e, type: TYPE_ALIAS[e.type] ?? e.type}));
  else {                                                       // backward compatibility: {suppression: [...], vad: {...}}
    models = (m.suppression || []).map(e => ({...e, type: 'ns'}));
    const v = m.vad ? (Array.isArray(m.vad) ? m.vad : [m.vad]) : [];
    for (const e of v) models.push({engine: 'tract', chunk: e.context ? e.chunk : 512, default: models.every(x => x.type !== 'vad'), ...e, type: 'vad'});
  }
  for (const e of models) if (!MODEL_TYPES.includes(e.type)) throw new Error(`models.json: ${e.id}: type must be one of ${MODEL_TYPES.join(', ')}`);
  const ids = new Set(); for (const e of models) { if (ids.has(e.id)) throw new Error(`models.json: duplicate id ${e.id}`); ids.add(e.id); }
  for (const e of models) if (e.type === 'ns' && e.execution != null && !EXECUTION_MODES.includes(e.execution)) throw new Error(`models.json: ${e.id}: execution must be one of ${EXECUTION_MODES.join(', ')}`);
  for (const e of models) if (e.instanceOf && !models.some(x => x.id === e.instanceOf && x.type === e.type && !x.instanceOf)) throw new Error(`models.json: ${e.id}: instanceOf ${e.instanceOf} is not another entry of the same type`);
  models = models.map(e => { const b = e.instanceOf && models.find(x => x.id === e.instanceOf); return b ? {chunk: b.chunk, context: b.context, engine: b.engine, ...e} : e; });
  const suppression = models.filter(e => e.type === 'ns'), vads = models.filter(e => e.type === 'vad');
  const vad = vads.find(e => e.default && e.enabled !== false) || vads.find(e => e.enabled !== false) || null;
  return {...m, models, suppression, vads, vad};
}

const own = e => {
  if (e.type === 'ns') { try { return {execution: e.execution || (e.heavy ? 'worker' : 'auto'), runtime: e.runtime || 'tract', nfft: e.nfft, hop: e.hop, lag: e.lag || 0, ownLatencyMs: +(minLatencySamples({rate: e.rate, N: e.nfft, H: e.hop, lag: e.lag || 0}) / 48).toFixed(2), hopMs: +(1000 * e.hop / e.rate).toFixed(2)}; } catch { return {}; } }
  const chunk = e.chunk ?? (e.engine === 'dsp-energy' ? Math.round(((e.params?.frameMs) ?? 10) * e.rate / 1000) : undefined);
  return {chunk, frameMs: chunk ? +(1000 * chunk / e.rate).toFixed(2) : undefined, gate: e.gate, instanceOf: e.instanceOf ?? null, base: e.instanceOf ?? e.id, model: e.engine !== 'dsp-energy', params: e.params ?? null};
};

/** Public list of the audio models. `type`: 'ns' | 'vad' (omit for both). Disabled entries are included (enabled:false + reason) unless includeDisabled is false.
 *  Pure and synchronous (reads the bundled models.json, or `manifest` when given). */
export function listAudioModels({type, includeDisabled = true, manifest} = {}) {
  const t = type == null ? null : TYPE_ALIAS[type];
  if (type != null && !t) throw new TypeError(`listAudioModels: type must be one of ${MODEL_TYPES.join(', ')} (or 'suppression')`);
  const n = normalizeManifest(manifest || bundled);
  return n.models.filter(e => (!t || e.type === t) && (includeDisabled || e.enabled !== false)).map(e => ({controls: resolveControls(e, n.controls),
    id: e.id, type: e.type, label: e.label, rate: e.rate, engine: e.engine || (e.type === 'vad' ? 'tract' : 'tract'), default: !!e.default,
    enabled: e.enabled !== false, reason: e.reason || null, lazy: !!e.lazy, heavy: !!e.heavy, licence: e.licence, parity: e.parity || null,
    sources: e.url ? [].concat(e.url) : e.source ? [].concat(e.source) : e.derivedFrom?.url ? [e.derivedFrom.url] : e.design ? [].concat(e.design) : [], files: e.files || [], sha256: e.sha256 || [], note: e.note || null, ...own(e)}));
}
