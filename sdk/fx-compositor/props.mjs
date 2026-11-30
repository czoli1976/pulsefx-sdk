// Head-locked props: options, built-in catalogue and placement maths (props-proposal/PROPOSAL.md section 3).
// New fx-sdk file (not PixelLab code). Pure: shared by the SDK wrapper (validation, source -> output mapping) and the
// prop pass (fx-compositor/prop-pass.mjs, placement), and unit-tested in Node.

export const PROP_TYPES = Object.freeze(['sticker', 'mesh']);
export const PROP_ANCHORS = Object.freeze(['forehead', 'eyes', 'nose', 'lip', 'chin']);
export const PROP_BLENDS = Object.freeze(['alpha']);            // multiply / soft-light: not built yet
export const PROP_OCCLUSION = Object.freeze(['none']);         // 'behind' (hidden by the person): not built yet
export const MAX_PROPS = 8;                                     // increment cap (proposal: 4 mesh + 64 stickers; one draw per prop here)
export const MAX_STICKER_SIDE = 1024;
// Face props batch (29 Nov 2026): sprite-sheet stickers (`animation`) and the procedural flame (`render: 'flame'`, WGSL shader
// fx-compositor/shaders/flame.wgsl drawn by flame-pass.mjs; the sticker's sprite sheet is the fallback when the shader cannot be built).
export const PROP_RENDERS = Object.freeze(['image', 'flame']);
// Flame defaults. intensity/heat/embers/seed: the neon-abstract pack's shader uniforms. loopSeconds 8: the live loop (the pack's 2 s
// is the baked sheet's loop). baseAt / height place the shader flame inside the sticker's rectangle so it matches the sheet
// fallback: the sheet cell's flame base row is at 0.975 of its height and the flame is 0.5624 of the cell tall (pack: palm sheet
// scale 5.69 vs shader height 3.2 palm widths = 0.5624). Measured from the pack's bake parameters, not tuned on a camera.
export const FLAME_DEFAULTS = Object.freeze({intensity: 1, heat: 1, embers: 24, loopSeconds: 8, seed: 7, baseAt: 0.975, height: 0.5624});
// Audio flame batch (29 Nov 2026): `audioReactive` on a flame prop. The live level (0..1, smoothed on the main thread by
// fx-core/audio-level.mjs from the processed audio) is multiplied by `sensitivity`, clamped to 0..1 and then drives:
// flame height (x 1 + height*L; width x 1 + 0.4*height*L), brightness (x 1 + brightness*L; glow x 1 + 2*brightness*L), core brightness/width (x 1 + core*L), ember count
// (x 1 + embers*L, at most 48) and, for the sprite-sheet fallback, size (x 1 + sheetScale*L, base fixed) and playback rate
// (x 1 + sheetRate*L). At level 0 the flame is exactly the idle loop. attackMs / releaseMs / floorDb / ceilDb are the
// follower's settings (applied where the level is measured, fx.followAudioLevel). Gains are design choices, not measurements.
export const AUDIO_REACTIVE_DEFAULTS = Object.freeze({enabled: false, sensitivity: 1, height: 0.45, brightness: 0.5, core: 0.8, embers: 1, sheetScale: 0.35, sheetRate: 1,
  attackMs: 40, releaseMs: 350, floorDb: -50, ceilDb: -12});
export const MAX_REACTIVE_EMBERS = 48;

