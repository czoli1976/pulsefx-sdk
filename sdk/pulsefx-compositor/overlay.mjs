// Logo overlay options and placement (pulsefx-compositor/DESIGN.md "Logo overlay"). Pure, shared by the SDK wrapper
// (validation) and PixelLab's compositor (placement), and unit-tested in Node.
export const ANCHORS = Object.freeze(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'top', 'bottom', 'left', 'right', 'center']);
export const BLENDS = Object.freeze({alpha: 0, multiply: 1, 'soft-light': 2});
export const MAX_SIDE = 2048;   // DESIGN.md: a decoded bitmap's longer side is capped at 2048 px
export const MIN_PX = 8;
// PLACEHOLDER defaults, not a design decision: the earlier logo-overlay mockup (fx-mockup/mockup.html) started with the logo
// bottom-left, 16 px from the edges, 48 px tall, opacity 1. DESIGN.md gives no defaults (its example: bottom-right, 16 px, 12% width).
export const OVERLAY_DEFAULTS = Object.freeze({anchor: 'bottom-left', offset: Object.freeze({x: 16, y: 16}), size: Object.freeze({heightPx: 48}), opacity: 1, blend: 'alpha'});

/** Merge and check overlay options; throws TypeError / RangeError with a clear message. */
export function normaliseOverlay(next = {}, previous = OVERLAY_DEFAULTS) {
  const o = {...previous};
  for (const key of ['anchor', 'offset', 'size', 'opacity', 'blend']) if (next[key] !== undefined) o[key] = next[key];
  if (!ANCHORS.includes(o.anchor)) throw new RangeError(`overlay anchor must be one of ${ANCHORS.join(', ')}`);
  if (!(o.blend in BLENDS)) throw new RangeError(`overlay blend must be one of ${Object.keys(BLENDS).join(', ')}`);
  if (typeof o.opacity !== 'number' || !(o.opacity >= 0 && o.opacity <= 1)) throw new RangeError('overlay opacity must be a number from 0 to 1');
  const off = o.offset ?? {x: 0, y: 0};
  if (!(Number.isFinite(off.x) && Number.isFinite(off.y) && off.x >= 0 && off.y >= 0)) throw new RangeError('overlay offset needs {x, y} >= 0 (pixels, or fractions below 1)');
  const s = o.size ?? {};
  const kinds = ['width', 'widthPx', 'heightPx'].filter(k => s[k] !== undefined);
  if (kinds.length !== 1) throw new RangeError('overlay size needs one of {width (fraction), widthPx, heightPx}');
  if (s.width !== undefined && !(s.width > 0 && s.width <= 1)) throw new RangeError('overlay size.width is a fraction in (0, 1]');
  if (s.relativeTo !== undefined && !['width', 'height', 'shorter'].includes(s.relativeTo)) throw new RangeError('overlay size.relativeTo is width, height or shorter');
  for (const k of ['widthPx', 'heightPx']) if (s[k] !== undefined && !(s[k] > 0)) throw new RangeError(`overlay size.${k} must be > 0`);
  return Object.freeze({...o, offset: Object.freeze({...off}), size: Object.freeze({...s})});
}

/** Integer pixel rectangle {x, y, width, height} of the logo in a frame, aspect preserved, clamped inside the frame. */
export function overlayRect({frameWidth: W, frameHeight: H, logoWidth: lw, logoHeight: lh, anchor, offset, size}) {
  if (!(W > 0 && H > 0 && lw > 0 && lh > 0)) throw new RangeError('overlayRect needs frame and logo sizes');
  const aspect = lw / lh;
  let w, h;
  if (size.widthPx !== undefined) { w = size.widthPx; h = w / aspect; }
  else if (size.heightPx !== undefined) { h = size.heightPx; w = h * aspect; }
  else { const base = size.relativeTo === 'height' ? H : size.relativeTo === 'shorter' ? Math.min(W, H) : W; w = size.width * base; h = w / aspect; }
  const fit = Math.min(1, W / w, H / h);            // never larger than the frame
  w = Math.max(MIN_PX, Math.round(w * fit)); h = Math.max(MIN_PX, Math.round(h * fit));
  w = Math.min(w, W); h = Math.min(h, H);
  const px = (v, total) => (v > 0 && v < 1 ? v * total : v);
  const ox = Math.round(px(offset.x, W)), oy = Math.round(px(offset.y, H));
  const col = /left/.test(anchor) ? 'l' : /right/.test(anchor) ? 'r' : 'c';
  const row = /top/.test(anchor) ? 't' : /bottom/.test(anchor) ? 'b' : 'c';
  let x = col === 'l' ? ox : col === 'r' ? W - w - ox : Math.round((W - w) / 2);
  let y = row === 't' ? oy : row === 'b' ? H - h - oy : Math.round((H - h) / 2);
  x = Math.max(0, Math.min(W - w, x)); y = Math.max(0, Math.min(H - h, y));
  return Object.freeze({x, y, width: w, height: h});
}
