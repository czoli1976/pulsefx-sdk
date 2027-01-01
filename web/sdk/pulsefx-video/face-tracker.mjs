// Page-thread scheduler for the face worker (pulsefx-video/face-worker.js). New fx-sdk file, not PixelLab code.
// The SDK's frame loop offers each camera frame; at most one face run is in flight (drop-if-busy). Adaptive rate: while the
// head moves (nose speed above `moveSpeed` face widths/s or rotation above `moveAngular` rad/s in the last `settle` results) a run
// is started on every offered frame (`everyMoving`: 1); when it has been still for `settle` results it runs every `every`th
// frame (2, PROPOSAL.md's default). A busy worker still drops frames, so a slow model degrades to its own speed. The frame is
// downscaled to `width` px wide (default 640, an assumption) by createImageBitmap before it is transferred. Results are smoothed
// in the worker (One Euro); between runs the props keep the last smoothed head (no prediction). All thresholds are ASSUMPTIONS,
// not tuned on a real camera.
export const FACE_TRACKER_DEFAULTS = Object.freeze({every: 2, everyMoving: 1, adaptive: true, moveSpeed: 0.2, moveAngular: 0.4, settle: 3, width: 640});

export function createFaceTracker({urls, options = {}, onHead, onError = () => {}, log, makeWorker = () => new Worker(new URL('./face-worker.js', import.meta.url), {type: 'module'}), createBitmap = (src, o) => createImageBitmap(src, o), now = () => performance.now()}) {
  const cfg = {...FACE_TRACKER_DEFAULTS, ...options};
  let worker = null, ready = null, busy = false, sinceRun = Infinity, calm = 0, nextId = 1, stopped = false, debug = Boolean(cfg.debug);
  const calls = new Map();
  const stats = {every: cfg.adaptive ? cfg.everyMoving : cfg.every, moving: cfg.adaptive, motionSpeed: null, motionAngular: null, runs: 0, skippedBusy: 0, skippedRate: 0, tracked: false, lastMs: null, detectorMs: null, landmarkerMs: null, poseMs: null, prepMs: null, presence: null, rmsPx: null, loadMs: null, detectorRuns: 0, lastAt: null, error: null};
  const request = (type, payload, transfer = []) => new Promise((resolve, reject) => {
    const id = nextId++; calls.set(id, {resolve, reject}); worker.postMessage({id, type, payload}, transfer);
  });
  function start() {
    if (ready) return ready;
    worker = makeWorker();
    worker.onmessage = ({data}) => { const c = calls.get(data.id); if (!c) return; calls.delete(data.id); data.error ? c.reject(new Error(data.error)) : c.resolve(data.result); };
    worker.onerror = event => { stats.error = event.message || 'face worker error'; onError(new Error(stats.error)); };
    ready = request('init', {...urls, options: cfg.session ?? {}}).then(info => { stats.loadMs = info.loadMs; log?.info?.(`face tracking ready: BlazeFace + face landmarker ${info.landmarkerSize ?? 256} on tract wasm CPU, loaded in ${info.loadMs.toFixed(0)} ms`); return info; });
    ready.catch(error => { stats.error = error.message; onError(error); });
    return ready;
  }
  /** Offer the current camera frame (an HTMLVideoElement, VideoFrame or bitmap with width/height). */
  async function offer(source, srcW, srcH) {
    if (stopped || !ready) return false;
    sinceRun++;
    if (busy) { stats.skippedBusy++; return false; }
    if (sinceRun < stats.every) { stats.skippedRate++; return false; }
    busy = true; sinceRun = 0;
    try {
      await ready;
      const w = Math.min(cfg.width, srcW), h = Math.round(srcH * w / srcW);
      const t = now();
      const bitmap = await createBitmap(source, {resizeWidth: w, resizeHeight: h, resizeQuality: 'medium'});
      if (stopped) { bitmap.close?.(); return false; }
      const head = await request('track', {bitmap, t, debug}, [bitmap]);
      stats.runs++; stats.tracked = head.tracked; stats.lastAt = t;
      const tm = head.timings ?? {};
      stats.lastMs = tm.totalMs ?? null; stats.landmarkerMs = tm.lmMs ?? null; stats.poseMs = tm.pnpMs ?? null; stats.prepMs = tm.prepMs ?? null;
      if (head.detectorRan) { stats.detectorRuns++; stats.detectorMs = tm.detMs; }
      stats.presence = head.presence ?? null; stats.rmsPx = head.rmsPx ?? null;
      if (cfg.adaptive) {
        const m = head.motion;
        if (head.tracked && m) { stats.motionSpeed = m.speed; stats.motionAngular = m.angular; calm = (m.speed > cfg.moveSpeed || m.angular > cfg.moveAngular) ? 0 : calm + 1; }
        else calm = 0;   // lost or first result: run often until the head has settled
        stats.moving = calm < cfg.settle; stats.every = stats.moving ? cfg.everyMoving : cfg.every;
      }
      if (!stopped) onHead(head, {faceW: w, faceH: h});
      return true;
    } catch (error) { stats.error = error.message; if (!stopped) onError(error); return false; }
    finally { busy = false; }
  }
  function stop() {
    stopped = true;
    worker?.terminate();
    for (const c of calls.values()) c.reject(new Error('face tracking stopped'));
    calls.clear();
  }
  return {start, offer, stop, stats, setDebug(on) { debug = Boolean(on); }, get ready() { return ready; }, get busy() { return busy; }};
}
