// pulsefx-core/load-wasm.mjs: Cache Storage hit / miss, hash mismatch, octet-stream, no caches, quota, stale eviction, corrupt entry,
// streaming-compile fallback, and a real HTTP server sending application/octet-stream and binary/octet-stream.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import {loadWasm, loadWasmDetailed, wasmCacheKey, clearWasmCache, WASM_CACHE, _resetWarnings} from './load-wasm.mjs';

// (module (func (export "f") (result i32) i32.const 42))
const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0, 0, 0, 0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f, 0x03, 0x02, 0x01, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x00, 0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b]);
const SHA = crypto.createHash('sha256').update(WASM).digest('hex');
const ORIGIN = 'http://test.local';
const run = async m => (await WebAssembly.instantiate(m, {})).exports.f();

function fakeCaches({putError} = {}) {
  const stores = new Map();
  const api = {
    stores, puts: 0,
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const s = stores.get(name);
      return {
        async match(k) { const e = s.get(String(k)); return e ? new Response(e.bytes.slice(), {headers: e.headers}) : undefined; },
        async put(k, res) { if (putError) throw putError; api.puts++; s.set(String(k), {bytes: new Uint8Array(await res.arrayBuffer()), headers: Object.fromEntries(res.headers)}); },
        async delete(k) { return s.delete(String(k?.url ?? k)); },
        async keys() { return [...s.keys()].map(u => new Request(u)); },
      };
    },
    async delete(name) { return stores.delete(name); },
  };
  return api;
}
function fakeFetch(body = WASM, type = 'application/wasm', status = 200) {
  const f = async url => { f.calls.push(url); return new Response(status === 200 ? body.slice() : 'nope', {status, headers: {'Content-Type': type}}); };
  f.calls = []; return f;
}
const logger = () => { const l = (level, msg) => l.lines.push([level, msg]); l.lines = []; l.warns = () => l.lines.filter(x => x[0] === 'warn'); return l; };
const opts = (extra = {}) => ({origin: ORIGIN, memo: false, storage: {estimate: async () => ({quota: 1e9, usage: 0})}, ...extra});

test('load-wasm: miss downloads once, streams, verifies, stores under fx-wasm/<name>@<sha>; hit compiles from Cache Storage without fetching', async () => {
  _resetWarnings();
  const caches = fakeCaches(), fetch = fakeFetch(), log = logger();
  const a = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches, fetch, log}));
  assert.equal(a.from, 'network'); assert.equal(a.streamed, true); assert.equal(a.stored, true); assert.equal(await run(a.module), 42);
  const key = wasmCacheKey('tiny.wasm', {sha256: SHA, origin: ORIGIN});
  assert.equal(key, `${ORIGIN}/__fx-wasm/tiny.wasm@${SHA}`);
  assert.ok(caches.stores.get(WASM_CACHE).has(key));
  assert.equal(caches.stores.get(WASM_CACHE).get(key).headers['content-type'], 'application/wasm');
  const b = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches, fetch, log}));
  assert.equal(b.from, 'cache'); assert.equal(fetch.calls.length, 1); assert.equal(await run(b.module), 42);
  assert.deepEqual(log.warns(), []);
});

test('load-wasm: sha256 mismatch throws, stores nothing and never returns the module', async () => {
  _resetWarnings();
  const caches = fakeCaches(), fetch = fakeFetch();
  await assert.rejects(loadWasm('/w/tiny.wasm', opts({sha256: 'ab'.repeat(32), caches, fetch, log: logger()})), e => e.code === 'FX_WASM_SHA256' && /sha256 mismatch/.test(e.message));
  assert.equal(caches.puts, 0);
});

test('load-wasm: application/octet-stream and binary/octet-stream still stream-compile, with no MIME warning', async () => {
  _resetWarnings();
  // a plain compileStreaming of the same response fails (that is the CDN problem being worked around)
  await assert.rejects(WebAssembly.compileStreaming(new Response(WASM.slice(), {headers: {'Content-Type': 'application/octet-stream'}})));
  for (const type of ['application/octet-stream', 'binary/octet-stream', '']) {
    const log = logger();
    const r = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches: fakeCaches(), fetch: fakeFetch(WASM, type), log}));
    assert.equal(r.streamed, true, type); assert.equal(await run(r.module), 42); assert.deepEqual(log.lines, [], type);
  }
});

