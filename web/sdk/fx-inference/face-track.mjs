// Head tracking maths for head-locked props (new fx-sdk file, not PixelLab code).
// Reused from the COD-5 head-locked props benchmark (props-proposal/scratch/_src): the BlazeFace decode, the
// detector -> 1.5x square crop, the 32 pose landmarks and the Gauss-Newton solvePnP with a numeric Jacobian (lib.rs),
// ported to JS so the CPU face worker needs no second wasm. One change from COD-5, listed: the camera frame is
// OpenCV's (x right, y down, z forward) and the solve starts from a frontal face (rotation pi about x), because
// COD-5's v = f*(-y)/z projection with an identity start is a mirrored frame (it converges to the nose pointing away).
// Pure functions only: the worker (pulsefx-video/face-worker.js) runs the models with tract and calls these.

/** Landmarks used for the pose solve (COD-5 POSE_INDEX). */
export const POSE_INDEX = Object.freeze([1, 4, 6, 10, 33, 58, 61, 94, 132, 133, 136, 148, 152, 159, 168, 172, 195, 197, 199, 234, 263, 291, 323, 361, 362, 365, 377, 386, 389, 397, 454, 5]);
/** Named landmark anchors (MediaPipe face-mesh indices). */
export const LANDMARK = Object.freeze({noseTip: 1, noseBridge: 168, foreheadTop: 10, chin: 152, rightEyeOuter: 33, leftEyeOuter: 263, rightCheek: 234, leftCheek: 454});
export const DETECTOR_SIZE = 128;
export const LANDMARKER_SIZE = 256;
export const DETECTOR_SCORE = 0.5;
/** Landmarker presence below this (after sigmoid) counts as "no face": the detector runs again. Assumption, not tuned. */
export const PRESENCE_MIN = 0.5;

/** BlazeFace short-range SSD anchors (MediaPipe face_detection_short_range: 128x128, strides 8,16,16,16, offset 0.5,
 *  fixed anchor size): 16x16x2 + 8x8x6 = 896 centres, xy interleaved, normalised. */
export function blazeAnchors() {
  const out = new Float32Array(896 * 2);
  let k = 0;
  for (const [grid, per] of [[16, 2], [8, 6]]) {
    for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) for (let a = 0; a < per; a++) {
      out[k++] = (x + 0.5) / grid; out[k++] = (y + 0.5) / grid;
    }
  }
  return out;
}

/** RGBA bytes -> NHWC float32 written straight into `out` (e.g. the tract input view in wasm memory: no 786 KB temporary and
 *  no second copy). norm 'blaze' maps to [-1, 1], 'mesh' to [0, 1] (COD-5 tensorFromImageData). */
export function rgbaToTensorInto(out, data, width, height, norm) {
  const n = width * height, k = 1 / 255;
  if (norm === 'blaze') {
    const k2 = 2 / 255;
    for (let i = 0, j = 0, o = 0; i < n; i++, j += 4, o += 3) { out[o] = data[j] * k2 - 1; out[o + 1] = data[j + 1] * k2 - 1; out[o + 2] = data[j + 2] * k2 - 1; }
  } else {
    for (let i = 0, j = 0, o = 0; i < n; i++, j += 4, o += 3) { out[o] = data[j] * k; out[o + 1] = data[j + 1] * k; out[o + 2] = data[j + 2] * k; }
  }
  return out;
}

/** RGBA bytes -> a new NHWC float32 array (see rgbaToTensorInto). */
export function rgbaToTensor(data, width, height, norm) {
  return rgbaToTensorInto(new Float32Array(width * height * 3), data, width, height, norm);
}

/** Letterbox of a width x height image into a size x size square (centred, black bars). */
export function letterbox(width, height, size = DETECTOR_SIZE) {
  const scale = size / Math.max(width, height);
  return {scale, padX: (size - width * scale) / 2, padY: (size - height * scale) / 2, size, dw: width * scale, dh: height * scale};
}

export const sigmoid = x => 1 / (1 + Math.exp(-Math.max(-100, Math.min(100, x))));

/** Best detection above `threshold` (COD-5 decodeBest): {score, cx, cy, w, h} in letterbox-normalised units, or null. */
export function decodeBest(regressors, scores, anchors, threshold = DETECTOR_SCORE) {
  let best = null;
  for (let i = 0; i < 896; i++) {
    const s = sigmoid(scores[i]);
    if (s < threshold || (best && s <= best.score)) continue;
    const o = i * 16;
    best = {score: s, cx: regressors[o] / 128 + anchors[i * 2], cy: regressors[o + 1] / 128 + anchors[i * 2 + 1], w: regressors[o + 2] / 128, h: regressors[o + 3] / 128};
  }
  return best;
}

