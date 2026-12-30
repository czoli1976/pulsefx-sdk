// Head-locked props: options, built-in catalogue and placement maths (props-proposal/PROPOSAL.md section 3).
// New fx-sdk file (not PixelLab code). Pure: shared by the SDK wrapper (validation, source -> output mapping) and the
// prop pass (pulsefx-compositor/prop-pass.mjs, placement), and unit-tested in Node.

export const PROP_TYPES = Object.freeze(['sticker', 'mesh', 'facepaint']);   // facepaint: one UV texture on the live landmark mesh (clown batch)
export const PROP_ANCHORS = Object.freeze(['forehead', 'eyes', 'nose', 'lip', 'chin']);
export const PROP_BLENDS = Object.freeze(['alpha', 'multiply']); // soft-light: not built yet. multiply: face paint and 3D mesh (not stickers, not fur)
// 'behind' (clown batch, 1 Dec 2026): a 3D prop is hidden where the person mask covers it, except inside a head ellipse
// (BEHIND_HEAD), so a wig stays on the head but goes behind shoulders and raised hands. 3D props only.
export const PROP_OCCLUSION = Object.freeze(['none', 'behind']);
export const MAX_PROPS = 8;                                     // increment cap (proposal: 4 mesh + 64 stickers; one draw per prop here)
export const MAX_STICKER_SIDE = 1024;
// Face props batch (29 Nov 2026): sprite-sheet stickers (`animation`) and the procedural flame (`render: 'flame'`, WGSL shader
// pulsefx-compositor/shaders/flame.wgsl drawn by flame-pass.mjs; the sticker's sprite sheet is the fallback when the shader cannot be built).
export const PROP_RENDERS = Object.freeze(['image', 'flame', 'fur']);   // fur: clown wig v2, shells (shaders/prop-fur.wgsl), mesh props only
/** Fur shells (render 'fur', mesh props): the glb's one surface is drawn `shells` times; curlCm = curl spacing, coilCm = how far
 *  a curl swings (helix radius) over `turns`, fibre = fibre width in the fuzzy curl edge (0..0.7). Assumed
 *  defaults, tuned by eye on the sample clip (1 Dec 2026). */
