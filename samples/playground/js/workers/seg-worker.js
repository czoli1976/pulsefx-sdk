// Page-side live segmentation via tract (fx-tract-wasm, CPU wasm SIMD) in a Worker.
// Follows PixelLab (vendor/pixellab/worker.js + compositor.js):
//   input  = the whole camera frame stretched to the model size (worker.js: modelContext.drawImage(frameCanvas,0,0,w,h))
//   mean/std from fx-inference/models.mjs, as Segmenter.create(bytes,w,h,mean,std)
//   mask   = the model's alpha at MODEL resolution (no resample here; the GL compositor samples it bilinear)
//   hold   = mask-hold rule per mask pixel at mask resolution (compositor.js HOLD pass == pulsefx-compositor/mask-hold.mjs)
// Edge refinement (colour-guided 5x5) happens in the composite shader, not here.
import {loadTract} from '../fx/tract.js';
import {holdMask} from '/pulsefx-compositor/mask-hold.mjs';

let tract = null, model = null, entry = null, prev = null, lastRaw = null, lastHeld = null;
const m = {n: 0, flickRaw: 0, flickHeld: 0};

self.onmessage = async ({data}) => {
  try {
    if (data.type === 'load') {
      const t0 = performance.now();
      tract ??= await loadTract(data.wasmUrl);
      model?.drop(); entry = data.entry; prev = lastRaw = lastHeld = null; m.n = m.flickRaw = m.flickHeld = 0;
      const bytes = new Uint8Array(await (await fetch(data.modelUrl)).arrayBuffer());
      model = tract.load(bytes, [[1, 3, entry.height, entry.width]]);
      self.postMessage({type: 'loaded', id: entry.id, ms: performance.now() - t0, bytes: bytes.length, ops: model.ops(), wasmMemory: tract.memoryBytes()});
    } else if (data.type === 'frame' && model) {
      const {width: w, height: h} = entry, px = new Uint8ClampedArray(data.pixels), inp = model.input(0), plane = w * h;
      for (let i = 0, p = 0; i < plane; i++, p += 4) {
        inp[i] = (px[p] / 255 - entry.mean[0]) / entry.std[0];
        inp[plane + i] = (px[p + 1] / 255 - entry.mean[1]) / entry.std[1];
        inp[2 * plane + i] = (px[p + 2] / 255 - entry.mean[2]) / entry.std[2];
      }
      const t0 = performance.now(); model.run(); const ms = performance.now() - t0;
      const out = model.output(0);
      if (out.length !== plane) throw new Error(`model output ${out.length} != ${plane}`);
      if (!prev) prev = new Float32Array(plane).fill(-1);
      const mask = new Uint8Array(plane), raw = new Uint8Array(plane);
      let band = 0, bandRaw = 0;
      for (let i = 0; i < plane; i++) {
        const v = Math.min(1, Math.max(0, out[i]));
        const {blended, shown} = holdMask(prev[i] < 0 ? v : prev[i], v);   // seed with the first mask, like PixelLab's seed flag
        prev[i] = blended; mask[i] = Math.round(255 * shown); raw[i] = Math.round(255 * v);
        if (mask[i] > 26 && mask[i] < 230) band++; if (raw[i] > 26 && raw[i] < 230) bandRaw++;
      }
      if (lastRaw) { let a = 0, b = 0; for (let i = 0; i < plane; i++) { a += Math.abs(raw[i] - lastRaw[i]); b += Math.abs(mask[i] - lastHeld[i]); } m.flickRaw += a / plane / 255; m.flickHeld += b / plane / 255; m.n++; }
      lastRaw = raw; lastHeld = mask.slice();
      const stats = {frames: m.n, flickerRawMask: m.n ? m.flickRaw / m.n : null, flickerHeldMask: m.n ? m.flickHeld / m.n : null, uncertainBandRaw: bandRaw / plane, uncertainBandHeld: band / plane, grid: `${w}x${h}`};
      self.postMessage({type: 'mask', seq: data.seq, mask, mw: w, mh: h, ms, stats, tensor: `1×3×${h}×${w}`, wasmMemory: tract.memoryBytes()}, [mask.buffer]);
    }
  } catch (e) { self.postMessage({type: 'error', message: String(e && e.message || e)}); }
};