// Placement defaults (props-fix, 28 Nov 2026). Each anchor is the mean of named face-mesh landmarks (ANCHOR_LANDMARK), so a
// default is "this part of the art sits on that part of the face", not a nudge from one point. They were derived from the
// MediaPipe landmark geometry measured on the box (fx-inference/face-track.mjs ANCHOR_LANDMARKS) and the art's own alpha
// bounds, not tuned on a real webcam: the first live test needed the moustache and the crown moved by hand.
//  * moustache: art centre between the nose base (landmark 2) and the upper-lip top (0); width 0.42 face widths = ~1.15 x the
//    mouth width (measured mouth corners are ~0.35 face widths apart).
//  * star-glasses: the two stars sit on the eye centres (eye-corner mean; measured eye centres ~0.44 face widths apart, the
//    art's star centres are 0.438 of its width apart, so scale 1.0).
//  * crown (3D): the rim wraps the head: ring centred at canonical z -3 cm (face front at forehead z 4.5, ring radius ~7.5 cm),
//    its base at the forehead top (landmark 10). The first version floated 1.2-2.6 cm above and 3.5 cm in front of that.
//  * glasses (3D): lens centre on the eye-corner mean height, frame ~2 cm in front of the nose bridge (as before).
// Sticker offset / scale are in face widths (see headFrame faceWidth), head-local (rotate with the roll).
// Mesh offset is in canonical-face centimetres; scale multiplies the glb's metres -> cm (x100).
export const BUILTIN_PROPS = Object.freeze({
  'party-hat': Object.freeze({type: 'sticker', src: 'public/props/stickers/party-hat.png', anchor: 'forehead', offset: Object.freeze({x: 0, y: -0.55}), scale: 0.75, label: 'Party hat (2D sticker)'}),
  'star-glasses': Object.freeze({type: 'sticker', src: 'public/props/stickers/star-glasses.png', anchor: 'eyes', offset: Object.freeze({x: 0, y: -0.01}), scale: 1.0, label: 'Star glasses (2D sticker)'}),
  moustache: Object.freeze({type: 'sticker', src: 'public/props/stickers/moustache.png', anchor: 'lip', offset: Object.freeze({x: 0, y: 0.01}), scale: 0.42, label: 'Moustache (2D sticker)'}),
  crown: Object.freeze({type: 'mesh', src: 'public/props/crown.glb', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0.3, z: -7.5}), scale: 1.3, tilt: -0.1, label: 'Crown (3D, crown.glb)'}),
  glasses: Object.freeze({type: 'mesh', src: 'public/props/glasses.glb', anchor: 'eyes', offset: Object.freeze({x: 0, y: 0.1, z: 2.4}), scale: 1.0, tilt: 0, label: 'Glasses (3D, glasses.glb)'}),
});

export const PROP_DEFAULTS = Object.freeze({type: 'sticker', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1, tilt: 0, rotate: 'roll', opacity: 1, blend: 'alpha', occludeByMask: 'none', order: 0, enabled: true, render: 'image', animation: null, flame: null, audioReactive: null});

const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
/** Sprite-sheet animation: {cols, rows, frames (default cols x rows), fps, loop (default true)} or null (a still image). */
export function normaliseAnimation(a) {
  if (a === null || a === undefined || a === false) return null;
  if (typeof a !== 'object') throw new TypeError('prop animation must be an object {cols, rows, frames, fps} or null');
  const o = {loop: true, ...a};
  if (!isInt(o.cols, 1, 64) || !isInt(o.rows, 1, 64)) throw new RangeError('prop animation needs integer cols and rows (1-64)');
  if (o.frames === undefined) o.frames = o.cols * o.rows;
  if (!isInt(o.frames, 1, o.cols * o.rows)) throw new RangeError(`prop animation frames must be 1..${o.cols * o.rows} (cols x rows)`);
  if (typeof o.fps !== 'number' || !(o.fps > 0 && o.fps <= 120)) throw new RangeError('prop animation fps must be a number in (0, 120]');
  return Object.freeze({cols: o.cols, rows: o.rows, frames: o.frames, fps: o.fps, loop: Boolean(o.loop)});
}
/** Frame index of an animation at `seconds` (loop: wraps; otherwise holds the last frame). */
export function animationFrame(a, seconds) {
  if (!a) return 0;
  const f = Math.floor(Math.max(0, seconds) * a.fps);
  return a.loop ? f % a.frames : Math.min(f, a.frames - 1);
}
function normaliseFlame(f, previous) {
  if (f !== undefined && f !== null && typeof f !== 'object') throw new TypeError('prop flame must be an object');
  const o = {...FLAME_DEFAULTS, ...(previous ?? {}), ...(f ?? {})};
  if (!(o.intensity >= 0 && o.intensity <= 3)) throw new RangeError('prop flame.intensity must be a number from 0 to 3');
  if (!(o.heat >= 0 && o.heat <= 3)) throw new RangeError('prop flame.heat must be a number from 0 to 3');
  if (!isInt(o.embers, 0, 32)) throw new RangeError('prop flame.embers must be an integer from 0 to 32');
  if (!(o.loopSeconds > 0 && o.loopSeconds <= 600)) throw new RangeError('prop flame.loopSeconds must be in (0, 600]');
  if (!Number.isInteger(o.seed)) throw new RangeError('prop flame.seed must be an integer');
  if (!(o.baseAt >= 0 && o.baseAt <= 1) || !(o.height > 0 && o.height <= 1)) throw new RangeError('prop flame.baseAt must be 0..1 and flame.height in (0, 1]');
  return Object.freeze({intensity: o.intensity, heat: o.heat, embers: o.embers, loopSeconds: o.loopSeconds, seed: o.seed, baseAt: o.baseAt, height: o.height});
}