export const FUR_DEFAULTS = Object.freeze({shells: 18, curlCm: 1.2, coilCm: 0.22, turns: 1.4, fibre: 0.4, droop: 0.05, rim: 0.55, length: 1});
const FUR_RANGES = Object.freeze({shells: [2, 48], curlCm: [0.2, 5], coilCm: [0, 3], turns: [0, 8], fibre: [0.05, 0.7], droop: [0, 1], rim: [0, 2], length: [0.5, 2.5]});
export function normaliseFur(next, previous) {
  const o = {...FUR_DEFAULTS, ...(previous ?? {}), ...(next ?? {})};
  for (const [k, [lo, hi]] of Object.entries(FUR_RANGES)) if (typeof o[k] !== 'number' || !(o[k] >= lo && o[k] <= hi)) throw new RangeError(`prop fur.${k} must be a number from ${lo} to ${hi}`);
  if (!Number.isInteger(o.shells)) throw new RangeError('prop fur.shells must be a whole number');
  const out = {}; for (const k of Object.keys(FUR_DEFAULTS)) out[k] = o[k];
  return Object.freeze(out);
}
// Flame defaults. intensity/heat/embers/seed: the neon-abstract pack's shader uniforms. loopSeconds 8: the live loop (the pack's 2 s
// is the baked sheet's loop). baseAt / height place the shader flame inside the sticker's rectangle so it matches the sheet
// fallback: the sheet cell's flame base row is at 0.975 of its height and the flame is 0.5624 of the cell tall (pack: palm sheet
// scale 5.69 vs shader height 3.2 palm widths = 0.5624). Measured from the pack's bake parameters, not tuned on a camera.
export const FLAME_DEFAULTS = Object.freeze({intensity: 1, heat: 1, embers: 24, loopSeconds: 8, seed: 7, baseAt: 0.975, height: 0.5624});
// Audio flame batch (29 Nov 2026): `audioReactive` on a flame prop. The live level (0..1, smoothed on the main thread by
// pulsefx-core/audio-level.mjs from the processed audio) is multiplied by `sensitivity`, clamped to 0..1 and then drives:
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
  crown: Object.freeze({type: 'mesh', src: 'public/props/crown.glb', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0.3, z: -7.5}), scale: 1.3, tilt: -0.1, specular: 0.9, label: 'Crown (3D, crown.glb)'}),
  glasses: Object.freeze({type: 'mesh', src: 'public/props/glasses.glb', anchor: 'eyes', offset: Object.freeze({x: 0, y: 0.1, z: 2.4}), scale: 1.0, tilt: 0, label: 'Glasses (3D, glasses.glb)'}),
  // Clown batch (1 Dec 2026), assets from public/props/clown/src/make_clown_assets.py (original, CC0):
  //  * clown-face: one UV texture (white base, red smile, blue eye diamonds, magenta cheeks) on the canonical mesh UVs, drawn on
  //    the live landmarks every tracked frame, so the paint deforms with the face and the smile follows the mouth.
  //  * clown-nose: glossy red ball (2.0 cm radius) 1.1 cm in front of and 0.3 cm above the nose tip (landmark 1), lit, specular 1.1.
  //  * clown-wig (v2, 1 Dec 2026): rainbow curly afro drawn as fur shells (render 'fur'): one base surface around the skull
  //    (anchored at the forehead top, landmark 10; the hairline on the forehead, ears covered), curly strands cut in the shader;
  //    behind the person. v1 (718 sphere curls) read as balloons.
  'clown-face': Object.freeze({type: 'facepaint', src: 'public/props/clown/clown-face.png', anchor: 'nose', offset: Object.freeze({x: 0, y: 0}), scale: 1, opacity: 0.94, order: -10, label: 'Clown makeup (face paint on the landmark mesh)'}),
  'clown-nose': Object.freeze({type: 'mesh', src: 'public/props/clown/clown-nose.glb', anchor: 'nose', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1.0, tilt: 0, specular: 1.1, order: 2, label: 'Clown nose (3D, clown-nose.glb)'}),
  // sway: fur tips lag a head turn/tilt (props.mjs swayStep), then the spring returns them to rest. Design settings, not a camera tune.
  // length 1.35: strands 35% longer than the glb (design). The base surface stays on the head; only the outer shells sway.
  'clown-wig': Object.freeze({type: 'mesh', src: 'public/props/clown/clown-wig.glb?v=3', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1.0, tilt: 0, specular: 0.5, occludeByMask: 'behind', render: 'fur', order: 1, fur: Object.freeze({length: 1.35}), sway: Object.freeze({enabled: true}), label: 'Clown wig (3D curly fur, clown-wig.glb)'}),
  // Angine de Poitrine batch (1 Dec 2026), original fan props after the band's two stage costumes; assets from
  // public/props/angine/src/make_angine_assets.py (CC0). glb textures are embedded PNGs (glb.mjs `image`), parts named
  // 'occluder*' are depth-only.
  //  * White (Khn): dotted white face paint with gold $ eyes and gold lips (eye and mouth stay holes: the real eyes show);
  //    tall square hat widening to a flat top with a gold triangle, tilted forward (drawn over the person: most of it is above
  //    BEHIND_HEAD's ellipse, where 'behind' would let the real hair show through); long straight white dotted nose out of the face;
  //    yarn hair (v3 curtain of thin ochre strands): in front over the shoulders onto the chest, and at the back
  //    'behind' the person; each glb has a depth-only head. The strands use blend 'multiply' so they darken whatever is
  //    under them (the face, when they cross it) instead of sitting on as an opaque overlay. The white dotted mask stays
  //    alpha: multiply of white would leave the skin unchanged and the mask would disappear.
  //  * Black (Klek): rigid opaque hood (black, white dots) over the whole head and face, flaring over the shoulders, painted
  //    gold-trimmed slit at eye level and gold diamonds, gold tip; nothing of the real face shows. Droopy nose on a damped
  //    spring (`spring`), so it swings with head movement.
  'angine-white-face': Object.freeze({type: 'facepaint', src: 'public/props/angine/angine-white-face.png?v=7', anchor: 'nose', offset: Object.freeze({x: 0, y: 0}), scale: 1, opacity: 0.97, order: -10, label: 'Angine white: dotted mask, gold $ eyes and lips (face paint)'}),
  'angine-white-hat': Object.freeze({type: 'mesh', src: 'public/props/angine/angine-white-hat.glb?v=7', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1.0, tilt: 0.17, specular: 0.35, order: 3, label: 'Angine white: square hat with gold triangle (3D)'}),
  'angine-white-nose': Object.freeze({type: 'mesh', src: 'public/props/angine/angine-white-nose.glb?v=7', anchor: 'nose', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1.0, tilt: 0, specular: 0.4, order: 2, label: 'Angine white: long sideways nose (3D)'}),
  'angine-white-braids': Object.freeze({type: 'mesh', src: 'public/props/angine/angine-white-braids.glb?v=7', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1.0, tilt: 0, specular: 0.45, blend: 'multiply', order: 1, label: 'Angine white: yarn hair in front, over the shoulders (3D, multiply)'}),
  'angine-white-braids-back': Object.freeze({type: 'mesh', src: 'public/props/angine/angine-white-braids-back.glb?v=7', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1.0, tilt: 0, specular: 0.35, blend: 'multiply', occludeByMask: 'behind', order: 0, label: 'Angine white: yarn hair at the back, behind the shoulders (3D, multiply)'}),
  'angine-black-hood': Object.freeze({type: 'mesh', src: 'public/props/angine/angine-black-hood.glb?v=7', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1.0, tilt: 0, specular: 0.5, order: 1, label: 'Angine black: full dotted hood with painted slit (3D)'}),
  'angine-black-nose': Object.freeze({type: 'mesh', src: 'public/props/angine/angine-black-nose.glb?v=7', anchor: 'forehead', offset: Object.freeze({x: 0, y: 5.74, z: 3.1}), scale: 1.0, tilt: 0, specular: 0.9, order: 2, spring: Object.freeze({stiffness: 60, damping: 3.9, lengthCm: 9.5, maxDeg: 35}), label: 'Angine black: droopy nose on a spring (3D)'}),
});
/** The two Angine de Poitrine looks: each is a list of built-in prop ids switched on together. */
export const ANGINE_SETS = Object.freeze({
  'angine-white': Object.freeze(['angine-white-face', 'angine-white-braids-back', 'angine-white-braids', 'angine-white-nose', 'angine-white-hat']),
  'angine-black': Object.freeze(['angine-black-hood', 'angine-black-nose']),
});

