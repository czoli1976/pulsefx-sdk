// Downloads weights into the Cache Storage buckets the SDK reads.
// Video: pixel-lab-models, key /__fx-models/<file> (fx-inference/models.mjs cacheKey).
// Audio: pulsefx-audio-weights, key /__pulsefx-audio/<sha256> (pulsefx-audio-worker.mjs).
// Face: pulsefx-face-weights, key the absolute file URL (face-worker.js).
import {MODELS, modelUrl, cacheKey} from '/fx-inference/models.mjs';
import {allCards, tally} from './catalog.mjs';

const $ = id => document.getElementById(id);
const cardsRoot = $('cards');
const summary = $('summary');
const overall = $('overall');
const overallBar = overall.querySelector('i');
const downloadAllBtn = $('download-all');
const asideCounts = $('aside-counts');

let cards = [];
const state = new Map();

function formatBytes(n) {
  return `${n.toLocaleString('en-GB')} bytes`;
}

async function sha256Hex(buf) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

async function readBody(response, onFraction) {
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body || !total) {
    onFraction?.(1);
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
    onFraction?.(Math.min(1, loaded / total));
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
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

async function gunzipBytes(buf) {
  if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot unpack a gzip archive');
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function cacheOf(name) {
  if (!globalThis.caches) return null;
  try { return await caches.open(name); } catch { return null; }
}

async function stored(file) {
  if (!file.cacheKey) return null;
  const cache = await cacheOf(file.cacheName);
  if (!cache) return null;
  const hit = await cache.match(file.cacheKey);
  if (!hit) return null;
  const buf = new Uint8Array(await hit.arrayBuffer());
  if (file.bytes && buf.byteLength !== file.bytes) { await cache.delete(file.cacheKey); return null; }
  if (file.sha256 && await sha256Hex(buf) !== file.sha256) { await cache.delete(file.cacheKey); return null; }
  return buf;
}

async function store(file, buf) {
  const cache = await cacheOf(file.cacheName);
  if (!cache) return;
  await cache.put(file.cacheKey, new Response(buf.slice(), {headers: {'Content-Type': 'application/octet-stream'}}));
}

async function fetchVerified(file, onFraction) {
  let last = `${file.name}: could not fetch`;
  for (const url of file.urls) {
    try {
      const response = await fetch(url);
      if (!response.ok) { last = `${file.name}: HTTP ${response.status}`; continue; }
      const buf = await readBody(response, onFraction);
      if (file.bytes && buf.byteLength !== file.bytes) { last = `${file.name}: got ${buf.byteLength} bytes, expected ${file.bytes}`; continue; }
      if (file.sha256 && await sha256Hex(buf) !== file.sha256) { last = `${file.name}: sha256 mismatch`; continue; }
      if (!buf.byteLength) { last = `${file.name}: empty file`; continue; }
      await store(file, buf);
      return buf.byteLength;
    } catch (error) {
      const message = error?.message || String(error);
      last = message === 'Failed to fetch' ? `${file.name}: could not fetch` : `${file.name}: ${message}`;
    }
  }
  throw new Error(last);
}

async function verifyAndStore(file, buf) {
  if (file.bytes && buf.byteLength !== file.bytes) {
    throw new Error(`${file.name}: got ${buf.byteLength} bytes, expected ${file.bytes}`);
  }
  if (file.sha256 && await sha256Hex(buf) !== file.sha256) {
    throw new Error(`${file.name}: sha256 mismatch`);
  }
  if (!buf.byteLength) throw new Error(`${file.name}: empty file`);
  await store(file, buf);
  return buf.byteLength;
}

async function downloadCard(card, onFraction) {
  const cached = await Promise.all(card.files.map(stored));
  if (cached.every(Boolean)) {
    onFraction?.(1);
    return cached.reduce((sum, buf) => sum + buf.byteLength, 0);
  }
  if (card.archiveUrl) {
    const response = await fetch(card.archiveUrl);
    if (!response.ok) throw new Error(`${card.archiveUrl.split('/').pop()}: HTTP ${response.status}`);
    const packed = await readBody(response, onFraction);
    const members = readTar(await gunzipBytes(packed));
    let total = 0;
    for (const file of card.files) {
      const base = file.name.split('/').pop();
      const buf = members.get(base) || members.get(base.replace(/^dfn3_/, ''));
      if (!buf) throw new Error(`${file.name}: not in the archive`);
      total += await verifyAndStore(file, buf);
    }
    return total;
  }
  let total = 0;
  for (let i = 0; i < card.files.length; i++) {
    const file = card.files[i];
    const hit = cached[i] || await stored(file);
    if (hit) { total += hit.byteLength; onFraction?.((i + 1) / card.files.length); continue; }
    total += await fetchVerified(file, fraction => onFraction?.((i + fraction) / card.files.length));
  }
  return total;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function render() {
  cardsRoot.replaceChildren();
  let current = null;
  for (const card of cards) {
    if (card.group !== current) {
      current = card.group;
      cardsRoot.append(el('h2', 'serif group', card.group));
    }
    cardsRoot.append(renderCard(card));
  }
  refreshSummary();
  const counts = tally(cards);
  const lines = [];
  for (const group of ['Segmentation', 'Noise suppression', 'Face']) {
    const n = cards.filter(card => card.group === group).length;
    if (n) lines.push(`${n} ${group.toLowerCase()}`);
  }
  asideCounts.textContent = lines.join(' · ');
  const tallyNode = $('tally');
  if (tallyNode) {
    tallyNode.textContent = `${counts.models} models · ${counts.files} files · ${counts.bytes.toLocaleString('en-GB')} bytes on the ${counts.sized} manifest entries that record a size`;
  }
}

function renderCard(card) {
  const row = state.get(card.id);
  const article = el('article', 'card model' + (row.status === 'loading' ? ' shimmer' : ''));
  article.dataset.id = card.id;
  const head = el('header');
  head.append(el('span', 'ico', card.name.slice(0, 1)));
  const pills = el('span', 'pills');
  pills.append(el('span', 'pill', card.task));
  if (card.default) pills.append(el('span', 'pill peach', 'Default'));
  head.append(pills);
  article.append(head);
  article.append(el('h3', 'serif', card.name));
  article.append(el('p', 'ident', card.id));
  article.append(el('p', 'muted', card.description));
  const licence = el('p', 'meta' + (card.licence.unclear ? ' unclear' : ''));
  licence.append(el('span', 'k', 'Licence: '));
  licence.append(document.createTextNode(card.licence.label));
  article.append(licence);
  if (card.precision) {
    const precision = el('p', 'meta');
    precision.append(el('span', 'k', 'Precision: '));
    precision.append(document.createTextNode(card.precision));
    article.append(precision);
  }
  const sizeText = row.received ? formatBytes(row.received) + ' received' : (card.bytes ? formatBytes(card.bytes) : '');
  if (sizeText) {
    const size = el('p', 'meta');
    size.append(el('span', 'k', 'Size: '));
    size.append(document.createTextNode(sizeText));
    article.append(size);
  }
  if (card.provenance?.sha256 && Number.isInteger(card.provenance.bytes)) {
    const pin = el('p', 'meta');
    pin.append(el('span', 'k', 'ONNX pin: '));
    pin.append(document.createTextNode(`${formatBytes(card.provenance.bytes)}, sha256 ${card.provenance.sha256}`));
    article.append(pin);
  }
  if (card.files.length > 1) {
    const files = el('p', 'meta');
    files.append(el('span', 'k', 'Files: '));
    files.append(document.createTextNode(String(card.files.length)));
    article.append(files);
  }
  const progress = el('div', 'progress');
  progress.hidden = row.status !== 'loading';
  const bar = el('i');
  bar.style.width = `${Math.round((row.fraction || 0) * 100)}%`;
  progress.append(bar);
  progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-valuemin', '0');
  progress.setAttribute('aria-valuemax', '100');
  progress.setAttribute('aria-valuenow', String(Math.round((row.fraction || 0) * 100)));
  article.append(progress);
  if (row.error) article.append(el('p', 'banner', row.error));
  const actions = el('div', 'row');
  const button = el('button', 'btn coral' + (row.status === 'done' ? ' done' : ''));
  button.type = 'button';
  button.dataset.download = card.id;
  if (row.status === 'done') {
    button.textContent = 'Downloaded';
    button.disabled = true;
  } else if (row.status === 'loading') {
    button.textContent = `Downloading ${Math.round((row.fraction || 0) * 100)}%`;
    button.disabled = true;
  } else if (row.status === 'error') {
    button.textContent = 'Retry';
  } else {
    button.textContent = 'Download';
  }
  button.addEventListener('click', () => { void runOne(card); });
  actions.append(button);
  article.append(actions);
  return article;
}

function refreshSummary() {
  const done = cards.filter(card => state.get(card.id).status === 'done').length;
  summary.textContent = `${done} of ${cards.length} on this device`;
  const running = cards.some(card => state.get(card.id).status === 'loading');
  downloadAllBtn.disabled = running || done === cards.length;
  downloadAllBtn.textContent = done === cards.length ? 'Downloaded' : (running ? 'Downloading…' : 'Download all');
}

function setRow(id, patch) {
  state.set(id, {...state.get(id), ...patch});
  const article = cardsRoot.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (!article) { render(); return; }
  const card = cards.find(item => item.id === id);
  article.replaceWith(renderCard(card));
  refreshSummary();
}

async function runOne(card) {
  const row = state.get(card.id);
  if (!row || row.status === 'loading' || row.status === 'done') return false;
  setRow(card.id, {status: 'loading', fraction: 0, error: ''});
  try {
    const received = await downloadCard(card, fraction => setRow(card.id, {status: 'loading', fraction, error: ''}));
    setRow(card.id, {status: 'done', fraction: 1, error: '', received});
    return true;
  } catch (error) {
    setRow(card.id, {status: 'error', error: error?.message || String(error)});
    return false;
  }
}

async function runAll() {
  downloadAllBtn.disabled = true;
  let finished = 0;
  const pending = cards.filter(card => state.get(card.id).status !== 'done');
  overall.hidden = false;
  for (const card of pending) {
    await runOne(card);
    finished += 1;
    const frac = finished / pending.length;
    overallBar.style.width = `${Math.round(frac * 100)}%`;
    overall.setAttribute('aria-valuenow', String(Math.round(frac * 100)));
  }
  overall.hidden = true;
  refreshSummary();
}

async function probe() {
  await Promise.all(cards.map(async card => {
    const hits = await Promise.all(card.files.map(stored));
    if (hits.every(Boolean)) {
      state.set(card.id, {status: 'done', fraction: 1, error: '', received: hits.reduce((sum, buf) => sum + buf.byteLength, 0)});
    }
  }));
  render();
}

async function loadFetchEntries() {
  try {
    const response = await fetch('/FETCH.json');
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function main() {
  const audioResponse = await fetch('/pulsefx-audio/models.json');
  if (!audioResponse.ok) throw new Error(`models.json: HTTP ${audioResponse.status}`);
  const audio = await audioResponse.json();
  const fetchEntries = await loadFetchEntries();
  cards = allCards({
    videoModels: MODELS,
    audioEntries: audio.models,
    modelUrl,
    cacheKey,
    origin: location.origin,
    fetchEntries,
  });
  for (const card of cards) state.set(card.id, {status: 'idle', fraction: 0, error: '', received: 0});
  downloadAllBtn.addEventListener('click', () => { void runAll(); });
  await probe();
}

main().catch(error => {
  summary.textContent = error?.message || String(error);
});
