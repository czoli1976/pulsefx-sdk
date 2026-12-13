// pulsefx-audio worker: owns Tract (wasm), the models and the pipeline. Talks to the AudioWorklet over a dedicated
// MessagePort (audio blocks) and to the page over self (control, stats, events). Module worker.
import {loadTractHost} from './tract-host.mjs';
import {createEngine, SileroVad, EnergyVad, VadAlias} from './engines.mjs';
import {AudioPipeline, minLatencySamples} from './pipeline.mjs';
import {loadWasm} from '../pulsefx-core/load-wasm.mjs';

let tract = null, manifest = null, pipe = null, engines = new Map(), vad = null, vads = new Map(), wasmBase = null, audioPort = null, statsTimer = null;
let latencyMode = 'model', fixedA = null, lastStatsAt = 0;
// execution (models.json `execution`, per suppression model): 'worker' = this worker + the worklet's jitter buffer; 'worklet' = a second
// pipeline instance inside the AudioWorklet (no jitter buffer), falling back to this worker on late quanta; 'auto' = worklet when the model's
// measured per-hop cost here is well inside one render quantum (AUTO_FRACTION of 2.67 ms) and it is not heavy, else worker.
const QUANTUM_MS = 128 / 48, AUTO_FRACTION = 0.5;
let tractModule = null, pulse = null, pulseModule = null, fileCache = new Map(), execOverride = null;
let exec = {requested: null, effective: 'worker', phase: 'off', reason: null, fallbacks: 0, benchMs: null, inline: null, error: null};
let modelGen = 0, lastModelError = null, lastLoadError = null;
const post = (m, t) => self.postMessage(m, t || []);

async function sha256(buf) {
  if (!globalThis.crypto?.subtle) return null;
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf)); return Array.from(h, b => b.toString(16).padStart(2, '0')).join('');
}
const directUrl = (def, i) => {
  const list = Array.isArray(def?.url) ? def.url : [];
  const u = list[i];
  return typeof u === 'string' && /^https:\/\//i.test(u) && !/\.tar\.gz($|\?)/i.test(u) ? u : null;
};
const archiveUrl = def => {
  const list = Array.isArray(def?.url) ? def.url : [];
  return list.length === 1 && /\.tar\.gz($|\?)/i.test(list[0]) && def.files?.length > 1 ? list[0] : null;
};
async function checked(buf, file, expect) {
  const got = await sha256(buf);
  if (expect && got && got !== expect) throw new Error(`${file}: sha256 mismatch (${got.slice(0, 12)} != ${expect.slice(0, 12)})`);
  return buf;
}
const WEIGHT_CACHE = 'pulsefx-audio-weights';
const cacheKeyFor = expect => expect ? new URL(`/__pulsefx-audio/${expect}`, self.location?.origin || 'http://localhost').href : null;
async function cachedWeight(expect, file) {
  const key = cacheKeyFor(expect);
  if (!key || !globalThis.caches) return null;
  try {
    const hit = await (await caches.open(WEIGHT_CACHE)).match(key);
    if (!hit) return null;
    return await checked(new Uint8Array(await hit.arrayBuffer()), file, expect);
  } catch { return null; }
}
async function storeWeight(expect, buf) {
  const key = cacheKeyFor(expect);
  if (!key || !globalThis.caches) return;
  try { await (await caches.open(WEIGHT_CACHE)).put(key, new Response(buf.slice(), {headers: {'Content-Type': 'application/octet-stream'}})); } catch {}
}
/** A copy already on this origin or in Cache Storage, then the public URL. */
async function readBody(response, id, fileIndex = 0, fileCount = 1) {
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body || !total) {
    if (id) post({type: 'state', state: 'downloading', id, fraction: fileIndex / fileCount});
    return new Uint8Array(await response.arrayBuffer());
  }
  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    if (id) post({type: 'state', state: 'downloading', id, fraction: (fileIndex + loaded / total) / fileCount});
  }
  const out = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}
