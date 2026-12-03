import {createLogger} from './logger.mjs';

// Shared Wasm loader for every Tract / segmenter / Earshot wasm the SDK fetches.
//
//   const module = await loadWasm(url, {sha256, cacheName, version, log});   // -> compiled WebAssembly.Module
//
// Why the Cache API and not IndexedDB: Chrome refuses to store a compiled WebAssembly.Module in IndexedDB
// (checked on the box, headless Chrome 156: IDBObjectStore.put(module) throws "DataCloneError: A WebAssembly.Module can not be
// serialized for storage."). So the verified wasm BYTES are kept in Cache Storage and compiled from there with compileStreaming,
// which skips the network and lets the engine reuse its own code cache where it has one. A compiled Module can still be handed to
// another worker / the AudioWorklet with postMessage (the audio worker already does that).
//
// Cache key: cache 'fx-wasm', entry /__fx-wasm/<name>@<sha256> (the manifest hash), or /__fx-wasm/<name>@v<version> when the caller
// has no hash but gives a version. With neither, nothing is cached (no way to tell a stale binary). Storing a new entry deletes every
// other fx-wasm entry with the same <name>, so a changed binary (new hash / version) replaces the old one.
//
// Miss: one fetch; the body is tee'd. One branch, relabelled as application/wasm, goes to WebAssembly.compileStreaming (compiling
// overlaps the download and a CDN that sends application/octet-stream / binary/octet-stream causes no MIME error or warning: the
// approach of Vonage/noise-suppression PRs #85/#86). The other branch is buffered and hashed (SHA-256, crypto.subtle has no
// incremental digest). The module is returned only when the hash matches; a mismatch throws and the module is never returned or
// instantiated. If streaming compilation fails for any other reason the bytes already read are compiled with WebAssembly.compile;
// the streaming error is logged (warn), and if that compile fails too both errors are reported. Nothing is swallowed.
// Hit: the cached bytes are read in one go, hashed again and compiled in parallel (no network; returned only on a hash match);
// a corrupt or mismatching entry is deleted, warned about once, and the file is downloaded normally.
// Cache Storage unavailable (file:, insecure context, some private modes, Node), a full quota (QuotaExceededError), or too little
// free space by navigator.storage.estimate(): warn once and load from the network without storing.
// No top-level side effects: the AudioWorklet imports this module through tract-host.mjs and never calls it.

export const WASM_CACHE = 'fx-wasm';
const PREFIX = '/__fx-wasm/';
/** Do not store an entry when navigator.storage.estimate() reports less free space than FREE_FACTOR x its size
 *  (design choice, not a measurement: leaves room for the other caches of the origin). */
export const FREE_FACTOR = 2;
const warned = new Set();
const memo = new Map();

const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
const baseName = url => decodeURIComponent(String(new URL(String(url), 'http://x/').pathname).split('/').pop() || 'wasm');
const wasmLog = createLogger('wasm');
const defaultLog = (level, message) => { const fn = wasmLog[level]; if (typeof fn === 'function') fn(message); };
const errText = e => (e && e.name && e.name !== 'Error' ? `${e.name}: ` : '') + (e?.message ?? String(e));

/** The Cache Storage key for one wasm: <origin>/__fx-wasm/<name>@<sha256> (or @v<version>); null when neither is given. */
export function wasmCacheKey(name, {sha256, version, origin = globalThis.location?.origin} = {}) {
  const tag = sha256 ? String(sha256).toLowerCase() : version != null && version !== '' ? `v${version}` : null;
  if (!tag) return null;
  const o = origin && origin !== 'null' ? origin : 'http://localhost';
  return new URL(`${PREFIX}${encodeURIComponent(name)}@${encodeURIComponent(tag)}`, o).href;
}