/** Detection (letterbox-normalised) -> square crop in image pixels, side 1.5x the box (COD-5 faceCrop). */
export function cropFromDetection(det, lb) {
  const toImg = (nx, ny) => [(nx * lb.size - lb.padX) / lb.scale, (ny * lb.size - lb.padY) / lb.scale];
  const [cx, cy] = toImg(det.cx, det.cy);
  const [x0, y0] = toImg(det.cx - det.w / 2, det.cy - det.h / 2);
  const [x1, y1] = toImg(det.cx + det.w / 2, det.cy + det.h / 2);
  const side = Math.max(32, Math.max(x1 - x0, y1 - y0) * 1.5);
  return {x: cx - side / 2, y: cy - side / 2, size: side, from: 'detector', score: det.score};
}

/** Next crop from the previous landmarks (image px, xyz interleaved): the landmark box, squared, 1.5x. Assumption: the
 *  same 1.5 factor as the detector crop; MediaPipe also rotates the crop by the eye roll, which this does not. */
export function cropFromLandmarks(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < 468; i++) {
    const x = points[i * 3], y = points[i * 3 + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const side = Math.max(32, Math.max(x1 - x0, y1 - y0) * 1.5);
  return {x: (x0 + x1) / 2 - side / 2, y: (y0 + y1) / 2 - side / 2, size: side, from: 'landmarks'};
}

/** Landmarker output (478 x xyz in 256-px crop units) -> image pixels; z is scaled like x. */
export function landmarksToImage(raw, crop, size = LANDMARKER_SIZE) {
  const n = Math.floor(raw.length / 3), out = new Float32Array(n * 3), k = crop.size / size;
  for (let i = 0; i < n; i++) {
    out[i * 3] = crop.x + raw[i * 3] * k;
    out[i * 3 + 1] = crop.y + raw[i * 3 + 1] * k;
    out[i * 3 + 2] = raw[i * 3 + 2] * k;
  }
  return out;
}

/** Wavefront OBJ (canonical_face_model.obj) -> {vertices: Float32Array xyz (cm), triangles: Uint16Array, uvs: Float32Array uv
 *  per vertex}. The obj indexes `vt` separately from `v` ("f v/vt"); uvs maps each vertex to its texture coordinate through the
 *  faces (clown batch: the face paint's UV texture). uvs is empty when the file has no `vt`. */
export function parseObj(text) {
  const v = [], f = [], vt = [], pairs = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) { const [, x, y, z] = line.trim().split(/\s+/); v.push(+x, +y, +z); }
    else if (line.startsWith('vt ')) { const [, a, b] = line.trim().split(/\s+/); vt.push(+a, +b); }
    else if (line.startsWith('f ')) for (const t of line.trim().split(/\s+/).slice(1)) {
      const [vi, ti] = t.split('/'); f.push(Number.parseInt(vi, 10) - 1);
      if (ti) pairs.push(Number.parseInt(vi, 10) - 1, Number.parseInt(ti, 10) - 1);
    }
  }
  const uvs = new Float32Array(vt.length && pairs.length ? (v.length / 3) * 2 : 0);
  for (let i = 0; uvs.length && i < pairs.length; i += 2) { uvs[pairs[i] * 2] = vt[pairs[i + 1] * 2]; uvs[pairs[i] * 2 + 1] = vt[pairs[i + 1] * 2 + 1]; }
  return {vertices: new Float32Array(v), triangles: new Uint16Array(f), uvs};
}

export function rodrigues(r) {
  const theta = Math.hypot(r[0], r[1], r[2]);
  if (theta < 1e-12) return [1, -r[2], r[1], r[2], 1, -r[0], -r[1], r[0], 1];
  const x = r[0] / theta, y = r[1] / theta, z = r[2] / theta, s = Math.sin(theta), c = Math.cos(theta), cc = 1 - c;
  return [c + x * x * cc, x * y * cc - z * s, x * z * cc + y * s, y * x * cc + z * s, c + y * y * cc, y * z * cc - x * s, z * x * cc - y * s, z * y * cc + x * s, c + z * z * cc];
}