function normaliseAudioReactive(a, previous) {
  if (a === true || a === false) a = {enabled: a};
  if (a !== undefined && a !== null && typeof a !== 'object') throw new TypeError('prop audioReactive must be an object, true or false');
  const o = {...AUDIO_REACTIVE_DEFAULTS, ...(previous ?? {}), ...(a ?? {})};
  const inRange = (k, lo, hi) => { if (typeof o[k] !== 'number' || !(o[k] >= lo && o[k] <= hi)) throw new RangeError(`prop audioReactive.${k} must be a number from ${lo} to ${hi}`); };
  inRange('sensitivity', 0, 8);
  for (const k of ['height', 'brightness', 'core', 'embers', 'sheetScale', 'sheetRate']) inRange(k, 0, 4);
  if (!(o.attackMs > 0 && o.attackMs <= 5000) || !(o.releaseMs > 0 && o.releaseMs <= 20000)) throw new RangeError('prop audioReactive.attackMs / releaseMs must be positive (ms)');
  if (!Number.isFinite(o.floorDb) || !Number.isFinite(o.ceilDb) || !(o.ceilDb > o.floorDb)) throw new RangeError('prop audioReactive needs floorDb < ceilDb (dBFS)');
  const out = {}; for (const k of Object.keys(AUDIO_REACTIVE_DEFAULTS)) out[k] = o[k];
  out.enabled = Boolean(o.enabled);
  return Object.freeze(out);
}

/** The level a prop reacts to: 0 unless its audioReactive is enabled; otherwise clamp(level x sensitivity, 0, 1). */
export function reactiveLevel(audioReactive, level) {
  if (!audioReactive?.enabled || !(level > 0)) return 0;
  return Math.min(1, Math.max(0, level * audioReactive.sensitivity));
}

/** Merge and check one prop's options; throws TypeError / RangeError with a clear message. Built-in ids fill the defaults. */
export function normaliseProp(next = {}, previous) {
  if (next === null || typeof next !== 'object') throw new TypeError('setProp needs an options object');
  const id = next.id ?? previous?.id;
  if (typeof id !== 'string' || !id) throw new TypeError('setProp needs an id (string)');
  const builtin = BUILTIN_PROPS[id];
  const o = {...PROP_DEFAULTS, ...(builtin ?? {}), ...(previous ?? {}), id};
  for (const key of ['type', 'anchor', 'offset', 'scale', 'tilt', 'rotate', 'opacity', 'blend', 'occludeByMask', 'order', 'enabled', 'render']) if (next[key] !== undefined) o[key] = next[key];
  if (next.animation !== undefined) o.animation = normaliseAnimation(next.animation);
  if (!PROP_RENDERS.includes(o.render)) throw new RangeError(`prop render must be one of ${PROP_RENDERS.join(', ')}`);
  if (o.render === 'flame' && o.type !== 'sticker') throw new RangeError("render 'flame' needs type 'sticker' (its sprite sheet is the fallback)");
  if (o.animation && o.type !== 'sticker') throw new RangeError('prop animation is for stickers (sprite sheets)');
  o.flame = o.render === 'flame' ? normaliseFlame(next.flame, previous?.flame) : null;
  if (next.audioReactive !== undefined && next.audioReactive !== null && o.render !== 'flame') throw new RangeError("prop audioReactive is for render 'flame' props");
  o.audioReactive = o.render === 'flame' && (next.audioReactive || previous?.audioReactive) ? normaliseAudioReactive(next.audioReactive, previous?.audioReactive) : null;
  if (!PROP_TYPES.includes(o.type)) throw new RangeError(`prop type must be one of ${PROP_TYPES.join(', ')}`);
  if (!PROP_ANCHORS.includes(o.anchor)) throw new RangeError(`prop anchor must be one of ${PROP_ANCHORS.join(', ')}`);
  if (!PROP_BLENDS.includes(o.blend)) throw new RangeError(`prop blend "${o.blend}" is not built yet (only ${PROP_BLENDS.join(', ')})`);
  if (!PROP_OCCLUSION.includes(o.occludeByMask)) throw new RangeError(`occludeByMask "${o.occludeByMask}" is not built yet (only ${PROP_OCCLUSION.join(', ')})`);
  if (!(o.rotate === 'roll' || o.rotate === 0)) throw new RangeError("prop rotate must be 'roll' or 0");
  if (typeof o.opacity !== 'number' || !(o.opacity >= 0 && o.opacity <= 1)) throw new RangeError('prop opacity must be a number from 0 to 1');
  if (typeof o.scale !== 'number' || !(o.scale > 0 && o.scale <= 10)) throw new RangeError('prop scale must be a number in (0, 10]');
  if (typeof o.tilt !== 'number' || !Number.isFinite(o.tilt)) throw new RangeError('prop tilt must be a number (radians)');
  const off = {x: 0, y: 0, z: 0, ...(o.offset ?? {})};
  if (![off.x, off.y, off.z].every(Number.isFinite)) throw new RangeError('prop offset needs finite {x, y[, z]}');
  if (!Number.isFinite(o.order)) throw new RangeError('prop order must be a number');
  return Object.freeze({...o, offset: Object.freeze(off), enabled: Boolean(o.enabled)});
}