test('load-wasm: no Cache Storage (file:, insecure context, Node) -> one warning, downloads every time, still works', async () => {
  _resetWarnings();
  const fetch = fakeFetch(), log = logger();
  for (let i = 0; i < 3; i++) { const r = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches: undefined, fetch, log})); assert.equal(r.from, 'network'); assert.equal(await run(r.module), 42); }
  assert.equal(fetch.calls.length, 3); assert.equal(log.warns().length, 1); assert.match(log.warns()[0][1], /Cache Storage is unavailable/);
  _resetWarnings();
  const log2 = logger(), r = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches: {open: async () => { throw new DOMException('denied', 'SecurityError'); }}, fetch, log: log2}));
  assert.equal(r.from, 'network'); assert.match(log2.warns()[0][1], /cannot be opened.*SecurityError/);
});

test('load-wasm: QuotaExceededError on put -> warned once, module still returned; low estimate() skips the put', async () => {
  _resetWarnings();
  const log = logger(), caches = fakeCaches({putError: new DOMException('full', 'QuotaExceededError')});
  for (let i = 0; i < 2; i++) { const r = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches, fetch: fakeFetch(), log})); assert.equal(r.stored, false); assert.equal(await run(r.module), 42); }
  assert.equal(log.warns().length, 1); assert.match(log.warns()[0][1], /QuotaExceededError/);
  _resetWarnings();
  const log2 = logger(), caches2 = fakeCaches();
  const r = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches: caches2, fetch: fakeFetch(), log: log2, storage: {estimate: async () => ({quota: 1000, usage: 990})}}));
  assert.equal(r.stored, false); assert.equal(caches2.puts, 0); assert.match(log2.warns()[0][1], /storage nearly full/);
});

test('load-wasm: a new hash evicts older fx-wasm entries of the same name only', async () => {
  _resetWarnings();
  const caches = fakeCaches(), c = await caches.open(WASM_CACHE);
  const old = wasmCacheKey('tiny.wasm', {sha256: 'cd'.repeat(32), origin: ORIGIN}), oldV = wasmCacheKey('tiny.wasm', {version: 3, origin: ORIGIN}), other = wasmCacheKey('other.wasm', {sha256: 'ef'.repeat(32), origin: ORIGIN});
  for (const k of [old, oldV, other]) await c.put(k, new Response(WASM.slice()));
  await loadWasm('/w/tiny.wasm', opts({sha256: SHA, caches, fetch: fakeFetch(), log: logger()}));
  const keys = [...caches.stores.get(WASM_CACHE).keys()].sort();
  assert.deepEqual(keys, [other, wasmCacheKey('tiny.wasm', {sha256: SHA, origin: ORIGIN})].sort());
  assert.equal(await clearWasmCache('tiny.wasm', {caches}), 1);
  assert.deepEqual([...caches.stores.get(WASM_CACHE).keys()], [other]);
});

test('load-wasm: a corrupt cached entry is deleted, warned about once and downloaded again', async () => {
  _resetWarnings();
  const caches = fakeCaches(), c = await caches.open(WASM_CACHE), key = wasmCacheKey('tiny.wasm', {sha256: SHA, origin: ORIGIN});
  await c.put(key, new Response(new Uint8Array([1, 2, 3, 4])));
  const log = logger(), fetch = fakeFetch();
  const r = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches, fetch, log}));
  assert.equal(r.from, 'network'); assert.equal(fetch.calls.length, 1); assert.equal(r.stored, true); assert.equal(await run(r.module), 42);
  assert.equal(log.warns().length, 1); assert.match(log.warns()[0][1], /cached copy unusable/);
  assert.deepEqual(caches.stores.get(WASM_CACHE).get(key).bytes, WASM);
});

test('load-wasm: no sha256 and no version -> nothing cached; a version keys the entry <name>@v<version>', async () => {
  _resetWarnings();
  const caches = fakeCaches();
  const a = await loadWasmDetailed('/w/tiny.wasm', opts({caches, fetch: fakeFetch(), log: logger()}));
  assert.equal(a.stored, false); assert.equal(caches.puts, 0);
  const b = await loadWasmDetailed('/w/tiny.wasm', opts({version: '7', caches, fetch: fakeFetch(), log: logger()}));
  assert.equal(b.stored, true); assert.ok(caches.stores.get(WASM_CACHE).has(`${ORIGIN}/__fx-wasm/tiny.wasm@v7`));
});

