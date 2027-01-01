// CPU preview of one presenter decision. The output is never the camera
// pixels unless the decision kind is 'raw' (effects off, or not yet ready).

export function compositeFrame({camera, background, mask, decision, color = [108, 156, 240]}) {
  const w = camera.width;
  const h = camera.height;
  const out = new Uint8ClampedArray(w * h * 4);
  if (decision.kind === 'raw') {
    out.set(camera.data);
    return out;
  }
  if (decision.kind === 'cover') {
    if (decision.cover === 'color') return fill(out, color);
    if (decision.cover === 'image' && background) return coverImage(out, background, w, h);
    if (decision.cover === 'freeze' && decision.frozen) {
      out.set(decision.frozen);
      return out;
    }
    return boxBlur(camera.data, w, h, 6);
  }
  const weight = decision.kind === 'crossfade' ? decision.weight : 1;
  const fromBg = layerBackground(camera, backgroundOf(decision.from || decision.config, background, color), mask, w, h);
  const toBg = decision.kind === 'crossfade'
    ? layerBackground(camera, backgroundOf(decision.to, background, color), mask, w, h)
    : fromBg;
  for (let i = 0; i < out.length; i++) {
    out[i] = toBg[i] * weight + fromBg[i] * (1 - weight);
  }
  return out;
}

function backgroundOf(config, images, color) {
  if (!config || config.background === 'blur') return null;
  if (config.background === 'color') return {kind: 'color', color};
  if (config.background === 'image') return {kind: 'image', image: images.image};
  if (config.background === 'video') return {kind: 'image', image: images.video};
  return null;
}

function layerBackground(camera, bg, mask, w, h) {
  const back = !bg ? boxBlur(camera.data, w, h, 3) : bg.kind === 'color' ? fill(new Uint8ClampedArray(w * h * 4), bg.color) : sampleImage(bg.image, w, h);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    const m = mask ? mask[p] / 255 : 1;
    out[i] = camera.data[i] * m + back[i] * (1 - m);
    out[i + 1] = camera.data[i + 1] * m + back[i + 1] * (1 - m);
    out[i + 2] = camera.data[i + 2] * m + back[i + 2] * (1 - m);
    out[i + 3] = 255;
  }
  return out;
}

function fill(out, color) {
  for (let i = 0; i < out.length; i += 4) {
    out[i] = color[0];
    out[i + 1] = color[1];
    out[i + 2] = color[2];
    out[i + 3] = 255;
  }
  return out;
}

function coverImage(out, image, w, h) {
  const sampled = sampleImage(image, w, h);
  out.set(sampled);
  return out;
}

function sampleImage(image, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  if (!image) return fill(out, [20, 24, 32]);
  const sw = image.width;
  const sh = image.height;
  const data = image.data;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, Math.trunc(y * sh / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(sw - 1, Math.trunc(x * sw / w));
      const s = (sy * sw + sx) * 4;
      const d = (y * w + x) * 4;
      out[d] = data[s];
      out[d + 1] = data[s + 1];
      out[d + 2] = data[s + 2];
      out[d + 3] = 255;
    }
  }
  return out;
}

function boxBlur(src, w, h, radius) {
  const out = new Uint8ClampedArray(src.length);
  const r = radius;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let rs = 0, gs = 0, bs = 0, n = 0;
      for (let ky = -r; ky <= r; ky += 2) {
        const yy = Math.min(h - 1, Math.max(0, y + ky));
        for (let kx = -r; kx <= r; kx += 2) {
          const xx = Math.min(w - 1, Math.max(0, x + kx));
          const i = (yy * w + xx) * 4;
          rs += src[i]; gs += src[i + 1]; bs += src[i + 2]; n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = rs / n; out[o + 1] = gs / n; out[o + 2] = bs / n; out[o + 3] = 255;
    }
  }
  return out;
}