function residual(p, points, obs, focal, cx, cy, out) {
  const R = rodrigues(p);
  const n = points.length / 3;
  for (let i = 0; i < n; i++) {
    const xw = points[i * 3], yw = points[i * 3 + 1], zw = points[i * 3 + 2];
    const x = R[0] * xw + R[1] * yw + R[2] * zw + p[3];
    const y = R[3] * xw + R[4] * yw + R[5] * zw + p[4];
    let z = R[6] * xw + R[7] * yw + R[8] * zw + p[5];
    if (Math.abs(z) < 1e-6) z = 1e-6;
    out[i * 2] = focal * x / z + cx - obs[i * 2];
    out[i * 2 + 1] = focal * y / z + cy - obs[i * 2 + 1];
  }
  return out;
}

function solve6(a) {
  for (let col = 0; col < 6; col++) {
    let pivot = col;
    for (let row = col + 1; row < 6; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const div = a[col][col];
    for (let k = col; k < 7; k++) a[col][k] /= div;
    for (let row = 0; row < 6; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let k = col; k < 7; k++) a[row][k] -= factor * a[col][k];
    }
  }
  return a.map(r => r[6]);
}

/** Frontal start: rotation pi about x (canonical y up / z toward camera -> camera y down / z forward), 60 cm away. */
export const FRONTAL_POSE = Object.freeze([Math.PI, 0, 0, 0, 0, 60]);

/** Gauss-Newton solvePnP with a numeric Jacobian (COD-5 lib.rs solve_pnp, same eps and update).
 *  points: canonical cm xyz..., obs: image px uv..., camera: OpenCV (u = f x/z + cx, v = f y/z + cy).
 *  Returns [rx, ry, rz, tx, ty, tz] (Rodrigues vector, cm) and the RMS reprojection error in px. */
export function solvePnP(points, obs, focal, cx, cy, {start = FRONTAL_POSE, iterations = 8} = {}) {
  const n = points.length / 3, eps = 1e-4;
  const p = [...start];
  const r = new Float64Array(n * 2), rp = new Float64Array(n * 2), jac = new Float64Array(n * 2 * 6);
  for (let it = 0; it < iterations; it++) {
    residual(p, points, obs, focal, cx, cy, r);
    for (let k = 0; k < 6; k++) {
      const pp = [...p]; pp[k] += eps;
      residual(pp, points, obs, focal, cx, cy, rp);
      for (let i = 0; i < r.length; i++) jac[i * 6 + k] = (rp[i] - r[i]) / eps;
    }
    const a = Array.from({length: 6}, () => new Array(7).fill(0));
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 6; col++) { let s = 0; for (let i = 0; i < r.length; i++) s += jac[i * 6 + row] * jac[i * 6 + col]; a[row][col] = s; }
      let s = 0; for (let i = 0; i < r.length; i++) s += jac[i * 6 + row] * r[i]; a[row][6] = s;
    }
    const dp = solve6(a);
    if (!dp) break;
    for (let k = 0; k < 6; k++) p[k] -= dp[k];
  }
  residual(p, points, obs, focal, cx, cy, r);
  let e = 0; for (let i = 0; i < r.length; i++) e += r[i] * r[i];
  return {pose: p, rmsPx: Math.sqrt(e / n)};
}

/** Canonical xyz of the pose landmarks, from the parsed canonical mesh. */
export function posePoints(vertices) {
  const out = new Float32Array(POSE_INDEX.length * 3);
  POSE_INDEX.forEach((li, k) => { out[k * 3] = vertices[li * 3]; out[k * 3 + 1] = vertices[li * 3 + 1]; out[k * 3 + 2] = vertices[li * 3 + 2]; });
  return out;
}
export function poseObservations(points) {
  const out = new Float32Array(POSE_INDEX.length * 2);
  POSE_INDEX.forEach((li, k) => { out[k * 2] = points[li * 3]; out[k * 2 + 1] = points[li * 3 + 1]; });
  return out;
}

/** Landmark sets behind each anchor name; an anchor is the mean of its landmarks (so it follows the real features under
 *  pitch and yaw, unlike a fixed offset from one point). 10 forehead top, 33/133/263/362 eye corners (blink-stable),
 *  1 nose tip, 2 nose base (subnasale), 0 upper-lip top, 152 chin. Shared with pulsefx-compositor/props.mjs. */