test('load-wasm: a missing pulsefx_video_bg.wasm is joined from its two parts', async () => {
  _resetWarnings();
  const mid = Math.ceil(WASM.length / 2);
  const p0 = WASM.slice(0, mid), p1 = WASM.slice(mid);
  const fetch = async url => {
    fetch.calls.push(String(url));
    if (String(url).endsWith('.part.00')) return new Response(p0.slice(), {status: 200, headers: {'Content-Type': 'application/octet-stream'}});
    if (String(url).endsWith('.part.01')) return new Response(p1.slice(), {status: 200, headers: {'Content-Type': 'application/octet-stream'}});
    return new Response('missing', {status: 404});
  };
  fetch.calls = [];
  const log = logger();
  const r = await loadWasmDetailed('/pkg/pulsefx_video_bg.wasm', opts({sha256: SHA, caches: fakeCaches(), fetch, log}));
  assert.equal(r.from, 'network');
  assert.equal(await run(r.module), 42);
  assert.deepEqual(fetch.calls, ['/pkg/pulsefx_video_bg.wasm', '/pkg/pulsefx_video_bg.wasm.part.00', '/pkg/pulsefx_video_bg.wasm.part.01']);
  assert.match(log.lines.map(x => x[1]).join('\n'), /joined/);
});

test('load-wasm: a non-MIME streaming failure falls back to WebAssembly.compile and is logged; both failing throws both errors; HTTP errors throw', async () => {
  _resetWarnings();
  const log = logger(), wasm = {compileStreaming: async () => { throw new TypeError('stream broke'); }, compile: b => WebAssembly.compile(b)};
  const r = await loadWasmDetailed('/w/tiny.wasm', opts({sha256: SHA, caches: fakeCaches(), fetch: fakeFetch(), log, wasm}));
  assert.equal(r.streamed, false); assert.equal(await run(r.module), 42);
  assert.match(log.warns()[0][1], /streaming compile failed \(TypeError: stream broke\)/);
  const bad = new Uint8Array([0, 0x61, 0x73, 0x6d, 9, 9, 9, 9]), badSha = crypto.createHash('sha256').update(bad).digest('hex');
  await assert.rejects(loadWasm('/w/bad.wasm', opts({sha256: badSha, caches: fakeCaches(), fetch: fakeFetch(bad), log: logger()})), e => e.code === 'FX_WASM_COMPILE' && /streaming compile also failed/.test(e.message));
  await assert.rejects(loadWasm('/w/tiny.wasm', opts({fetch: fakeFetch(WASM, 'application/wasm', 404), log: logger()})), /HTTP 404/);
});

test('load-wasm: concurrent calls for the same file share one download and compile', async () => {
  _resetWarnings();
  const fetch = fakeFetch(), caches = fakeCaches(), o = {origin: ORIGIN, sha256: SHA, caches, fetch, log: logger(), storage: undefined};
  const [a, b] = await Promise.all([loadWasm('/w/tiny.wasm', o), loadWasm('/w/tiny.wasm', o)]);
  assert.equal(a, b); assert.equal(fetch.calls.length, 1);
});