/** The Clown prop of the test page: three built-in props, one per part (each can be switched on and off). */
export const CLOWN_PARTS = Object.freeze({makeup: 'clown-face', nose: 'clown-nose', hair: 'clown-wig'});

export const PROP_DEFAULTS = Object.freeze({type: 'sticker', anchor: 'forehead', offset: Object.freeze({x: 0, y: 0, z: 0}), scale: 1, tilt: 0, rotate: 'roll', opacity: 1, blend: 'alpha', occludeByMask: 'none', order: 0, enabled: true, render: 'image', animation: null, flame: null, audioReactive: null, specular: 0.25, fur: null, spring: null, sway: null});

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

// ---------- Angine batch (1 Dec 2026): a damped spring for dangling mesh props (the black droopy nose) ----------
/** spring: the glb origin is the pivot and the prop hangs along model -y for `lengthCm`; its tip is a damped point mass pulled
 *  toward the rigid tip (stiffness 1/s^2, damping 1/s) and kept at the length; the drawn prop is rotated about the pivot onto the
 *  simulated direction, at most `maxDeg` away from rigid. */
export const SPRING_DEFAULTS = Object.freeze({stiffness: 60, damping: 3.9, lengthCm: 8, maxDeg: 35});
export function normaliseSpring(next, previous) {
  if (next !== undefined && (next === null || typeof next !== 'object')) throw new TypeError('prop spring must be an object');
  const o = {...SPRING_DEFAULTS, ...(previous ?? {}), ...(next ?? {})};
  if (!(o.stiffness > 0 && o.stiffness <= 2000)) throw new RangeError('spring stiffness must be in (0, 2000]');
  if (!(o.damping >= 0 && o.damping <= 200)) throw new RangeError('spring damping must be in [0, 200]');
  if (!(o.lengthCm > 0 && o.lengthCm <= 100)) throw new RangeError('spring lengthCm must be in (0, 100]');
  if (!(o.maxDeg > 0 && o.maxDeg <= 90)) throw new RangeError('spring maxDeg must be in (0, 90]');
  return Object.freeze({stiffness: o.stiffness, damping: o.damping, lengthCm: o.lengthCm, maxDeg: o.maxDeg});
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = a => Math.hypot(a[0], a[1], a[2]);
const norm3 = a => { const l = len3(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** One spring step. state {tip, vel} (camera cm) or null; root / rigidTip camera cm; dt seconds. Returns the new state.
 *  Semi-implicit Euler in substeps of at most 1/120 s, dt clamped to 0.1 s; a gap over 0.25 s (or no state) resets to rigid.
 *  Gravity is not added: the rigid pose already hangs, the spring only lags and swings. */
export function springStep(state, root, rigidTip, dt, spring) {
  if (!state || !(dt > 0) || dt > 0.25 || !state.tip.every(Number.isFinite)) return {tip: [...rigidTip], vel: [0, 0, 0]};
  const L = len3(sub(rigidTip, root)) || spring.lengthCm;
  const n = Math.max(1, Math.ceil(Math.min(dt, 0.1) * 120)), h = Math.min(dt, 0.1) / n;
  let tip = [...state.tip], vel = [...state.vel];
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < 3; i++) { vel[i] += h * (spring.stiffness * (rigidTip[i] - tip[i]) - spring.damping * vel[i]); tip[i] += h * vel[i]; }
    const d = norm3(sub(tip, root)), want = norm3(sub(rigidTip, root));      // keep the length, and at most maxDeg from rigid
    let dir = d;
    const cos = Math.max(-1, Math.min(1, d[0] * want[0] + d[1] * want[1] + d[2] * want[2])), max = spring.maxDeg * Math.PI / 180;
    if (Math.acos(cos) > max) {
      const perp = norm3(sub(d, want.map(x => x * cos)));
      dir = want.map((x, i) => x * Math.cos(max) + perp[i] * Math.sin(max));
    }
    const nt = root.map((r, i) => r + dir[i] * L);
    const radial = norm3(sub(nt, root)); const vr = vel[0] * radial[0] + vel[1] * radial[1] + vel[2] * radial[2];
    vel = vel.map((v, i) => v - vr * radial[i]);                              // drop the velocity along the rod
    tip = nt;
  }
  return {tip, vel};
}
/** Rotation (column-major mat4) about `pivot` taking direction a onto direction b (camera space). */
export function rotateAbout(pivot, a, b) {
  const u = norm3(a), v = norm3(b);
  const c = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const k = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const s = len3(k);
  let R;
  if (s < 1e-9) R = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  else {
    const [x, y, z] = k.map(q => q / s), t = 1 - c;
    R = [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
  }
  const Rp = [R[0] * pivot[0] + R[1] * pivot[1] + R[2] * pivot[2], R[3] * pivot[0] + R[4] * pivot[1] + R[5] * pivot[2], R[6] * pivot[0] + R[7] * pivot[1] + R[8] * pivot[2]];
  return mat4FromRt(R, [pivot[0] - Rp[0], pivot[1] - Rp[1], pivot[2] - Rp[2]]);
}
/** Camera-space spring root and rigid tip of a spring prop from its model matrix (glb origin; model (0, -lengthCm/100, 0)). */
export function springPoints(model, spring) {
  const root = [model[12], model[13], model[14]], h = -spring.lengthCm / 100;
  return {root, rigidTip: [model[4] * h + model[12], model[5] * h + model[13], model[6] * h + model[14]]};
}

// ---------- wig sway (3 Dec 2026): fur tips lag a head turn / tilt, then spring back. The rigid spring above
// rotates a whole mesh about a pivot (the droopy nose). A wig cannot use that: the scalp has to stay on the head.
// This one stores a small rotation (radians, model space) of the hair strands relative to the head. It is not applied
// to the mesh model matrix. swayOffset is what the fur vertex shader adds (shaders/prop-fur.wgsl vs_fur): the base
// position is never moved; only the strand vector is, and only on the outer shells. ----------
/** Design settings, not tuned on a camera. strength scales how much of a turn the tips take up; stiffness / damping
 *  pull the lag back to rest (damping 5.5 lets the tips swing, then settle); maxDeg clamps the tip rotation;
 *  deadzoneDeg ignores a per-frame pose change smaller than this (tracker noise). */
export const SWAY_DEFAULTS = Object.freeze({enabled: true, strength: 1.6, stiffness: 36, damping: 5.5, maxDeg: 40, deadzoneDeg: 0.08});
/** Shell-height window for the tip sway. Below `start` the offset is 0 (scalp and inner shells). smoothstep to 1 at the tips. */
export const SWAY_TIP = Object.freeze({start: 0.5, end: 1});
export function normaliseSway(next, previous) {
  if (next !== undefined && next !== null && typeof next !== 'object') throw new TypeError('prop sway must be an object');
  const o = {...SWAY_DEFAULTS, ...(previous ?? {}), ...(next ?? {})};
  if (!(o.strength >= 0 && o.strength <= 3)) throw new RangeError('sway strength must be in [0, 3]');
  if (!(o.stiffness > 0 && o.stiffness <= 2000)) throw new RangeError('sway stiffness must be in (0, 2000]');
  if (!(o.damping >= 0 && o.damping <= 200)) throw new RangeError('sway damping must be in [0, 200]');
  if (!(o.maxDeg > 0 && o.maxDeg <= 45)) throw new RangeError('sway maxDeg must be in (0, 45]');
  if (!(o.deadzoneDeg >= 0 && o.deadzoneDeg <= 5)) throw new RangeError('sway deadzoneDeg must be in [0, 5]');
  return Object.freeze({enabled: o.enabled !== false, strength: o.strength, stiffness: o.stiffness, damping: o.damping, maxDeg: o.maxDeg, deadzoneDeg: o.deadzoneDeg});
}
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** 0 on the scalp and the inner shells, 1 at the strand tip. smoothstep(SWAY_TIP.start, SWAY_TIP.end, h). */
export function swayWeight(h) {
  const t = Math.min(1, Math.max(0, (h - SWAY_TIP.start) / (SWAY_TIP.end - SWAY_TIP.start)));
  return t * t * (3 - 2 * t);
}
/** Tip offset in model metres. `pos` is the base vertex and is not used: the wig body stays on the head pose.
 *  `nrm` is the authored strand vector (metres); `length` scales it (clown wig 1.35). `angle` is the lag rotation
 *  in radians (model space). The offset is cross(angle, nrm * length) times swayWeight(h). */
export function swayOffset(pos, nrm, h, angle, length = 1) {
  void pos;   // the base vertex is not part of the offset
  const w = swayWeight(h);
  if (!(w > 0)) return [0, 0, 0];
  const s = length > 0 ? length : 1;
  const c = cross3(angle, [nrm[0] * s, nrm[1] * s, nrm[2] * s]);
  return [c[0] * w, c[1] * w, c[2] * w];
}
const mat3Mul = (a, b) => {
  const o = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
const mat3T = a => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
/** Rotation vector (radians) of a row-major 3x3. */
function rotVec(R) {
  const tr = R[0] + R[4] + R[8], cos = Math.max(-1, Math.min(1, (tr - 1) / 2)), theta = Math.acos(cos);
  if (!(theta > 1e-8)) return [0, 0, 0];
  const s = Math.sin(theta);
  const k = Math.abs(s) < 1e-6 ? 1 : theta / s;
  return [(R[7] - R[5]) * 0.5 * k, (R[2] - R[6]) * 0.5 * k, (R[3] - R[1]) * 0.5 * k];
}
/** One sway step. state {angle, vel, R} or null; R is the head rotation (row-major 3x3, canonical -> camera);
 *  dt seconds. The hair takes up `-strength` of this frame's rotation, then a damped spring pulls the lag back to 0.
 *  A gap over 0.25 s, or no previous pose, resets to rest (no pop when the face is reacquired). */
export function swayStep(state, R, dt, sway) {
  const Rc = [R[0], R[1], R[2], R[3], R[4], R[5], R[6], R[7], R[8]];
  const rest = () => ({angle: [0, 0, 0], vel: [0, 0, 0], R: Rc});
  if (!sway?.enabled) return rest();
  if (!state?.R || !(dt > 0) || dt > 0.25 || !state.angle.every(Number.isFinite) || !state.vel.every(Number.isFinite)) return rest();
  let rot = rotVec(mat3Mul(mat3T(state.R), Rc));
  if (!rot.every(Number.isFinite) || len3(rot) < sway.deadzoneDeg * Math.PI / 180) rot = [0, 0, 0];
  let angle = state.angle.slice(), vel = state.vel.slice();
  for (let i = 0; i < 3; i++) angle[i] += -rot[i] * sway.strength;
  const n = Math.max(1, Math.ceil(Math.min(dt, 0.1) * 120)), h = Math.min(dt, 0.1) / n, max = sway.maxDeg * Math.PI / 180;
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < 3; i++) { vel[i] += h * (-sway.stiffness * angle[i] - sway.damping * vel[i]); angle[i] += h * vel[i]; }
    const mag = len3(angle);
    if (mag > max) { const s = max / mag; angle = angle.map(v => v * s); vel = vel.map(v => v * s); }
  }
  if (len3(rot) === 0 && len3(angle) < 1e-4) return {angle: [0, 0, 0], vel: [0, 0, 0], R: Rc};
  return {angle, vel, R: Rc};
}

/** Merge and check one prop's options; throws TypeError / RangeError with a clear message. Built-in ids fill the defaults. */
export function normaliseProp(next = {}, previous) {
  if (next === null || typeof next !== 'object') throw new TypeError('setProp needs an options object');
  const id = next.id ?? previous?.id;
  if (typeof id !== 'string' || !id) throw new TypeError('setProp needs an id (string)');
  const builtin = BUILTIN_PROPS[id];
  const o = {...PROP_DEFAULTS, ...(builtin ?? {}), ...(previous ?? {}), id};
  for (const key of ['type', 'anchor', 'offset', 'scale', 'tilt', 'rotate', 'opacity', 'blend', 'occludeByMask', 'order', 'enabled', 'render', 'specular']) if (next[key] !== undefined) o[key] = next[key];
  if (next.animation !== undefined) o.animation = normaliseAnimation(next.animation);
  if (!PROP_RENDERS.includes(o.render)) throw new RangeError(`prop render must be one of ${PROP_RENDERS.join(', ')}`);
  if (o.render === 'flame' && o.type !== 'sticker') throw new RangeError("render 'flame' needs type 'sticker' (its sprite sheet is the fallback)");
  if (o.animation && o.type !== 'sticker') throw new RangeError('prop animation is for stickers (sprite sheets)');
  o.flame = o.render === 'flame' ? normaliseFlame(next.flame, previous?.flame) : null;
  if (o.render === 'fur' && o.type !== 'mesh') throw new RangeError("render 'fur' is for 3D (mesh) props");
  if (next.fur !== undefined && next.fur !== null && o.render !== 'fur') throw new RangeError("prop fur is for render 'fur' props");
  o.fur = o.render === 'fur' ? normaliseFur(next.fur, previous?.fur ?? builtin?.fur) : null;
  o.spring = next.spring === null ? null : next.spring !== undefined || o.spring ? normaliseSpring(next.spring, o.spring) : null;
  if (o.spring && o.type !== 'mesh') throw new RangeError('prop spring is for 3D (mesh) props');
  o.sway = next.sway === null || next.sway === false ? null : next.sway !== undefined || o.sway ? normaliseSway(next.sway === true ? {} : next.sway, o.sway) : null;
  if (o.sway && o.render !== 'fur') throw new RangeError("prop sway is for render 'fur' props");
  if (next.audioReactive !== undefined && next.audioReactive !== null && o.render !== 'flame') throw new RangeError("prop audioReactive is for render 'flame' props");
  o.audioReactive = o.render === 'flame' && (next.audioReactive || previous?.audioReactive) ? normaliseAudioReactive(next.audioReactive, previous?.audioReactive) : null;
  if (!PROP_TYPES.includes(o.type)) throw new RangeError(`prop type must be one of ${PROP_TYPES.join(', ')}`);
  if (!PROP_ANCHORS.includes(o.anchor)) throw new RangeError(`prop anchor must be one of ${PROP_ANCHORS.join(', ')}`);
  if (!PROP_BLENDS.includes(o.blend)) throw new RangeError(`prop blend "${o.blend}" is not built yet (only ${PROP_BLENDS.join(', ')})`);
  if (o.blend === 'multiply' && o.type !== 'facepaint' && o.type !== 'mesh') throw new RangeError(`prop blend "multiply" is not built yet for ${o.type} props (only face paint and 3D mesh)`);
  if (o.blend === 'multiply' && o.render === 'fur') throw new RangeError('prop blend "multiply" is not built yet for fur props');
  if (!PROP_OCCLUSION.includes(o.occludeByMask)) throw new RangeError(`occludeByMask "${o.occludeByMask}" is not built yet (only ${PROP_OCCLUSION.join(', ')})`);
  if (o.occludeByMask === 'behind' && o.type !== 'mesh') throw new RangeError("occludeByMask 'behind' is built for 3D (mesh) props only");
  if (typeof o.specular !== 'number' || !(o.specular >= 0 && o.specular <= 4)) throw new RangeError('prop specular must be a number from 0 to 4');
  if (o.type === 'facepaint' && (o.render !== 'image' || o.animation)) throw new RangeError('facepaint props are one still texture (no flame, no animation)');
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

// ---------- clown batch (1 Dec 2026): face paint on the live landmark mesh, and 'behind the person' ----------
/** Landmark rings whose inside the face paint leaves open (the canonical mesh fills them): inner lips and both eyes. */
export const PAINT_HOLES = Object.freeze({
  mouth: Object.freeze([78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191]),
  rightEye: Object.freeze([33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246]),
  leftEye: Object.freeze([263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]),
});
export const PAINT_VERTICES = 468;   // the canonical mesh; the 'accurate' landmarker's 10 iris points (468..477) are not painted
/** Canonical triangles minus the ones that close the mouth and the eyes (all three corners on one hole ring), so the real
 *  mouth and eyes show through the paint when they open. Pure. */
export function facePaintTriangles(triangles) {
  const rings = Object.values(PAINT_HOLES).map(r => new Set(r)), out = [];
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const t = [triangles[i], triangles[i + 1], triangles[i + 2]];
    if (rings.some(r => t.every(v => r.has(v)))) continue;
    out.push(...t);
  }
  return new Uint16Array(out);
}
/** Area-weighted vertex normals of a triangle mesh (canonical cm). Pure. */
export function vertexNormals(vertices, triangles) {
  const n = new Float32Array(vertices.length);
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i] * 3, triangles[i + 1] * 3, triangles[i + 2] * 3];
    const u = [0, 1, 2].map(d => vertices[b + d] - vertices[a + d]), w = [0, 1, 2].map(d => vertices[c + d] - vertices[a + d]);
    const x = u[1] * w[2] - u[2] * w[1], y = u[2] * w[0] - u[0] * w[2], z = u[0] * w[1] - u[1] * w[0];
    for (const k of [a, b, c]) { n[k] += x; n[k + 1] += y; n[k + 2] += z; }
  }
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
  return n;
}
/** Per-vertex face-paint data for one frame: x, y (output px) and a light factor from the posed canonical normal.
 *  `landmarks` is xy interleaved in output px (mapLandmarksToOutput); `R` the head rotation (row-major 3x3, canonical ->
 *  camera); `light` a camera-space direction (prop-pass LIGHT). Shade = ambient 0.62 + 0.38 x n.l (an assumption, not
 *  matched to the scene). The light's sign follows prop.wgsl (canonical normals face +z, the camera looks along +z). Pure. */
