// Face tracking worker for head-locked props (new fx-sdk file, not PixelLab code). Tract wasm on the CPU only; the GPU is
// used only to draw the props (in PixelLab's worker). Messages: {id, type: 'init', payload: {wasmUrl, detectorUrl,
// landmarkerUrl, canonicalUrl, options}} and {id, type: 'track', payload: {bitmap, t}} -> head in face-image pixels.
// Module loading happens in the handler (no top-level await), like pulsefx-video/worker.js.
let session = null, FS = null, canvases = null;
// Same Cache Storage bucket the models page fills. A hit is the bytes from the last successful fetch of this URL.
const FACE_CACHE = 'pulsefx-face-weights';
async function bytes(url) {
  const key = new URL(url, self.location.href).href;
  let cache = null;
  if (globalThis.caches) {
    try {
      cache = await caches.open(FACE_CACHE);
      const hit = await cache.match(key);
      if (hit) return new Uint8Array(await hit.arrayBuffer());
    } catch { cache = null; }
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  try { await cache?.put(key, new Response(buf.slice(), {headers: {'Content-Type': 'application/octet-stream'}})); } catch {}
  return buf;
}

function pixelReaders(bitmap) {
  const {det, detCtx, crop, cropCtx} = canvases;
  return {
    detector(lb) {
      detCtx.fillStyle = '#000'; detCtx.fillRect(0, 0, lb.size, lb.size);
      detCtx.drawImage(bitmap, lb.padX, lb.padY, lb.dw, lb.dh);
      return detCtx.getImageData(0, 0, lb.size, lb.size).data;
    },
    crop(c) {
      cropCtx.fillStyle = '#000'; cropCtx.fillRect(0, 0, crop.width, crop.height);
      // drawImage clips the source rectangle at the bitmap edge; map the visible part so off-image areas stay black.
      const sx0 = Math.max(0, c.x), sy0 = Math.max(0, c.y), sx1 = Math.min(bitmap.width, c.x + c.size), sy1 = Math.min(bitmap.height, c.y + c.size);
      if (sx1 > sx0 && sy1 > sy0) {
        const k = crop.width / c.size;
        cropCtx.drawImage(bitmap, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - c.x) * k, (sy0 - c.y) * k, (sx1 - sx0) * k, (sy1 - sy0) * k);
      }
      return cropCtx.getImageData(0, 0, crop.width, crop.height).data;
    },
  };
}

async function command(type, payload) {
  if (type === 'init') {
    const started = performance.now();
    const [tractMod, fsMod, {MANIFEST}] = await Promise.all([import('../fx-inference/tract-cpu.mjs'), import('../fx-inference/face-session.mjs'), import('../fx-inference/models.mjs')]);
    // sha256 of the Tract CPU wasm: payload.wasmSha256, else models.json `wasm[<file name>]` (keys the fx-wasm cache, checked before use)
    const wasmSha256 = payload.wasmSha256 ?? MANIFEST.wasm?.[decodeURIComponent(new URL(payload.wasmUrl, self.location.href).pathname.split('/').pop())]?.sha256;
    FS = fsMod;
    const [tract, detectorBytes, landmarkerBytes, canonicalObj] = await Promise.all([
      tractMod.loadTract(payload.wasmUrl, {sha256: wasmSha256}), bytes(payload.detectorUrl), bytes(payload.landmarkerUrl),
      bytes(payload.canonicalUrl).then(buf => new TextDecoder().decode(buf)),
    ]);
    const fetched = performance.now();
    session = FS.createFaceSession({tract, detectorBytes, landmarkerBytes, canonicalObj, options: payload.options});
    const lmSize = session.landmarkerSize, det = new OffscreenCanvas(128, 128), crop = new OffscreenCanvas(lmSize, lmSize);
    canvases = {det, crop, detCtx: det.getContext('2d', {willReadFrequently: true}), cropCtx: crop.getContext('2d', {willReadFrequently: true})};
    return {loadMs: performance.now() - started, fetchMs: fetched - started, prepareMs: performance.now() - fetched,
      landmarkerSize: lmSize, canonical: {vertices: session.canonical.vertices, triangles: session.canonical.triangles, uvs: session.canonical.uvs}};
  }
  if (type === 'track') {
    const {bitmap, t, debug} = payload;
    try {
      const head = session.track(pixelReaders(bitmap), bitmap.width, bitmap.height, t);
      if (!debug) delete head.landmarks;   // 478 x xyz: only sent when the debug overlay asks (fx.setFaceDebug)
      return head;
    }
    finally { bitmap.close(); }
  }
  if (type === 'reset') { session?.reset(); return {}; }
  throw new Error(`Unknown face command: ${type}`);
}

let pending = Promise.resolve();
self.onmessage = ({data}) => {
  pending = pending.then(async () => {
    try { postMessage({id: data.id, result: await command(data.type, data.payload)}); }
    catch (error) { postMessage({id: data.id, error: `${error?.name || 'Error'}: ${error?.message || error}`}); }
  });
};