async function fetchModel(base, file, expect, remote, id, fileIndex = 0, fileCount = 1) {
  const cached = await cachedWeight(expect, file);
  if (cached) { post({type: 'log', level: 'info', msg: `pulsefx-audio: ${file}: cache hit`}); return cached; }
  const order = [new URL(file, base).href, remote].filter(Boolean);
  let last;
  for (const href of order) {
    try {
      const r = await fetch(href);
      if (!r.ok) { last = new Error(`${file}: HTTP ${r.status}`); continue; }
      const buf = await checked(await readBody(r, id, fileIndex, fileCount), file, expect);
      await storeWeight(expect, buf);
      return buf;
    } catch (e) { last = e; }
  }
  throw last || new Error(`${file}: download failed`);
}
async function gunzipBytes(buf) {
  if (typeof DecompressionStream !== 'function') throw new Error('this browser cannot unpack a gzip archive');
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function readTar(bytes) {
  const files = new Map();
  const text = (a, b) => new TextDecoder().decode(bytes.subarray(a, b)).replace(/\0.*$/, '').trim();
  let o = 0;
  while (o + 512 <= bytes.length) {
    if (bytes.subarray(o, o + 512).every(b => b === 0)) break;
    const name = text(o, o + 100);
    const size = parseInt(text(o + 124, o + 136), 8) || 0;
    o += 512;
    const data = bytes.slice(o, o + size);
    files.set(name, data);
    files.set(name.split('/').pop(), data);
    o += Math.ceil(size / 512) * 512;
  }
  return files;
}
/** DeepFilterNet3 publishes one tar.gz whose members are the onnx graphs. */
async function fetchArchive(def) {
  const cached = await Promise.all(def.files.map((file, i) => cachedWeight(def.sha256?.[i], file)));
  if (cached.every(Boolean)) { post({type: 'log', level: 'info', msg: `pulsefx-audio: ${def.id}: weights cache hit`}); return cached; }
  const href = archiveUrl(def);
  post({type: 'log', level: 'info', msg: `pulsefx-audio: ${def.id}: downloading ${href}`});
  const r = await fetch(href);
  if (!r.ok) throw new Error(`${def.id}: archive HTTP ${r.status} (${href})`);
  const packed = await readBody(r, def.id, 0, 1);
  post({type: 'state', state: 'preparing', id: def.id, fraction: 0.2});
  const files = readTar(await gunzipBytes(packed));
  return Promise.all(def.files.map(async (file, i) => {
    const base = file.split('/').pop();
    const stem = base.replace(/^dfn3_/, '').replace(/\.nnef\.tgz$/, '').replace(/\.onnx$/, '');
    const buf = files.get(base)
      || files.get(`tmp/export/${stem}.onnx`)
      || files.get(`${stem}.onnx`)
      || files.get(base.replace(/^dfn3_/, ''));
    if (!buf) throw new Error(`${file}: not in the archive`);
    const out = await checked(buf, file, def.sha256?.[i]);
    await storeWeight(def.sha256?.[i], out);
    return out;
  }));
}
async function loadLocalFiles(def, base) {
  const out = [];
  for (let i = 0; i < def.files.length; i++) out.push(await fetchModel(base, def.files[i], def.sha256?.[i], null, def.id, i, def.files.length));
  return out;
}
async function loadWeightFiles(def, base) {
  // DeepFilterNet3's published archive is ONNX. The runtime loads the NNEF files named in `files`,
  // produced by scripts/convert-models.sh. Those local files win. The archive is only the fallback.
  if (archiveUrl(def)) {
    try { return await loadLocalFiles(def, base); }
    catch (localError) {
      try { return await fetchArchive(def); }
      catch (archiveError) { throw new Error(`${def.id}: ${localError?.message || localError}; archive: ${archiveError?.message || archiveError}`); }
    }
  }
  const out = [];
  for (let i = 0; i < def.files.length; i++) out.push(await fetchModel(base, def.files[i], def.sha256?.[i], directUrl(def, i), def.id, i, def.files.length));
  return out;
}

let weightsUrl = null;
// Every wasm (Tract, Tract pulse) goes through pulsefx-core/load-wasm.mjs: verified bytes kept in Cache Storage ('fx-wasm',
// keyed by the manifest sha256), streaming compile relabelled as application/wasm (octet-stream CDNs), fallback to compile(bytes).
// A sha256 mismatch throws before anything is instantiated. The compiled Module is what the worklet gets (postMessage).
const wasmLog = (level, msg) => post({type: 'log', level, msg: `pulsefx-audio: ${msg}`});
const fileName = u => decodeURIComponent(new URL(String(u)).pathname.split('/').pop());
async function compileWasm(url, expect) {
  return loadWasm(url, {sha256: expect, log: wasmLog});
}
/** The Tract pulse wasm (DeepFilterNet3), loaded on first use. */
async function getPulse(def) {
  if (pulse) return pulse;
  pulseModule = await compileWasm(new URL(def.wasm || 'pulsefx_audio.wasm', wasmBase), def.wasmSha256);
  pulse = await loadTractHost(pulseModule); return pulse;
}
/** Fetch + instantiate one suppression model (a lazy model, or one of the eager ones at start-up). Never throws: returns null and logs. */
async function loadModel(id, loadMs = {}, base = weightsUrl) {
  const def = manifest.suppression.find(d => d.id === id);
  if (!def) throw new Error(`unknown model ${id}`);
  if (def.enabled === false) throw new Error(`${id} is not enabled: ${def.reason || 'parity pending'}`);
  if (engines.has(id)) return engines.get(id);
  const t1 = performance.now();
  try {
    const files = await loadWeightFiles(def, base);
    post({type: 'state', state: 'preparing', id, fraction: 0.35});
    const rt = def.runtime === 'tract-pulse' ? {pulse: await getPulse(def)} : {};
    post({type: 'state', state: 'preparing', id, fraction: def.runtime === 'tract-pulse' ? 0.7 : 0.6});
    const eng = createEngine(def, tract, files, rt);
    post({type: 'state', state: 'preparing', id, fraction: 0.85});
    fileCache.set(id, files);
    loadMs[id] = +(performance.now() - t1).toFixed(1);
    engines.set(id, eng);
    return eng;
  } catch (e) {
    lastLoadError = `${id} failed to load: ${e?.message || e}`;
    post({type: 'log', level: 'error', msg: `pulsefx-audio: ${lastLoadError}`});
    return null;
  }
}
/** Silence through a freshly loaded model so its first real frames do not pay the wasm start-up cost. */
function warmEngine(eng) {
  const silence = new Float32Array(128);
  const w = new AudioPipeline({engine: eng, vad, vadOptions: {mode: 'suppress-always'}});
  for (let i = 0; i < Math.ceil(eng.N * 3 / 128 * (eng.rate === 16000 ? 3 : 1)) + 8; i++) w.process(silence);
  eng.clearState?.();
}

async function init(m) {
  const t0 = performance.now();
  manifest = m.manifest; latencyMode = m.latencyMode || 'model'; weightsUrl = m.weightsUrl;
  wasmBase = new URL('./', m.wasmUrl);
  tractModule = await compileWasm(new URL(m.wasmUrl), manifest.wasmSha256?.[fileName(m.wasmUrl)]); tract = await loadTractHost(tractModule);
  const loadMs = {};
  for (const def of manifest.suppression) {
    if (def.enabled === false || def.lazy) continue;           // disabled (parity pending) or loaded on first use
    await loadModel(def.id, loadMs, m.weightsUrl);
  }
  // VAD engines (type 'vad'): Silero on Tract and the energy detector. Loaded when the manifest lists them, and switchable at run time.
  for (const v of manifest.vads.filter(x => !x.instanceOf)) {      // detectors with their own state first, aliases (instanceOf) after
    if (v.enabled === false) continue;
    const t1 = performance.now();
    try {
      if (v.engine === 'dsp-energy') vads.set(v.id, new EnergyVad(v));
      else { const b = await fetchModel(m.weightsUrl, v.files[0], v.sha256?.[0], directUrl(v, 0)); fileCache.set('vad:' + v.id, [b]); vads.set(v.id, new SileroVad(tract, b, v)); }
      loadMs[v.id] = +(performance.now() - t1).toFixed(1);
    } catch (e) { post({type: 'log', level: 'warn', msg: `pulsefx-audio: VAD ${v.id} failed to load: ${e.message}`}); }
  }
  for (const v of manifest.vads.filter(x => x.instanceOf && x.enabled !== false)) if (vads.has(v.instanceOf)) vads.set(v.id, new VadAlias(vads.get(v.instanceOf), v));
  const vadDef = manifest.vads.find(v => v.id === m.vadEngine && vads.has(v.id)) || manifest.vads.find(v => vads.has(v.id) && v.default) || manifest.vads.find(v => vads.has(v.id)) || null;
  vad = vadDef ? vads.get(vadDef.id) : null;
  if (!vad) post({type: 'log', level: 'warn', msg: 'pulsefx-audio: no VAD loaded (gate disabled, suppression runs always)'});
  // Warm-up: one throw-away pass of silence through every model and the VAD, so the first real frames do not pay the wasm/JIT
  // start-up cost (a late first quantum would otherwise force the adaptive buffer to grow at the start). State is cleared after.
  const tw = performance.now();
  try {
    const silence = new Float32Array(128);
    for (const eng of engines.values()) {
      const w = new AudioPipeline({engine: eng, vad, vadOptions: {...(vadDef?.gate || {}), ...(m.vad || {}), mode: 'suppress-always'}});
      for (let i = 0; i < 40; i++) w.process(silence);          // 107 ms: several hops of every model and 3 VAD chunks
      eng.clearState?.();
    }
    for (const v of vads.values()) { if (v instanceof VadAlias) continue; for (let i = 0; i < 4; i++) v.run(new Float32Array(v.chunk)); v.reset?.(); }
  } catch (e) { post({type: 'log', level: 'warn', msg: `pulsefx-audio: warm-up skipped: ${e.message}`}); }
  const warmMs = +(performance.now() - tw).toFixed(1);
  if (latencyMode === 'constant') fixedA = Math.max(...[...engines.values()].map(e => minLatencySamples(e)));
  // Always try to load the requested model, even if it is lazy. Never silently fall back to the first engine (FastEnhancer-T).
  if (m.model && !engines.has(m.model)) {
    post({type: 'loading', id: m.model});
    const eng0 = await loadModel(m.model, loadMs, m.weightsUrl);
    if (eng0) { post({type: 'state', state: 'preparing', id: m.model, fraction: 0.92}); try { warmEngine(eng0); } catch (e) { post({type: 'log', level: 'warn', msg: `pulsefx-audio: warm-up of ${m.model} skipped: ${e.message}`}); } post({type: 'loaded', id: m.model, ms: loadMs[m.model], loadMs: loadMs[m.model]}); }
  }
  let engine = engines.get(m.model) || null;
  if (m.model && !engine) {
    lastModelError = lastLoadError || `${m.model} failed to load`;
    post({type: 'error', message: `pulsefx-audio: ${lastModelError}`, id: m.model});
    engine = engines.values().next().value || null;
    if (engine) post({type: 'log', level: 'warn', msg: `pulsefx-audio: falling back to ${engine.def.id} because ${m.model} failed to load`});
  }
  pipe = new AudioPipeline({engine, vad, latencySamples: fixedA, vadOptions: {...(vadDef?.gate || {}), ...(m.vad || {})}, ...(m.settings || {})});
  post({type: 'ready', latencySamples: pipe.latencySamples, model: engine?.def.id ?? null, requested: m.model ?? null, loaded: [...engines.keys()], vad: !!vad, vadEngine: vadDef?.id ?? null, vads: [...vads.keys()], loadMs, initMs: +(performance.now() - t0).toFixed(1), warmMs, memoryBytes: tract.memoryBytes(), modelError: lastModelError});
  post({type: 'state', state: engine ? 'live' : 'idle', id: engine?.def.id ?? null});
  statsTimer = setInterval(sendStats, 100);
  if (engine) planExecution(engine);
}

/** Per-hop cost of an engine in this worker (median and p95 ms of process() over 24 frames of low noise; state cleared after). */
function benchEngine(eng) {
  const f = new Float32Array(eng.N), ms = []; let r = 12345;
  for (let t = 0; t < 24; t++) { for (let i = 0; i < eng.N; i++) { r = (r * 1103515245 + 12345) >>> 0; f[i] = (r / 4294967296 - 0.5) * 0.01; } const t0 = performance.now(); eng.process(f); ms.push(performance.now() - t0); }
  eng.clearState?.(); ms.sort((a, b) => a - b);
  return {median: +ms[12].toFixed(3), p95: +ms[22].toFixed(3), budgetMs: +QUANTUM_MS.toFixed(3)};
}
function vadPayload() {
  const def = vad?.def; if (!def) return null;
  const base = def.instanceOf ? manifest.vads.find(v => v.id === def.instanceOf) : def;
  const out = {def, baseDef: base, params: vad.p ? {...vad.p} : null};
  if (base.engine !== 'dsp-energy') out.files = fileCache.get('vad:' + base.id);
  return out;
}
/** Decide where the current model runs and, for the worklet, hand it a copy of everything it needs (compiled wasm modules, weights, gate settings). */
function planExecution(eng, reason = 'model') {
  if (!eng) {
    try { audioPort?.postMessage({type: 'inline-stop', reason: reason || 'none'}); } catch {}
    exec.requested = null; exec.effective = 'worker'; exec.error = null; exec.reason = 'no NS model';
    post({type: 'execution', ...execSummary()}); return;
  }
  const def = eng.def; const requested = execOverride || def.execution || (def.heavy ? 'worker' : 'auto');
  exec.requested = requested; exec.error = null;
  let target = requested;
  if (requested === 'auto') {
    try { exec.benchMs = benchEngine(eng); } catch (e) { exec.benchMs = null; }
    target = !def.heavy && exec.benchMs && exec.benchMs.p95 < AUTO_FRACTION * QUANTUM_MS ? 'worklet' : 'worker';
    exec.reason = `auto: ${def.heavy ? 'heavy model' : exec.benchMs ? `p95 ${exec.benchMs.p95} ms per hop here ${target === 'worklet' ? '<' : '>='} ${(AUTO_FRACTION * QUANTUM_MS).toFixed(2)} ms` : 'no measurement'} -> ${target}`;
  } else exec.reason = `${requested} (${execOverride ? 'setExecution' : 'models.json'})`;
  // Worklet target: send only inline-load (the worklet leaves the previous model and queues this one). Do not send
  // inline-stop first: that used to clear `pending` and could leave the previous model (often FastEnhancer-T) running.
  // Worker target: always stop the inline pipeline, even if our phase copy is stale.
  if (target === 'worker') {
    try { audioPort?.postMessage({type: 'inline-stop', reason: reason || 'switch'}); } catch {}
    exec.effective = 'worker'; post({type: 'execution', ...execSummary()}); return;
  }
  const files = fileCache.get(def.id); if (!files) { try { audioPort?.postMessage({type: 'inline-stop', reason: 'weights not cached'}); } catch {} exec.effective = 'worker'; exec.error = 'weights not cached'; post({type: 'execution', ...execSummary()}); return; }
  const msg = {type: 'inline-load', id: def.id, def, files, tractModule, pulseModule: def.runtime === 'tract-pulse' ? pulseModule : null, vad: vadPayload(),
    gate: {...pipe.gate.opts}, settings: {...pipe.settings, standby: false}, modelParams: eng.params ? {...eng.params} : null, latencySamples: pipe.latencySamples, reason};
  try { audioPort.postMessage(msg); exec.effective = 'worklet-pending'; }
  catch (e) { exec.effective = 'worker'; exec.error = `cannot hand the model to the worklet: ${e.message}`; }
  post({type: 'execution', ...execSummary()});
}
function execSummary() { const {inline, ...rest} = exec; return {...rest, override: execOverride, inline: inline ? {...inline, stats: undefined} : null}; }
function onInline(m) {             // control messages from the worklet's inline pipeline
  if (m.type === 'inline-state') {
    const was = exec.phase; exec.phase = m.phase; exec.inline = {...(exec.inline || {}), ...m.info};
    if (m.phase === 'active') { pipe.set({standby: true}); exec.effective = 'worklet'; }
    else if (m.phase === 'leaving' || m.phase === 'off' || m.phase === 'error') { pipe.set({standby: false}); exec.effective = 'worker'; }
    if (m.phase === 'leaving' && m.reason === 'late') exec.fallbacks++;
    if (m.phase === 'error') exec.error = m.error;
    if (m.reason) exec.lastTransition = {from: was, to: m.phase, reason: m.reason};
    post({type: 'execution', ...execSummary()});
  } else if (m.type === 'inline-stats') exec.inline = {...(exec.inline || {}), ...m.info, stats: m.stats};
}

function sendStats() {
  if (!pipe) return;
  const st = pipe.stats(); st.memoryBytes = tract.memoryBytes() + (pulse ? pulse.memoryBytes() : 0);
  st.modelError = lastModelError;
  st.workerModel = pipe.engine?.def?.id ?? null;
  st.execution = {...execSummary(), inlineId: exec.inline?.id ?? null, inlineStats: exec.phase === 'active' || exec.phase === 'switching' ? exec.inline?.stats ?? null : null};
  post({type: 'stats', stats: st});
  for (const ev of pipe.drainEvents()) post({type: 'event', event: ev});
}

function onAudio(e) {
  if (e.data.type) { onInline(e.data); return; }
  const {i, d} = e.data; if (!pipe) { audioPort.postMessage({i, d, A: 0}, [d.buffer]); return; }
  const out = pipe.process(d);
  audioPort.postMessage({i, d: out, A: pipe.latencySamples}, [out.buffer]);
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'init') { audioPort = m.port; audioPort.onmessage = onAudio; await init(m); }
    else if (m.type === 'set') { pipe?.set(m.opts); if (exec.phase !== 'off') audioPort.postMessage({type: 'inline-set', opts: m.opts}); }
    else if (m.type === 'model-params') {       // the current suppression engine's own runtime controls (DeepFilterNet3: attenLimDb, postFilterBeta, thresholds)
      const params = pipe.setModelParams(m.params || {});
      if (exec.phase !== 'off') audioPort.postMessage({type: 'inline-set', opts: {model: m.params || {}}});
      post({type: 'modelparams', id: pipe.engine?.def?.id ?? null, params});
    }
    else if (m.type === 'vad-params') {         // the VAD detector's own parameters (Energy VAD: onDb, offDb, absFloorDb, onsetMs, fallMs, riseMs)
      const report = pipe.setVadParams(m.params || {});
      if (exec.phase !== 'off') audioPort.postMessage({type: 'inline-set', opts: {detector: m.params || {}}});
      post({type: 'vadparams', id: vad?.def?.id ?? null, report});
    }
    else if (m.type === 'execution') { execOverride = m.mode || null; if (pipe.engine) planExecution(pipe.engine, 'setExecution'); }
    else if (m.type === 'model') {
      const gen = ++modelGen;
      if (!m.id) {
        lastModelError = null;
        pipe.setEngine(null); post({type: 'model', id: null, requested: null, latencySamples: pipe.latencySamples});
        post({type: 'state', state: 'idle', id: null});
        planExecution(null, 'none'); return;
      }
      let eng = engines.get(m.id);
      if (!eng) {                                                  // lazy model: fetch + instantiate, warm up, then switch
        const def = manifest.suppression.find(d => d.id === m.id);
        if (!def) throw new Error(`unknown model ${m.id}`);
        if (def.enabled === false) throw new Error(`${m.id} is not enabled: ${def.reason || 'parity pending'}`);
        post({type: 'loading', id: m.id});
        const loadMs = {}; const t0 = performance.now();
        eng = await loadModel(m.id, loadMs);
        if (gen !== modelGen) return;                              // a newer setModel won while this one was fetching
        if (!eng) { lastModelError = lastLoadError || `${m.id} failed to load`; throw new Error(lastModelError); }
        post({type: 'state', state: 'preparing', id: m.id, fraction: 0.92});
        try { warmEngine(eng); } catch (e) { post({type: 'log', level: 'warn', msg: `pulsefx-audio: warm-up of ${m.id} skipped: ${e.message}`}); }
        post({type: 'loaded', id: m.id, ms: +(performance.now() - t0).toFixed(1), loadMs: loadMs[m.id]});
      }
      if (gen !== modelGen) return;
      lastModelError = null;
      pipe.setEngine(eng); post({type: 'model', id: eng.def.id, requested: m.id, latencySamples: pipe.latencySamples});
      post({type: 'state', state: 'live', id: eng.def.id});
      planExecution(eng);
    }
    else if (m.type === 'vad-engine') {
      const def = manifest.vads.find(v => v.id === m.id); if (!def) throw new Error(`unknown VAD ${m.id}`);
      if (def.enabled === false) throw new Error(`${m.id} is not enabled: ${def.reason || 'parity pending'}`);
      const v = vads.get(m.id); if (!v) throw new Error(`VAD ${m.id} is not loaded`);
      if (pipe.shadow?.vad === v) pipe.setShadowVad(null);
      v.reset?.(); vad = v; pipe.setVad(v); pipe.set({vad: {...(def.gate || {})}});
      post({type: 'vadchange', id: m.id, chunkMs: v.chunkMs, gate: {...pipe.gate.opts}});
      if (exec.phase !== 'off') audioPort.postMessage({type: 'inline-vad', vad: vadPayload(), gate: {...pipe.gate.opts}});
    }
    else if (m.type === 'vad-shadow') {               // m.id = a VAD engine id, or null to switch the comparison off
      if (!m.id) pipe.setShadowVad(null);
      else { const v = vads.get(m.id); if (!v) throw new Error(`VAD ${m.id} is not loaded`); v.reset?.(); pipe.setShadowVad(v); }
      post({type: 'vadshadow', id: m.id || null});
    }
    else if (m.type === 'stats') sendStats();
    else if (m.type === 'dispose') { clearInterval(statsTimer); audioPort?.postMessage({type: 'inline-stop', reason: 'dispose'}); for (const en of engines.values()) en.drop(); for (const v of vads.values()) v.drop?.(); close(); }
  } catch (err) { post({type: 'error', message: String(err && err.message || err)}); }
};