export function facePaintVertices(landmarks, normals, R, light, out = new Float32Array(PAINT_VERTICES * 3)) {
  const ll = Math.hypot(light[0], light[1], light[2]) || 1, L = [light[0] / ll, light[1] / ll, light[2] / ll];
  for (let i = 0; i < PAINT_VERTICES; i++) {
    const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
    let ndl = 1;
    if (R) {
      const cx = R[0] * nx + R[1] * ny + R[2] * nz, cy = R[3] * nx + R[4] * ny + R[5] * nz, cz = R[6] * nx + R[7] * ny + R[8] * nz;
      ndl = Math.max(0, cx * L[0] + cy * L[1] + cz * L[2]);
    }
    out[i * 3] = landmarks[i * 2]; out[i * 3 + 1] = landmarks[i * 2 + 1]; out[i * 3 + 2] = 0.62 + 0.38 * ndl;
  }
  return out;
}
/** Adaptive smoothing of the painted landmarks (xy, output px): a point that moved less than `still` face widths since the
 *  last result moves only `slow` of the way (kills sub-pixel jitter); a bigger move is taken whole (no lag when the head or
 *  the mouth moves). Thresholds are assumptions, not tuned on a camera. Returns a new array. Pure. */
export function smoothLandmarks(previous, next, faceWidth, {still = 0.012, slow = 0.45} = {}) {
  if (!previous || previous.length !== next.length) return Float32Array.from(next);
  const out = new Float32Array(next.length), lim = Math.max(1e-6, still * faceWidth);
  for (let i = 0; i < next.length; i += 2) {
    const dx = next[i] - previous[i], dy = next[i + 1] - previous[i + 1], d = Math.hypot(dx, dy);
    const a = d >= lim ? 1 : slow + (1 - slow) * (d / lim);
    out[i] = previous[i] + a * dx; out[i + 1] = previous[i + 1] + a * dy;
  }
  return out;
}
/** Behind the person: the head ellipse where a 'behind' prop stays drawn over the person (real hair and skull), in canonical
 *  cm: centre and half axes. Outside it the person mask hides the prop (shoulders, raised hands). Assumptions, not tuned on a
 *  camera: the skull is ~16 cm wide and its top ~13 cm above the eye line; real hair adds a few cm (first desktop run with the
 *  sample video: 9.5 x 12.5 cm let long side hair cover the wig, so 11 x 13.5).
 *  Wig v2 (1 Dec 2026): the fur wig is ~34 cm wide, so with 11 cm the real side hair cut its side puffs into strings; the ellipse
 *  now covers the wig (19 x 15 cm, bottom just under the chin): shoulders still hide it, a hand beside the head does not.
 *  Wig v3 (1 Dec 2026): the top of the wig was outside the ellipse (it ended at canonical y 18.5, fading from 16.7), so the
 *  person mask (real hair) cut the wig there and real hair showed on top; v3's taller wig tops out near y 24, so the ellipse now
 *  reaches y 26.5 (fading from 24.4) and its bottom (y -14.5) stays under the chin. */