function withSuffix(url, suffix) {
  const s = String(url);
  const q = s.indexOf('?'), h = s.indexOf('#');
  const cut = q === -1 ? h : h === -1 ? q : Math.min(q, h);
  return cut === -1 ? s + suffix : s.slice(0, cut) + suffix + s.slice(cut);
}
function isSplitWasm(url) {
  const path = String(url).split(/[?#]/)[0];
  return path.endsWith('/pulsefx_video_bg.wasm') || path === 'pulsefx_video_bg.wasm';
}
/** Join pulsefx_video_bg.wasm.part.00 and .part.01 when the whole file is not on the host. */
async function fetchMaybeSplit(doFetch, url, log, label) {
  const res = await doFetch(String(url));
  if (res.ok || !isSplitWasm(url)) return res;
  const [a, b] = await Promise.all([doFetch(withSuffix(url, '.part.00')), doFetch(withSuffix(url, '.part.01'))]);
  if (!a.ok || !b.ok) return res;
  const ba = new Uint8Array(await a.arrayBuffer());
  const bb = new Uint8Array(await b.arrayBuffer());
  const out = new Uint8Array(ba.length + bb.length);
  out.set(ba, 0); out.set(bb, ba.length);
  log('info', `${label}: joined ${ba.length + bb.length} bytes from .part.00 and .part.01`);
  return new Response(out, {status: 200, headers: {'Content-Type': 'application/wasm'}});
}

async function readAll(stream) {
  const reader = stream.getReader(), parts = []; let n = 0;
  for (;;) { const {done, value} = await reader.read(); if (done) break; parts.push(value); n += value.byteLength; }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.byteLength; } return out;
}

/** Compile a Response body while it streams (relabelled application/wasm) and buffer + hash a copy of it.
 *  Resolves {module, bytes, hash, streamed, streamError}; rejects on a hash mismatch or when nothing compiles. */
async function compileVerified(body, {sha256, subtle, label, log, wasmApi, buffered = false}) {
  let compileP = null, a = body, b = body;
  const canStream = !buffered && typeof wasmApi.compileStreaming === 'function' && typeof body?.tee === 'function' && typeof Response === 'function';
  if (buffered && body instanceof Uint8Array) compileP = wasmApi.compile(body).then(m => ({m}), e => ({e, buffered: true}));
  if (canStream) {
    [a, b] = body.tee();
    compileP = wasmApi.compileStreaming(new Response(a, {headers: {'Content-Type': 'application/wasm'}})).then(m => ({m}), e => ({e}));
  }
  const bytes = body instanceof Uint8Array ? body : await readAll(b);
  const hash = subtle ? hex(await subtle.digest('SHA-256', bytes)) : null;
  if (sha256 && hash && hash !== String(sha256).toLowerCase()) {
    const err = new Error(`${label}: sha256 mismatch (got ${hash.slice(0, 12)}…, expected ${String(sha256).slice(0, 12)}…); not instantiated`);
    err.code = 'FX_WASM_SHA256'; throw err;
  }
  let module = null, streamError = null;
  if (compileP) { const r = await compileP; if (r.m) module = r.m; else if (r.buffered) throw Object.assign(new Error(`${label}: wasm compile failed: ${errText(r.e)}`, {cause: r.e}), {code: 'FX_WASM_COMPILE'}); else streamError = r.e; }
  if (!module) {
    if (streamError) log('warn', `${label}: streaming compile failed (${errText(streamError)}); compiling the downloaded bytes instead`);
    try { module = await wasmApi.compile(bytes); }
    catch (e) {
      const err = new Error(`${label}: wasm compile failed: ${errText(e)}${streamError ? ` (streaming compile also failed: ${errText(streamError)})` : ''}`, {cause: e});
      err.code = 'FX_WASM_COMPILE'; throw err;
    }
  }
  return {module, bytes, hash, streamed: !!compileP && !streamError, streamError};
}

/**
 * Load and compile one wasm file, from Cache Storage when a verified copy is there.
 * @param {string|URL} url
 * @param {object} [o]
 * @param {string} [o.sha256]     expected SHA-256 (hex) of the file, from the manifest. Mismatch -> throws, never returns the module.
 * @param {string} [o.cacheName]  logical name in the cache key (default: the URL's file name)
 * @param {string|number} [o.version]  used in the key only when there is no sha256
 * @param {(level: string, message: string) => void} [o.log]
 * @param {boolean} [o.cache=true]  false = never read or write Cache Storage
 * @returns {Promise<{module: WebAssembly.Module, from: 'cache'|'network', streamed: boolean, stored: boolean, bytes: number, ms: number}>}
 */
export async function loadWasmDetailed(url, o = {}) {
  const t0 = (globalThis.performance ?? Date).now();
  const log = o.log || defaultLog;
  const warnOnce = (k, msg) => { if (warned.has(k)) return; warned.add(k); log('warn', msg); };
  const doFetch = o.fetch || globalThis.fetch, cachesApi = 'caches' in o ? o.caches : globalThis.caches;
  const storage = 'storage' in o ? o.storage : globalThis.navigator?.storage;
  const subtle = 'subtle' in o ? o.subtle : globalThis.crypto?.subtle;
  const wasmApi = o.wasm || WebAssembly;
  const name = o.cacheName || baseName(url), label = name;
  const key = o.cache === false ? null : wasmCacheKey(name, {sha256: o.sha256, version: o.version, origin: o.origin});
  const done = (r) => ({...r, bytes: r.bytes?.byteLength ?? 0, ms: +(((globalThis.performance ?? Date).now() - t0)).toFixed(1)});
  if (o.sha256 && !subtle) warnOnce(`nosubtle:${name}`, `${label}: crypto.subtle is unavailable (insecure context?): sha256 not checked, not cached`);

  let cache = null;
  if (key && subtle) {
    if (!cachesApi || typeof cachesApi.open !== 'function') warnOnce('nocaches', `fx-wasm: Cache Storage is unavailable here (file:, insecure context or private mode): wasm is downloaded every time`);
    else {
      try { cache = await cachesApi.open(WASM_CACHE); }
      catch (e) { warnOnce('nocaches', `fx-wasm: Cache Storage cannot be opened (${errText(e)}): wasm is downloaded every time`); }
    }
  }

  // 1. cache hit: compile from the stored bytes, verify again, drop a corrupt entry
  if (cache) {
    let hit = null;
    try { hit = await cache.match(key); } catch (e) { warnOnce(`match:${name}`, `${label}: Cache Storage read failed (${errText(e)}); downloading`); }
    if (hit) {
      try {
        // Hit: read the stored bytes in one go, then hash and compile them in parallel. Measured faster than a streamed (tee'd) compile
        // of the cached body (headless Chrome 156, box, 27 MB: ≈92 vs ≈135-145 ms median); nothing is downloaded either way.
        const r = await compileVerified(new Uint8Array(await hit.arrayBuffer()), {sha256: o.sha256, subtle, label: `${label} (cached)`, log, wasmApi, buffered: true});
        return done({module: r.module, from: 'cache', streamed: r.streamed, stored: false, bytes: r.bytes});
      } catch (e) {
        warnOnce(`corrupt:${key}`, `${label}: cached copy unusable (${errText(e)}); deleted, downloading again`);
        try { await cache.delete(key); } catch {}
      }
    }
  }

  // 2. network. pulsefx_video_bg.wasm may be stored as two parts (a static host has no joined file);
  // the worker fetches this URL itself, so the page's fetch wrapper never sees it.
  const res = await fetchMaybeSplit(doFetch, url, log, label);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const r = await compileVerified(res.body ?? new Uint8Array(await res.arrayBuffer()), {sha256: o.sha256, subtle, label, log, wasmApi});

  // 3. store (best effort) and evict older entries of the same name
  let stored = false;
  if (cache && r.hash) {
    let room = true;
    try {
      const est = await storage?.estimate?.();
      if (est && Number.isFinite(est.quota) && Number.isFinite(est.usage) && est.quota - est.usage < FREE_FACTOR * r.bytes.byteLength) {
        room = false;
        warnOnce(`quota:${name}`, `${label}: not cached, storage nearly full (${Math.round((est.quota - est.usage) / 1048576)} MB free, need ${Math.round(FREE_FACTOR * r.bytes.byteLength / 1048576)} MB)`);
      }
    } catch {}
    if (room) {
      try {
        await cache.put(key, new Response(r.bytes, {headers: {'Content-Type': 'application/wasm', 'Content-Length': String(r.bytes.byteLength), 'X-Fx-Sha256': r.hash, 'X-Fx-Source': String(url)}}));
        stored = true;
      } catch (e) { warnOnce(`put:${name}`, `${label}: not cached (${errText(e)})`); }
    }
    if (stored) {
      try {
        const mine = `${PREFIX}${encodeURIComponent(name)}@`;
        for (const req of await cache.keys()) {
          const u = new URL(req.url ?? req); if (u.pathname.startsWith(mine) && u.href !== key) await cache.delete(req);
        }
      } catch (e) { warnOnce(`evict:${name}`, `${label}: could not remove older cached copies (${errText(e)})`); }
    }
  }
  return done({module: r.module, from: 'network', streamed: r.streamed, stored, bytes: r.bytes});
}

/** loadWasmDetailed(...).module. Concurrent / repeated calls for the same cache key in one realm share one compile. */
export function loadWasm(url, o = {}) {
  const k = o.memo === false ? null : (wasmCacheKey(o.cacheName || baseName(url), o) || String(url)) + '|' + String(url);
  if (k && memo.has(k)) return memo.get(k);
  const p = loadWasmDetailed(url, o).then(r => r.module);
  if (k) { memo.set(k, p); p.catch(() => memo.delete(k)); }
  return p;
}

/** Delete every fx-wasm entry (or only those of one name). */
export async function clearWasmCache(name, {caches: cachesApi = globalThis.caches} = {}) {
  if (!cachesApi) return 0;
  if (!name) { memo.clear(); return (await cachesApi.delete(WASM_CACHE)) ? 1 : 0; }
  const cache = await cachesApi.open(WASM_CACHE), mine = `${PREFIX}${encodeURIComponent(name)}@`; let n = 0;
  for (const req of await cache.keys()) if (new URL(req.url ?? req).pathname.startsWith(mine)) { await cache.delete(req); n++; }
  for (const k of [...memo.keys()]) if (k.includes(mine)) memo.delete(k);
  return n;
}
/** test hook */
export const _resetWarnings = () => { warned.clear(); memo.clear(); };
