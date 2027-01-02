// CPU mask-motion for the WebGL2 compositor. WebGL2 has no compute shaders, so the
// luma pyramid and Lucas-Kanade search run on the CPU. The composite shader still
// warps the mask with the same 0.35 confidence gate as the WebGPU path.
// Flow .xy is in pixels of the flow texture; .z is confidence.

const FLOW_WIDTH = 320;

function lumaOf(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function sampleLuma(img, x, y) {
  const w = img.width, h = img.height;
  const xx = Math.min(w - 1, Math.max(0, x));
  const yy = Math.min(h - 1, Math.max(0, y));
  const x0 = Math.floor(xx), y0 = Math.floor(yy);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const tx = xx - x0, ty = yy - y0;
  const at = (ix, iy) => img.luma[iy * w + ix];
  const a = at(x0, y0), b = at(x1, y0), c = at(x0, y1), d = at(x1, y1);
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}

function downscaleRgba(rgba, width, height, outW) {
  const outH = Math.max(1, Math.round(height * outW / width));
  const luma = new Float32Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    const sy = (y + 0.5) * height / outH - 0.5;
    for (let x = 0; x < outW; x++) {
      const sx = (x + 0.5) * width / outW - 0.5;
      const x0 = Math.min(width - 1, Math.max(0, Math.floor(sx)));
      const y0 = Math.min(height - 1, Math.max(0, Math.floor(sy)));
      const i = (y0 * width + x0) * 4;
      luma[y * outW + x] = lumaOf(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255);
    }
  }
  return {width: outW, height: outH, luma};
}

function pyramid(base) {
  const levels = [base];
  while (levels.length < 4 && levels.at(-1).width > 40 && levels.at(-1).height > 24) {
    const prev = levels.at(-1);
    const width = Math.max(1, Math.floor(prev.width / 2));
    const height = Math.max(1, Math.floor(prev.height / 2));
    const luma = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        luma[y * width + x] = (
          prev.luma[(y * 2) * prev.width + x * 2] +
          prev.luma[(y * 2) * prev.width + Math.min(prev.width - 1, x * 2 + 1)] +
          prev.luma[Math.min(prev.height - 1, y * 2 + 1) * prev.width + x * 2] +
          prev.luma[Math.min(prev.height - 1, y * 2 + 1) * prev.width + Math.min(prev.width - 1, x * 2 + 1)]
        ) * 0.25;
      }
    }
    levels.push({width, height, luma});
  }
  return levels;
}

function lkLevel(current, key, flow, scale) {
  const {width, height} = current;
  const next = new Float32Array(flow.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let dx = flow[i] * scale, dy = flow[i + 1] * scale;
      let hxx = 0, hxy = 0, hyy = 0, bx = 0, by = 0, err = 0;
      for (let oy = -3; oy <= 3; oy++) {
        for (let ox = -3; ox <= 3; ox++) {
          const qx = Math.min(width - 1, Math.max(0, x + ox));
          const qy = Math.min(height - 1, Math.max(0, y + oy));
          const gx = 0.5 * (sampleLuma(current, qx + 1, qy) - sampleLuma(current, qx - 1, qy));
          const gy = 0.5 * (sampleLuma(current, qx, qy + 1) - sampleLuma(current, qx, qy - 1));
          const e = sampleLuma(current, qx, qy) - sampleLuma(key, qx + dx, qy + dy);
          hxx += gx * gx; hxy += gx * gy; hyy += gy * gy;
          bx += gx * e; by += gy * e;
          err += Math.abs(e);
        }
      }
      const det = hxx * hyy - hxy * hxy;
      const trace = hxx + hyy;
      const minEig = 0.5 * trace - Math.sqrt(Math.max(0.25 * trace * trace - det, 0));
      hxx += 0.01; hyy += 0.01;
      const denom = hxx * hyy - hxy * hxy;
      let sx = denom ? (hyy * bx - hxy * by) / denom : 0;
      let sy = denom ? (hxx * by - hxy * bx) / denom : 0;
      const len = Math.hypot(sx, sy);
      if (len > 2) { sx *= 2 / len; sy *= 2 / len; }
      if (minEig < 0.02) { sx = 0; sy = 0; }
      const confidence = 1 - Math.min(1, Math.max(0, (err / 49 - 0.06) / 0.16));
      next[i] = dx + sx;
      next[i + 1] = dy + sy;
      next[i + 2] = confidence;
      next[i + 3] = minEig;
    }
  }
  return next;
}