test('load-wasm: real HTTP server sending application/octet-stream / binary/octet-stream (CDN style): streams, no warnings', async () => {
  _resetWarnings();
  const server = http.createServer((req, res) => {
    const type = req.url.startsWith('/bin/') ? 'binary/octet-stream' : 'application/octet-stream';
    res.writeHead(200, {'Content-Type': type, 'Content-Length': WASM.length}); res.end(Buffer.from(WASM));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const raw = await fetch(`${base}/octet/tiny.wasm`);
    assert.equal(raw.headers.get('content-type'), 'application/octet-stream');
    await assert.rejects(WebAssembly.compileStreaming(raw), /MIME|Content-Type|application\/wasm/i);
    for (const p of ['/octet/tiny.wasm', '/bin/tiny.wasm']) {
      const log = logger();
      const r = await loadWasmDetailed(`${base}${p}`, {sha256: SHA, memo: false, log});   // Node: real fetch, no Cache Storage
      assert.equal(r.streamed, true); assert.equal(await run(r.module), 42);
      assert.deepEqual(log.lines.filter(l => !/Cache Storage is unavailable/.test(l[1])), [], p);
    }
  } finally { server.close(); }
});

// --- wiring: every SDK wasm loader goes through load-wasm.mjs; the manifests carry the served files' sha256 -------------------
import {readFileSync, existsSync} from 'node:fs';
const src = p => readFileSync(new URL(p, import.meta.url), 'utf8');
test('load-wasm wiring: no SDK loader calls bare instantiateStreaming / compileStreaming any more', () => {
  for (const p of ['../pulsefx-audio/pulsefx-audio-worker.mjs', '../pulsefx-audio/tract-host.mjs', '../pulsefx-audio/engines.mjs', '../fx-inference/tract-cpu.mjs', '../pulsefx-video/worker.js', '../pulsefx-video/face-worker.js', '../../samples/playground/js/fx/tract.js']) {
    if (!existsSync(new URL(p, import.meta.url))) continue;
    const s = src(p);
    assert.doesNotMatch(s, /instantiateStreaming|compileStreaming/, p);
    assert.match(s, /load-wasm\.mjs|loadTract\(/, p);
  }
  assert.match(src('../pulsefx-video/worker.js'), /module_or_path: await loadWasm\(/);
  assert.match(src('../pulsefx-audio/pulsefx-audio-worker.mjs'), /return loadWasm\(url, \{sha256: expect/);
});
test('load-wasm wiring: manifest sha256 entries match the wasm files that are present', () => {
  const audio = JSON.parse(src('../pulsefx-audio/models.json')), video = JSON.parse(src('../fx-inference/models.json'));
  const dfn = audio.models.find(m => m.id === 'dfn3-48k');
  const files = [['../../pulsefx-video/pulsefx_video_face.wasm', video.wasm['pulsefx_video_face.wasm'].sha256],
    ['../../pulsefx-audio/pulsefx_audio.wasm', audio.wasmSha256['pulsefx_audio.wasm']], ['../../pulsefx-audio/pulsefx_audio.wasm', dfn.wasmSha256], ['../pulsefx-video/pkg/pulsefx_video_bg.wasm', video.wasm['pulsefx_video_bg.wasm'].sha256]];
  let checked = 0;
  for (const [p, sha] of files) {
    assert.match(sha, /^[0-9a-f]{64}$/, p);
    const u = new URL(p, import.meta.url); if (!existsSync(u)) continue;
    assert.equal(crypto.createHash('sha256').update(readFileSync(u)).digest('hex'), sha, p); checked++;
  }
  assert.ok(checked > 0 || !existsSync(new URL('../../samples/playground/wasm/', import.meta.url)));
});
test('tract-cpu loadTract(url, {sha256}) over HTTP with application/octet-stream: Tract wasm instantiates', {skip: !existsSync(new URL('../../pulsefx-video/pulsefx_video_face.wasm', import.meta.url)) && 'pulsefx_video_face.wasm is not in the tree (run scripts/fetch-release-wasm.sh or scripts/build-wasm.sh)'}, async () => {
  const {loadTract} = await import('../fx-inference/tract-cpu.mjs');
  const bytes = readFileSync(new URL('../../pulsefx-video/pulsefx_video_face.wasm', import.meta.url));
  const server = http.createServer((req, res) => { res.writeHead(200, {'Content-Type': 'application/octet-stream'}); res.end(bytes); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const sha = JSON.parse(src('../fx-inference/models.json')).wasm['pulsefx_video_face.wasm'].sha256;
    const t = await loadTract(`http://127.0.0.1:${server.address().port}/pulsefx_video_face.wasm`, {sha256: sha, memo: false, log: () => {}});
    assert.equal(typeof t.load, 'function'); assert.ok(t.memoryBytes() > 0);
    await assert.rejects(loadTract(`http://127.0.0.1:${server.address().port}/pulsefx_video_face.wasm`, {sha256: '00'.repeat(32), memo: false, log: () => {}}), /sha256 mismatch/);
  } finally { server.close(); }
});