export const ANCHOR_LANDMARKS = Object.freeze({forehead: [10], eyes: [33, 133, 263, 362], nose: [1], lip: [2, 0], chin: [152]});
export const ANCHOR_NAMES = Object.freeze(Object.keys(ANCHOR_LANDMARKS));
const meanOf = (points, ids, dims = 2) => { const out = new Array(dims).fill(0); for (const i of ids) for (let d = 0; d < dims; d++) out[d] += points[i * 3 + d] / ids.length; return out; };
export const anchorPoint = (points, name) => meanOf(points, ANCHOR_LANDMARKS[name]);

/** 2D head frame from image-space landmarks, for stickers: anchor points, roll (eye line) and size references (outer eye
 *  corners 33-263, cheeks 234-454), all in image px. */
export function headFrame(points) {
  const P = i => [points[i * 3], points[i * 3 + 1]];
  const re = P(LANDMARK.rightEyeOuter), le = P(LANDMARK.leftEyeOuter);
  const rc = P(LANDMARK.rightCheek), lc = P(LANDMARK.leftCheek);
  const eyeSpan = Math.hypot(le[0] - re[0], le[1] - re[1]);
  return {
    roll: Math.atan2(le[1] - re[1], le[0] - re[0]),
    eyeSpan,
    faceWidth: Math.hypot(lc[0] - rc[0], lc[1] - rc[1]),
    anchors: Object.fromEntries(ANCHOR_NAMES.map(name => [name, anchorPoint(points, name)])),
  };
}

/** One Euro filter (Casiez et al. 2012), per scalar. Defaults are assumptions (not tuned on a real camera). */
export class OneEuro {
  constructor({minCutoff = 1.0, beta = 0.05, dCutoff = 1.0} = {}) { Object.assign(this, {minCutoff, beta, dCutoff}); this.x = null; this.dx = 0; this.t = null; }
  static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  reset() { this.x = null; this.dx = 0; this.t = null; }
  filter(value, tMs) {
    if (this.x === null || !(tMs > this.t)) { this.x = value; this.t = tMs; this.dx = 0; return value; }
    const dt = (tMs - this.t) / 1000; this.t = tMs;
    const dx = (value - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
}

/** Filters a fixed-length vector; angles listed in `angular` are unwrapped before filtering. */
export class VectorFilter {
  constructor(length, opts = {}, angular = []) { this.f = Array.from({length}, () => new OneEuro(opts)); this.angular = new Set(angular); }
  reset() { this.f.forEach(f => f.reset()); }
  filter(values, tMs) {
    return values.map((v, i) => {
      const f = this.f[i];
      if (this.angular.has(i) && f.x !== null) { while (v - f.x > Math.PI) v -= 2 * Math.PI; while (v - f.x < -Math.PI) v += 2 * Math.PI; }
      return f.filter(v, tMs);
    });
  }
}

/** Unit quaternion [w, x, y, z] of a row-major 3x3 rotation, so a pose can be filtered without the Rodrigues pi wrap. */
export function rotationToQuat(R) {
  const t = R[0] + R[4] + R[8];
  let w, x, y, z;
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; w = s / 4; x = (R[7] - R[5]) / s; y = (R[2] - R[6]) / s; z = (R[3] - R[1]) / s; }
  else if (R[0] > R[4] && R[0] > R[8]) { const s = Math.sqrt(1 + R[0] - R[4] - R[8]) * 2; w = (R[7] - R[5]) / s; x = s / 4; y = (R[1] + R[3]) / s; z = (R[2] + R[6]) / s; }
  else if (R[4] > R[8]) { const s = Math.sqrt(1 + R[4] - R[0] - R[8]) * 2; w = (R[2] - R[6]) / s; x = (R[1] + R[3]) / s; y = s / 4; z = (R[5] + R[7]) / s; }
  else { const s = Math.sqrt(1 + R[8] - R[0] - R[4]) * 2; w = (R[3] - R[1]) / s; x = (R[2] + R[6]) / s; y = (R[5] + R[7]) / s; z = s / 4; }
  return [w, x, y, z];
}
export function quatToRotation([w, x, y, z]) {
  const n = Math.hypot(w, x, y, z) || 1; w /= n; x /= n; y /= n; z /= n;
  return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
}

/** Angle (rad) of the rotation taking 3x3 row-major matrix A to B. Used for the head's angular speed. */
export function rotationAngleBetween(A, B) {
  let tr = 0; for (let i = 0; i < 9; i++) tr += A[i] * B[i];   // trace(A^T B)
  return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2)));
}
