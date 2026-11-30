// Palm anchor for hand-held props (flame, glowing logo). Pure maths, no dependencies; NOT wired into the SDK yet:
// the SDK has no hand tracker (see HAND-TRACKING.md). Input: 21 hand landmarks in output pixels, MediaPipe Hands order
// (0 wrist; 1-4 thumb CMC..tip; 5-8 index MCP..tip; 9-12 middle; 13-16 ring; 17-20 pinky), as a flat [x0, y0, (z0), x1, ...]
// array (stride 2 or 3).
export const PALM = Object.freeze({WRIST: 0, THUMB: [1, 2, 3, 4], INDEX: [5, 6, 7, 8], MIDDLE: [9, 10, 11, 12], RING: [13, 14, 15, 16], PINKY: [17, 18, 19, 20]});
const pt = (lm, i, s) => [lm[i * s], lm[i * s + 1]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Palm frame: centre (mean of the wrist and the four finger MCPs), width (index MCP to pinky MCP), the hand's up axis
 *  (wrist -> middle MCP, unit), its roll (angle of that axis from screen-up, radians) and length (wrist -> middle MCP). */
export function palmFrame(lm, stride = lm.length >= 63 ? 3 : 2) {
  const ids = [0, 5, 9, 13, 17];
  const centre = [0, 0]; for (const i of ids) { const p = pt(lm, i, stride); centre[0] += p[0] / ids.length; centre[1] += p[1] / ids.length; }
  const w = pt(lm, 0, stride), m = pt(lm, 9, stride);
  const length = dist(w, m), up = length > 0 ? [(m[0] - w[0]) / length, (m[1] - w[1]) / length] : [0, -1];
  return {centre, width: dist(pt(lm, 5, stride), pt(lm, 17, stride)), length, up, roll: Math.atan2(up[0], -up[1])};
}

/** Openness 0..5: fingers whose tip is farther from the wrist than their PIP joint by `ratio` (thumb: tip farther from the
 *  pinky MCP than its IP joint). A flat, spread hand scores 5; a fist 0-1. */
export function fingersExtended(lm, stride = lm.length >= 63 ? 3 : 2, ratio = 1.15) {
  const w = pt(lm, 0, stride); let n = 0;
  for (const [, pip, , tip] of [PALM.INDEX, PALM.MIDDLE, PALM.RING, PALM.PINKY]) if (dist(w, pt(lm, tip, stride)) > ratio * dist(w, pt(lm, pip, stride))) n++;
  const p17 = pt(lm, 17, stride); if (dist(p17, pt(lm, 4, stride)) > 1.05 * dist(p17, pt(lm, 3, stride))) n++;
  return n;
}

/** Show/hide with hysteresis and a fade: open after `onFrames` frames with >= `need` fingers out, closed after `offFrames`
 *  below it; `alpha` ramps by `fadePerSecond`. update(lm | null, dtSeconds) -> {visible, alpha, extended}. */
export function createOpenPalmGate({need = 4, onFrames = 3, offFrames = 6, fadePerSecond = 4} = {}) {
  let visible = false, run = 0, alpha = 0;
  return {
    update(lm, dt = 1 / 30) {
      const extended = lm ? fingersExtended(lm) : 0, open = extended >= need;
      if (open === visible) run = 0; else if (++run >= (open ? onFrames : offFrames)) { visible = open; run = 0; }
      alpha = Math.max(0, Math.min(1, alpha + (visible ? 1 : -1) * fadePerSecond * dt));
      return {visible, alpha, extended};
    },
    get alpha() { return alpha; }, get visible() { return visible; },
  };
}

/** Rectangle of a palm prop in output pixels, like props.mjs stickerPlacement: the art's base-centre sits on the palm
 *  centre plus `offset` (in palm widths; y negative = up), its height is `scale` palm widths (width from the aspect).
 *  orient 'screen' keeps it upright (a flame rises), 'hand' rotates it with the hand's roll. `baseAt` is where the art's
 *  base is, as a fraction of its height from the top (0.94 for the flame frames: the flame's foot is near the bottom). */
export function palmPlacement({offset = {x: 0, y: -0.15}, scale = 2.6, orient = 'screen', baseAt = 0.94} = {}, frame, aspect) {
  const fw = frame.width, angle = orient === 'hand' ? frame.roll : 0, c = Math.cos(angle), s = Math.sin(angle);
  const h = scale * fw, w = h * aspect;
  const dx = offset.x * fw, dy = offset.y * fw - (baseAt - 0.5) * h;     // move the centre up so the base lands on the anchor
  return {cx: frame.centre[0] + c * dx - s * dy, cy: frame.centre[1] + s * dx + c * dy, halfW: w / 2, halfH: h / 2, cos: c, sin: s};
}