/** One entry of a prop pack's props.json (schema fx-props/1, e.g. public/props/packs/neon-abstract) -> setProp options, on
 *  the entry's face anchor (top-level anchor/offset/scale/tilt). An `animation` block with a sheet makes the sticker its sprite
 *  sheet; `render: 'shader'` with a `shader` block becomes the procedural flame (render 'flame', sheet fallback). `base` is the
 *  pack folder URL ending in '/'. Palm blocks are ignored (no hand tracking in the SDK). Throws like normaliseProp. */
export function packPropSpec(entry, base = '') {
  if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') throw new TypeError('packPropSpec needs a props.json entry');
  const a = entry.animation, sheet = Boolean(a?.sheet && a.cols && a.rows);
  const spec = {id: entry.id, type: entry.type, src: `${base}${sheet ? a.sheet : entry.file}`, anchor: entry.anchor, offset: entry.offset, scale: entry.scale,
    ...(entry.tilt !== undefined ? {tilt: entry.tilt} : {})};
  if (sheet) spec.animation = {cols: a.cols, rows: a.rows, frames: a.frames, fps: a.fps, loop: a.loop !== false};
  if (entry.render === 'shader' && entry.shader) {
    const u = entry.shader.uniforms ?? {}, num = k => (typeof u[k] === 'number' ? {[k]: u[k]} : {});
    spec.render = 'flame';
    spec.flame = {...num('intensity'), ...num('heat'), ...num('seed'), ...(typeof u.liveLoopSeconds === 'number' ? {loopSeconds: u.liveLoopSeconds} : {}),
      ...(Number.isInteger(entry.particles?.count) ? {embers: entry.particles.count} : {})};
    const ar = entry.audioReactive;
    if (ar && typeof ar === 'object') {
      const pick = {}; for (const k of Object.keys(AUDIO_REACTIVE_DEFAULTS)) if (ar[k] !== undefined) pick[k] = ar[k];
      spec.audioReactive = pick;
    }
  }
  normaliseProp(spec);
  return spec;
}

/** PixelLab worker.js 'frame' maps any input to the output canvas by centre crop ("cover"); the same mapping here. */
export function coverMap(srcW, srcH, outW, outH) {
  const s = Math.max(outW / srcW, outH / srcH);
  return {scale: s, x0: (srcW - outW / s) / 2, y0: (srcH - outH / s) / 2};
}

/** Head result from the face worker (pixels of the face image, faceW x faceH, same aspect as the video) -> output pixels. */
export function mapHeadToOutput(head, {faceW, faceH, videoW, videoH, outW, outH}) {
  if (!head?.tracked) return {tracked: false};
  const c = coverMap(videoW, videoH, outW, outH);
  const kx = videoW / faceW, ky = videoH / faceH;
  const X = u => (u * kx - c.x0) * c.scale, Y = v => (v * ky - c.y0) * c.scale;
  const a = c.scale * kx;
  const anchors = Object.fromEntries(Object.entries(head.frame.anchors).map(([k, [u, v]]) => [k, [X(u), Y(v)]]));
  return {
    tracked: true,
    frame: {anchors, roll: head.frame.roll, faceWidth: head.frame.faceWidth * a, eyeSpan: head.frame.eyeSpan * a},
    pose: head.pose ? {R: head.pose.R, t: head.pose.t} : null,
    camera: head.camera ? {focal: head.camera.focal * a, cx: X(head.camera.cx), cy: Y(head.camera.cy)} : null,
    width: outW, height: outH,
  };
}

/** Debug view of one face result in output pixels: all landmarks (xy interleaved), their box, and the square crop the
 *  landmarker read. Same mapping as mapHeadToOutput. null when the face is not tracked or has no landmarks. */