export const BEHIND_HEAD = Object.freeze({centre: Object.freeze([0, 6, -3]), halfWidth: 19, halfHeight: 20.5, soft: 0.1});
/** Head ellipse in output pixels: {cx, cy, rx, ry, cos, sin, soft}. `mvp` projects canonical cm (proj x pose) to clip space
 *  of a width x height output; `faceWidth`
 *  (output px) is the landmark face width, ~15.3 cm on the canonical mesh (landmarks 234 - 454), used for the scale when `focal`
 *  (output px) is not given. Pure. */
export const CANONICAL_FACE_WIDTH_CM = 15.33;
export function behindEllipse(mvp, frame, width, height, region = BEHIND_HEAD, focal) {
  const [nx, ny] = project(mvp, region.centre), x = (nx + 1) / 2 * width, y = (1 - ny) / 2 * height;
  // px per cm: focal / depth of the centre when the camera focal is known (wig v2: the landmark face width shrinks when the head
  // turns, which cut the far side of the wig); otherwise the face width.
  const c = region.centre, depth = mvp[3] * c[0] + mvp[7] * c[1] + mvp[11] * c[2] + mvp[15];   // clip w = camera z (cm)
  const k = focal > 0 && depth > 0 ? focal / depth : frame.faceWidth / CANONICAL_FACE_WIDTH_CM;
  return {cx: x, cy: y, rx: region.halfWidth * k, ry: region.halfHeight * k, cos: Math.cos(frame.roll), sin: Math.sin(frame.roll), soft: region.soft};
}