function fitSimilarity(flow, width, height) {
  let sw = 0, sx = 0, sy = 0, su = 0, sv = 0;
  let sxx = 0, syy = 0, sxu = 0, syv = 0, sxv = 0, syu = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const w = flow[i + 2] >= 0.35 && flow[i + 3] >= 0.02 ? flow[i + 3] : 0;
      if (!w) continue;
      const cx = x + 0.5, cy = y + 0.5;
      const kx = cx + flow[i], ky = cy + flow[i + 1];
      sw += w; sx += w * cx; sy += w * cy; su += w * kx; sv += w * ky;
      sxx += w * cx * cx; syy += w * cy * cy;
      sxu += w * cx * kx; syv += w * cy * ky; sxv += w * cx * ky; syu += w * cy * kx;
    }
  }
  let a = 1, b = 0, tx = 0, ty = 0, confidence = 0;
  if (sw >= 6) {
    const mx = sx / sw, my = sy / sw, mu = su / sw, mv = sv / sw;
    const den = sxx - sw * mx * mx + syy - sw * my * my;
    if (den >= 4) {
      a = (sxu + syv - sw * (mx * mu + my * mv)) / den;
      b = (sxv - syu - sw * (mx * mv - my * mu)) / den;
      tx = mu - a * mx + b * my;
      ty = mv - b * mx - a * my;
      const scale = Math.hypot(a, b);
      const shift = Math.hypot(tx, ty);
      if (scale > 0.8 && scale < 1.25 && shift < 40) confidence = 1;
    }
  }
  if (!confidence) { a = 1; b = 0; tx = 0; ty = 0; }
  return {a, b, tx, ty, confidence};
}

function body(sim, x, y) {
  return {
    x: sim.a * x - sim.b * y + sim.tx - x,
    y: sim.b * x + sim.a * y + sim.ty - y,
  };
}

export function flowFromFrames(currentRgba, keyRgba, width, height) {
  const outW = Math.min(FLOW_WIDTH, width);
  const current = pyramid(downscaleRgba(currentRgba, width, height, outW));
  const key = pyramid(downscaleRgba(keyRgba, width, height, outW));
  const levels = Math.min(current.length, key.length);
  let flow = null;
  for (let level = levels - 1; level >= 0; level--) {
    const {width: w, height: h} = current[level];
    if (!flow) flow = new Float32Array(w * h * 4);
    else {
      const prevW = current[level + 1].width, prevH = current[level + 1].height;
      const up = new Float32Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const sx = Math.min(prevW - 1, Math.floor(x / 2));
          const sy = Math.min(prevH - 1, Math.floor(y / 2));
          const si = (sy * prevW + sx) * 4;
          const di = (y * w + x) * 4;
          up[di] = flow[si] * 2;
          up[di + 1] = flow[si + 1] * 2;
          up[di + 2] = flow[si + 2];
          up[di + 3] = flow[si + 3];
        }
      }
      flow = up;
    }
    for (let iter = 0; iter < 3; iter++) flow = lkLevel(current[level], key[level], flow, 1);
  }
  const grid = current[Math.min(1, levels - 1)];
  const sim = fitSimilarity(flow, current[0].width, current[0].height);
  const out = new Float32Array(current[0].width * current[0].height * 4);
  for (let y = 0; y < current[0].height; y++) {
    for (let x = 0; x < current[0].width; x++) {
      const i = (y * current[0].width + x) * 4;
      const motion = body(sim, x + 0.5, y + 0.5);
      const local = sim.confidence > 0.5 && flow[i + 2] >= 0.35 && flow[i + 3] >= 0.02
        && Math.hypot(flow[i] - motion.x, flow[i + 1] - motion.y) < 16;
      out[i] = local ? flow[i] : motion.x;
      out[i + 1] = local ? flow[i + 1] : motion.y;
      out[i + 2] = local ? 1 : sim.confidence;
      out[i + 3] = 1;
    }
  }
  return {width: current[0].width, height: current[0].height, data: out, luma: current[0]};
}

export class MotionWarpGL {
  constructor() {
    this.maskFrameId = -1;
    this.keys = new Map();
    this.flow = null;
    this.currentLuma = null;
  }

  captureKey(frameId, rgba, width, height) {
    if (!rgba) return;
    const outW = Math.min(FLOW_WIDTH, width);
    this.keys.set(frameId, {rgba: rgba.slice(), width, height, pyramid: pyramid(downscaleRgba(rgba, width, height, outW))});
    if (this.keys.size > 8) {
      const victim = [...this.keys.keys()].filter(id => id !== this.maskFrameId).sort((a, b) => a - b)[0];
      if (victim !== undefined) this.keys.delete(victim);
    }
  }

  setMaskFrame(frameId) {
    this.maskFrameId = frameId;
  }

  keyLuma(frameId) {
    return this.keys.get(frameId)?.pyramid?.[0] ?? null;
  }

  encode(currentFrameId, rgba, width, height) {
    if (this.maskFrameId < 0 || !rgba || this.maskFrameId === currentFrameId) return false;
    const key = this.keys.get(this.maskFrameId);
    if (!key) return false;
    this.flow = flowFromFrames(rgba, key.rgba, width, height);
    this.currentLuma = this.flow.luma;
    return true;
  }

  get flowTexture() {
    return this.flow;
  }
}