export function mapLandmarksToOutput(head, {faceW, faceH, videoW, videoH, outW, outH}) {
  if (!head?.tracked || !head.landmarks) return null;
  const c = coverMap(videoW, videoH, outW, outH), kx = videoW / faceW, ky = videoH / faceH;
  const n = Math.floor(head.landmarks.length / 3), xy = new Float32Array(n * 2);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = (head.landmarks[i * 3] * kx - c.x0) * c.scale, y = (head.landmarks[i * 3 + 1] * ky - c.y0) * c.scale;
    xy[i * 2] = x; xy[i * 2 + 1] = y;
    if (i < 468) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const k = head.crop, crop = k ? [(k.x * kx - c.x0) * c.scale, (k.y * ky - c.y0) * c.scale, k.size * kx * c.scale] : null;
  return {landmarks: xy, box: [x0, y0, x1, y1], crop, width: outW, height: outH};
}

/** Sticker rectangle in output pixels: centre, half sizes and rotation. The sticker's centre sits on the anchor plus the
 *  head-local offset (face widths); its width is `scale` face widths, height from the image aspect. */
export function stickerPlacement(prop, frame, aspect) {
  const fw = frame.faceWidth;
  const angle = prop.rotate === 'roll' ? frame.roll : 0;
  const c = Math.cos(angle), s = Math.sin(angle);
  const [ax, ay] = frame.anchors[prop.anchor];
  const dx = prop.offset.x * fw, dy = prop.offset.y * fw;
  const w = prop.scale * fw, h = w / aspect;
  return {cx: ax + c * dx - s * dy, cy: ay + s * dx + c * dy, halfW: w / 2, halfH: h / 2, cos: c, sin: s};
}

// ---- 4x4 column-major matrices (WGSL mat4x4<f32> layout) ----
export function mat4Mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; }
  return o;
}
/** Rigid transform from a row-major 3x3 R and t. */
export function mat4FromRt(R, t) {
  return new Float32Array([R[0], R[3], R[6], 0, R[1], R[4], R[7], 0, R[2], R[5], R[8], 0, t[0], t[1], t[2], 1]);
}
export function mat4TRS([tx, ty, tz], tiltX, scale) {
  const c = Math.cos(tiltX), s = Math.sin(tiltX);
  return new Float32Array([scale, 0, 0, 0, 0, c * scale, s * scale, 0, 0, -s * scale, c * scale, 0, tx, ty, tz, 1]);
}
/** OpenCV pinhole camera (u = f x/z + cx, v = f y/z + cy, z forward) -> WebGPU clip space (depth 0..1). */
export function projection(focal, cx, cy, width, height, near = 1, far = 1000) {
  const a = far / (far - near), b = -near * far / (far - near);
  return new Float32Array([
    2 * focal / width, 0, 0, 0,
    0, -2 * focal / height, 0, 0,
    2 * cx / width - 1, 1 - 2 * cy / height, a, 1,
    0, 0, b, 0,
  ]);
}
export function project(m, [x, y, z]) {
  const v = [0, 1, 2, 3].map(r => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
  return [v[0] / v[3], v[1] / v[3], v[2] / v[3]];
}

/** Model matrix (camera space) of a mesh prop: head pose x (canonical anchor + offset, tilt about x, glb metres -> cm x scale). */
export function meshModel(prop, pose, anchorCm) {
  const at = [anchorCm[0] + prop.offset.x, anchorCm[1] + prop.offset.y, anchorCm[2] + (prop.offset.z ?? 0)];
  return mat4Mul(mat4FromRt(pose.R, pose.t), mat4TRS(at, prop.tilt ?? 0, 100 * prop.scale));
}

/** Landmarks behind each anchor name (canonical mesh vertices for mesh props); an anchor is their mean. Kept equal to
 *  fx-inference/face-track.mjs ANCHOR_LANDMARKS (a test checks it). */
export const ANCHOR_LANDMARK = Object.freeze({forehead: Object.freeze([10]), eyes: Object.freeze([33, 133, 263, 362]), nose: Object.freeze([1]), lip: Object.freeze([2, 0]), chin: Object.freeze([152])});
export function canonicalAnchor(vertices, anchor) {
  const ids = ANCHOR_LANDMARK[anchor], out = [0, 0, 0];
  for (const i of ids) for (let d = 0; d < 3; d++) out[d] += vertices[i * 3 + d] / ids.length;
  return out;
}
