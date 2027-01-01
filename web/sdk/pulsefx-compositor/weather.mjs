// Mood rain cloud and seasonal background particles (PulseFX compositor). Pure: no GPU, no new model.
// Expression comes from the face landmarker the props already run (fast 192 px / 468 points is the default;
// the accurate 256 px model has the same indices for these points). These effects are not props and do not
// use a slot of MAX_PROPS.
//
// Mouth and brow neutrals were measured on samples/playground/weights/face/canonical_face_model.obj
// (canonical centimetres, cheek-to-cheek landmarks 234 and 454 = 15.328364372253418 cm):
//   mouth corners 61 and 291 vs the lip-opening centre (mean of 13 and 14):
//     drop = (centreY - cornerY) / cheek = 0.004840888000992972 in y-up, which is the same sign in image y-down
//     (corners sit slightly below the opening).
//   brow centres 105 and 334 above the upper lids 159 and 386:
//     gap = (browY - lidY) / cheek = 0.13995956250732985 in y-up = (lidY - browY) / faceWidth in image y-down.
// The enter/hold deltas below are design settings, not a camera tune. weather.test.mjs remeasures the obj
// and checks the constants.

import {stickerPlacement} from './props.mjs';

export const MOUTH_NEUTRAL_DROP = 0.004840888000992972;
export const BROW_NEUTRAL_GAP = 0.13995956250732985;
/** Design offsets from the measured neutral, in face widths. Frown needs both a mouth-corner drop and a brow drop. */
export const MOUTH_FROWN_ENTER_DELTA = 0.035;
export const MOUTH_FROWN_HOLD_DELTA = 0.018;
export const MOUTH_SMILE_ENTER_DELTA = 0.045;
export const MOUTH_SMILE_HOLD_DELTA = 0.028;
export const BROW_FROWN_ENTER_DELTA = 0.028;
export const BROW_FROWN_HOLD_DELTA = 0.014;

export const MOOD_THRESHOLDS = Object.freeze({
  mouthNeutralDrop: MOUTH_NEUTRAL_DROP,
  browNeutralGap: BROW_NEUTRAL_GAP,
  mouthFrownEnter: MOUTH_NEUTRAL_DROP + MOUTH_FROWN_ENTER_DELTA,
  mouthFrownHold: MOUTH_NEUTRAL_DROP + MOUTH_FROWN_HOLD_DELTA,
  mouthSmileEnter: MOUTH_NEUTRAL_DROP - MOUTH_SMILE_ENTER_DELTA,
  mouthSmileHold: MOUTH_NEUTRAL_DROP - MOUTH_SMILE_HOLD_DELTA,
  browFrownEnter: BROW_NEUTRAL_GAP - BROW_FROWN_ENTER_DELTA,
  browFrownHold: BROW_NEUTRAL_GAP - BROW_FROWN_HOLD_DELTA,
});

/** MediaPipe face-mesh indices present on both the 192 px (468) and 256 px (478) landmarkers. */
export const MOOD_LANDMARKS = Object.freeze({
  nose: 1,
  mouthLeft: 61, mouthRight: 291, lipUpper: 13, lipLower: 14,
  browLeft: 105, browRight: 334, eyeTopLeft: 159, eyeTopRight: 386,
});

const T = MOOD_THRESHOLDS;

/** Image-space point rotated by -roll around the nose, so +y stays down the face. */
function faceY(xy, index, nose, roll) {
  const dx = xy[index * 2] - nose[0], dy = xy[index * 2 + 1] - nose[1];
  const c = Math.cos(roll), s = Math.sin(roll);
  return -s * dx + c * dy;
}
function meanY(xy, ids, nose, roll) {
  let s = 0;
  for (const i of ids) s += faceY(xy, i, nose, roll);
  return s / ids.length;
}

/**
 * Mouth-corner drop and brow gap from landmarks (xy interleaved, output or image pixels).
 * mouthDrop > neutral: corners sit below the lip opening (a frown). mouthDrop < neutral: corners have lifted (a smile).
 * browGap < neutral: the brow centres have moved toward the upper lids.
 * Returns null when the points or the face width are missing.
 */
export function expressionSignals(xy, frame) {
  if (!xy || xy.length < (MOOD_LANDMARKS.eyeTopRight + 1) * 2) return null;
  if (!(frame?.faceWidth > 0) || !Number.isFinite(frame.roll)) return null;
  const nose = [xy[MOOD_LANDMARKS.nose * 2], xy[MOOD_LANDMARKS.nose * 2 + 1]];
  if (!Number.isFinite(nose[0]) || !Number.isFinite(nose[1])) return null;
  const roll = frame.roll;
  const fw = frame.faceWidth;
  const mouthDrop = (meanY(xy, [MOOD_LANDMARKS.mouthLeft, MOOD_LANDMARKS.mouthRight], nose, roll)
    - meanY(xy, [MOOD_LANDMARKS.lipUpper, MOOD_LANDMARKS.lipLower], nose, roll)) / fw;
  const browGap = (meanY(xy, [MOOD_LANDMARKS.eyeTopLeft, MOOD_LANDMARKS.eyeTopRight], nose, roll)
    - meanY(xy, [MOOD_LANDMARKS.browLeft, MOOD_LANDMARKS.browRight], nose, roll)) / fw;
  if (!Number.isFinite(mouthDrop) || !Number.isFinite(browGap)) return null;
  return {mouthDrop, browGap};
}

/** Hysteresis: 'idle' | 'rain' | 'rainbow'. A wide smile leaves the rain. A lost face should be passed as a fresh {mood:'idle'}. */
export function stepMood(state, signals) {
  const prev = state?.mood === 'rain' || state?.mood === 'rainbow' ? state.mood : 'idle';
  if (!signals) return {mood: prev, mouthDrop: null, browGap: null};
  const {mouthDrop, browGap} = signals;
  const smileEnter = mouthDrop <= T.mouthSmileEnter;
  const smileHold = mouthDrop <= T.mouthSmileHold;
  const frownEnter = mouthDrop >= T.mouthFrownEnter && browGap <= T.browFrownEnter;
  const frownHold = mouthDrop >= T.mouthFrownHold && browGap <= T.browFrownHold;
  let mood = prev;
  if (prev === 'rainbow') mood = smileHold ? 'rainbow' : frownEnter ? 'rain' : 'idle';
  else if (prev === 'rain') mood = smileEnter ? 'rainbow' : frownHold ? 'rain' : 'idle';
  else mood = smileEnter ? 'rainbow' : frownEnter ? 'rain' : 'idle';
  return {mood, mouthDrop, browGap};
}

export const SEASON_MODES = Object.freeze(['off', 'snow', 'autumn-leaves', 'cherry-blossom', 'summer', 'auto']);
export const PREVIEW_MOODS = Object.freeze(['live', 'idle', 'rain', 'rainbow']);
/**
 * Local month 1..12 → particle mode. Design mapping, not a climate measurement.
 * June, July and August are summer (warm flares, pollen and glints). Design mapping, not a climate record.
 */
export const SEASON_BY_MONTH = Object.freeze([
  null,
  'snow', 'snow',
  'cherry-blossom', 'cherry-blossom', 'cherry-blossom',
  'summer', 'summer', 'summer',
  'autumn-leaves', 'autumn-leaves', 'autumn-leaves',
  'snow',
]);

export function seasonForMonth(month) {
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new RangeError('month must be an integer from 1 to 12');
  return SEASON_BY_MONTH[month];
}
/** Month from `date.getMonth()` (the machine's local time, not UTC). */
export function seasonForDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new TypeError('seasonForDate needs a Date');
  return seasonForMonth(date.getMonth() + 1);
}
export function resolvedSeason(season, date = new Date()) {
  if (season === 'off') return 'off';
  if (season === 'auto') return seasonForDate(date);
  if (season === 'snow' || season === 'autumn-leaves' || season === 'cherry-blossom' || season === 'summer') return season;
  throw new RangeError(`season must be one of ${SEASON_MODES.join(', ')}`);
}

export const WEATHER_DEFAULTS = Object.freeze({cloud: false, season: 'off', density: 0.55, preview: 'live'});

export function normaliseWeather(next, previous = WEATHER_DEFAULTS) {
  if (next !== undefined && (next === null || typeof next !== 'object')) throw new TypeError('weather must be an object');
  const o = {...WEATHER_DEFAULTS, ...(previous ?? {}), ...(next ?? {})};
  if (typeof o.cloud !== 'boolean') throw new TypeError('weather.cloud must be a boolean');
  if (!SEASON_MODES.includes(o.season)) throw new RangeError(`weather.season must be one of ${SEASON_MODES.join(', ')}`);
  if (typeof o.density !== 'number' || !(o.density >= 0 && o.density <= 1)) throw new RangeError('weather.density must be a number from 0 to 1');
  if (!PREVIEW_MOODS.includes(o.preview)) throw new RangeError(`weather.preview must be one of ${PREVIEW_MOODS.join(', ')}`);
  return Object.freeze({cloud: Boolean(o.cloud), season: o.season, density: o.density, preview: o.preview});
}

/** Cloud quad above the forehead. Offset, scale and aspect are design settings (sticker y is down the face, so negative is up). */
export const CLOUD_OFFSET_Y = -0.42;
export const CLOUD_SCALE = 0.96;
export const CLOUD_ASPECT = 0.7;

export function cloudPlacement(frame) {
  if (!(frame?.faceWidth > 0) || !frame.anchors?.forehead) return null;
  return stickerPlacement({
    anchor: 'forehead', offset: {x: 0, y: CLOUD_OFFSET_Y}, scale: CLOUD_SCALE, rotate: 'roll',
  }, frame, CLOUD_ASPECT);
}

/** Face ellipse in output pixels. Radii are design settings. A rain drop inside it is drawn fainter. */
export const FACE_ELLIPSE = Object.freeze({down: 0.22, rx: 0.58, ry: 0.75});
export function faceEllipse(frame) {
  const [ex, ey] = frame.anchors.eyes;
  const fw = frame.faceWidth;
  const c = Math.cos(frame.roll), s = Math.sin(frame.roll);
  return {
    cx: ex - s * FACE_ELLIPSE.down * fw,
    cy: ey + c * FACE_ELLIPSE.down * fw,
    rx: FACE_ELLIPSE.rx * fw,
    ry: FACE_ELLIPSE.ry * fw,
    cos: c, sin: s,
  };
}
export function insideFace(x, y, frame) {
  const e = faceEllipse(frame);
  const dx = x - e.cx, dy = y - e.cy;
  const lx = e.cos * dx + e.sin * dy, ly = -e.sin * dx + e.cos * dy;
  return (lx * lx) / (e.rx * e.rx) + (ly * ly) / (e.ry * e.ry) <= 1;
}

export const SEASON_CAP = 400;
export const RAIN_CAP = 96;
export const SPARKLE_CAP = 16;
export const SPLASH_CAP = 16;
export const PARTICLE_STRIDE = 8; // x, y, depth, rot, halfW, alpha, halfH, phase
/** Design motion, in frame-heights per second, for depth layers far / mid / near.
 *  size is unused for the drawn radius: radii are pixel sizes scaled by frame height / 720 (see particleExtent). */
export const LAYER_MOTION = Object.freeze([
  Object.freeze({vy: 0.04, vx: 0.01, alpha: 0.5, spin: 0.45}),
  Object.freeze({vy: 0.08, vx: 0.018, alpha: 0.72, spin: 0.85}),
  Object.freeze({vy: 0.14, vx: 0.03, alpha: 0.88, spin: 1.25}),
]);
/** Extra sideways drift by season. Design. */
export const SEASON_DRIFT = Object.freeze({snow: 0.85, 'autumn-leaves': 1.25, 'cherry-blossom': 1.7, summer: 1.15});
/** Seconds for the drawn mood (0 idle, 1 rain, 2 rainbow) to ease toward the detected mood. Design. */
export const MOOD_BLEND_TAU = 0.32;
export const PARTICLE_PAD = 0.08;
export const RAIN_ALPHA = 0.94;
export const RAIN_FRONT_ALPHA = 0.42;
/** Seconds between thunder flashes while it is raining. Design. */
export const THUNDER_PERIOD = 5.4;
/** Flash strength 0..1. Rain only. Two short pulses, then quiet until the next period. */
export function thunderFlash(timeSec, raining) {
  if (!raining || !Number.isFinite(timeSec)) return 0;
  const t = ((timeSec % THUNDER_PERIOD) + THUNDER_PERIOD) % THUNDER_PERIOD;
  const pulse = (start, end, gain) => {
    if (t < start || t >= end) return 0;
    return Math.sin(((t - start) / (end - start)) * Math.PI) * gain;
  };
  return Math.max(pulse(0, 0.08, 1), pulse(0.14, 0.26, 0.72));
}
/** Rain fall speed, face-widths per second. Design. */
export const RAIN_SPEED = 1.15;

export function moodGoal(mood) {
  return mood === 'rain' ? 1 : mood === 'rainbow' ? 2 : 0;
}
/** Exponential ease of the drawn mood toward `target` ('idle' | 'rain' | 'rainbow'). */
export function stepMoodBlend(shown, target, dt) {
  const goal = moodGoal(target);
  const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
  if (!(step > 0) || !Number.isFinite(shown)) return goal;
  const k = 1 - Math.exp(-step / MOOD_BLEND_TAU);
  return shown + (goal - shown) * k;
}

/** Half-extents in pixels at `height`, scaled from a 720p design. */
export function particleExtent(mode, layer, phase, height) {
  const k = height / 720;
  const L = Math.max(0, Math.min(2, layer));
  if (mode === 'snow') {
    const dot = [2.9, 4.8, 7.8][L];
    const s = (phase > 5.8 ? 15.5 : dot) * k;
    return {halfW: s, halfH: s, alpha: LAYER_MOTION[L].alpha};
  }
  if (mode === 'autumn-leaves') {
    const s = [22, 32, 46][L] * k;
    return {halfW: s * 0.58, halfH: s * 0.95, alpha: 0.9};
  }
  if (mode === 'cherry-blossom') {
    const s = [5, 7.5, 10][L] * k;
    return {halfW: s * 0.38, halfH: s * 0.85, alpha: 0.88};
  }
  if (mode === 'summer') {
    if (phase > 6.0) return {halfW: 18 * k, halfH: 18 * k, alpha: 0.55};
    if (phase > 4.8) return {halfW: 3.2 * k, halfH: 3.2 * k, alpha: 0.9};
    const s = [1.3, 1.8, 2.4][L] * k;
    return {halfW: s, halfH: s, alpha: 0.65};
  }
  const s = [2, 3, 4][L] * k;
  return {halfW: s, halfH: s, alpha: 0.8};
}

export function seasonCount(density) {
  if (typeof density !== 'number' || !(density >= 0 && density <= 1)) throw new RangeError('density must be a number from 0 to 1');
  return Math.round(density * SEASON_CAP);
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6D2B79F5) >>> 0; // wrap the PRNG state to 32 bits
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function wrap(v, lo, hi) {
  const span = hi - lo;
  if (!(span > 0)) return lo;
  let x = (v - lo) % span;
  if (x < 0) x += span;
  return lo + x;
}

export function particleBounds(width, height) {
  return {
    x0: -PARTICLE_PAD * width, x1: width * (1 + PARTICLE_PAD),
    y0: -PARTICLE_PAD * height, y1: height * (1 + PARTICLE_PAD),
  };
}

export function particleInBounds(data, index, width, height) {
  const b = particleBounds(width, height);
  const o = index * PARTICLE_STRIDE;
  const x = data[o], y = data[o + 1], depth = data[o + 2], rot = data[o + 3];
  return x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1 && depth >= 0 && depth <= 1 && Number.isFinite(rot) && Number.isFinite(data[o + 4]) && Number.isFinite(data[o + 5]);
}

function writeParticle(data, i, x, y, depth, rot, halfW, alpha, halfH, phase) {
  const o = i * PARTICLE_STRIDE;
  data[o] = x; data[o + 1] = y; data[o + 2] = depth; data[o + 3] = rot;
  data[o + 4] = halfW; data[o + 5] = alpha; data[o + 6] = halfH; data[o + 7] = phase;
}

/** `count` particles scattered in the frame. `data` is SEASON_CAP strides long; only the first `count` are live. */
export function createSeasonParticles(count, width, height, rng = Math.random) {
  if (!Number.isInteger(count) || count < 0 || count > SEASON_CAP) throw new RangeError(`season count must be an integer 0..${SEASON_CAP}`);
  if (!(width > 0 && height > 0)) throw new RangeError('season particles need a frame size');
  const data = new Float32Array(SEASON_CAP * PARTICLE_STRIDE);
  const b = particleBounds(width, height);
  for (let i = 0; i < count; i++) {
    const layer = i % LAYER_MOTION.length;
    const depth = layer / (LAYER_MOTION.length - 1);
    const phase = rng() * Math.PI * 2;
    const ext = particleExtent('snow', layer, phase, height);
    writeParticle(data, i,
      b.x0 + rng() * (b.x1 - b.x0), b.y0 + rng() * (b.y1 - b.y0),
      depth, rng() * Math.PI * 2, ext.halfW, ext.alpha, ext.halfH, phase);
  }
  return {data, count};
}

/**
 * One step. dt is clamped to 0.1 s (a stall must not throw a particle across the frame in one jump
 * without wrapping). Positions wrap inside particleBounds. Returns the same object.
 */
export function stepSeason(state, dt, width, height, mode) {
  const count = state.count;
  const drift = SEASON_DRIFT[mode] ?? 1;
  const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
  const b = particleBounds(width, height);
  const data = state.data;
  const fall = mode === 'summer' ? 0.22 : mode === 'snow' ? 0.8 : 1;
  const flutter = mode === 'cherry-blossom' ? 1 : 0;
  for (let i = 0; i < count; i++) {
    const o = i * PARTICLE_STRIDE;
    const layer = Math.round(data[o + 2] * (LAYER_MOTION.length - 1));
    const m = LAYER_MOTION[Math.max(0, Math.min(LAYER_MOTION.length - 1, layer))];
    const phase = data[o + 7];
    const t = state.time ?? 0;
    const sway = Math.sin(phase + t * 0.7) * m.vx * height * 0.65 * drift;
    const petal = flutter * (Math.sin(phase + t * 2.4) * 22 + Math.cos(phase * 1.3 + t * 1.6) * 8);
    data[o] = wrap(data[o] + (m.vx * height * drift * (phase < Math.PI ? 1 : -1) + sway + petal) * step, b.x0, b.x1);
    data[o + 1] = wrap(data[o + 1] + m.vy * height * fall * step, b.y0, b.y1);
    data[o + 3] = data[o + 3] + m.spin * (mode === 'autumn-leaves' ? 0.7 : 1) * step;
    const ext = particleExtent(mode, layer, phase, height);
    data[o + 4] = ext.halfW;
    data[o + 6] = ext.halfH;
    if (mode === 'summer' && phase > 4.8 && phase <= 6.0) data[o + 5] = ext.alpha * Math.pow(Math.max(0, Math.sin(t * 5 + phase)), 4);
    else data[o + 5] = ext.alpha;
  }
  state.time = (state.time ?? 0) + step;
  return state;
}

/** Screen-axis box the rain falls through, around the head. Design padding in face widths. */
export function rainBox(frame, place) {
  const fw = frame.faceWidth;
  const [hx, hy] = frame.anchors.forehead;
  const [chx, chy] = frame.anchors.chin;
  const cx = (hx + chx) / 2;
  const top = Math.min(place.cy - place.halfH, hy);
  const bottom = chy + 0.55 * fw;
  return {left: cx - 1.15 * fw, right: cx + 1.15 * fw, top, bottom: Math.max(bottom, top + fw)};
}

export function rainInBox(x, y, box) {
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

export function createRain(frame, place, rng = Math.random) {
  const box = rainBox(frame, place);
  const data = new Float32Array(RAIN_CAP * PARTICLE_STRIDE);
  const fw = frame.faceWidth;
  for (let i = 0; i < RAIN_CAP; i++) {
    const x = box.left + rng() * (box.right - box.left);
    const y = box.top + rng() * (box.bottom - box.top);
    const vary = rng();
    const halfW = 2.3 + vary * 1.5;
    const halfH = fw * (0.07 + vary * 0.13);
    const front = insideFace(x, y, frame);
    const span = 0.45 + 0.55 * vary;
    writeParticle(data, i, x, y, front ? 1 : 0, 0, halfW, (front ? RAIN_FRONT_ALPHA : RAIN_ALPHA) * span, halfH, vary);
  }
  return {data, count: RAIN_CAP};
}

export function createSplashes() {
  return {data: new Float32Array(SPLASH_CAP * PARTICLE_STRIDE), count: 0, cursor: 0};
}
export function spawnSplash(splashes, x, y) {
  if (!splashes) return;
  const i = splashes.cursor % SPLASH_CAP;
  splashes.cursor++;
  splashes.count = Math.min(SPLASH_CAP, splashes.cursor);
  writeParticle(splashes.data, i, x, y, 0, 0, 2, 0.5, 2, 0);
}
export function stepSplashes(splashes, dt) {
  if (!splashes) return splashes;
  const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
  const life = 0.42;
  for (let i = 0; i < splashes.count; i++) {
    const o = i * PARTICLE_STRIDE;
    const age = splashes.data[o + 2] + step;
    splashes.data[o + 2] = age;
    if (age >= life) { splashes.data[o + 5] = 0; continue; }
    const radius = 2.5 + age * 70;
    splashes.data[o + 4] = radius;
    splashes.data[o + 6] = radius;
    splashes.data[o + 5] = 0.55 * (1 - age / life);
  }
  return splashes;
}

export function stepRain(state, dt, frame, place, splashes = null) {
  const box = rainBox(frame, place);
  const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
  const data = state.data;
  for (let i = 0; i < state.count; i++) {
    const o = i * PARTICLE_STRIDE;
    const vary = data[o + 7];
    const speed = RAIN_SPEED * frame.faceWidth * (0.55 + 0.9 * vary);
    let x = data[o], y = data[o + 1] + speed * step;
    if (y > box.bottom || x < box.left || x > box.right) {
      if (y > box.bottom) spawnSplash(splashes, Math.min(box.right, Math.max(box.left, x)), box.bottom);
      y = box.top;
      const span = box.right - box.left;
      x = box.left + ((vary * 0.618033988 + (state.time ?? 0) * 0.17 + i * 0.137) % 1) * span;
      if (x < box.left) x += span;
    }
    x = Math.min(box.right, Math.max(box.left, x));
    y = Math.min(box.bottom, Math.max(box.top, y));
    const front = insideFace(x, y, frame);
    const span = 0.45 + 0.55 * vary;
    data[o] = x; data[o + 1] = y; data[o + 2] = front ? 1 : 0;
    data[o + 4] = 2.3 + vary * 1.5;
    data[o + 5] = (front ? RAIN_FRONT_ALPHA : RAIN_ALPHA) * span;
    data[o + 6] = frame.faceWidth * (0.07 + vary * 0.13);
  }
  state.time = (state.time ?? 0) + step;
  if (splashes) stepSplashes(splashes, step);
  return state;
}

/** Sparkles live in a box around the cloud quad. Design margin, in face widths. */
export const SPARKLE_MARGIN = 0.2;
export function sparkleBox(place, frame) {
  const m = SPARKLE_MARGIN * frame.faceWidth;
  return {left: place.cx - place.halfW - m, right: place.cx + place.halfW + m, top: place.cy - place.halfH - m, bottom: place.cy + place.halfH + m};
}

export function createSparkles(frame, place, rng = Math.random) {
  const box = sparkleBox(place, frame);
  const data = new Float32Array(SPARKLE_CAP * PARTICLE_STRIDE);
  const fw = frame.faceWidth;
  for (let i = 0; i < SPARKLE_CAP; i++) {
    const along = (i + 0.5) / SPARKLE_CAP;
    const rx = place.halfW * 0.92;
    // An arc across the top of the cloud quad (image y grows downward, so the crest is the smaller y).
    const x = place.cx + Math.cos(Math.PI * (1 - along)) * rx;
    const y = place.cy - Math.sin(Math.PI * along) * place.halfH * 0.42;
    const size = fw * (0.012 + rng() * 0.008);
    writeParticle(data, i,
      Math.min(box.right, Math.max(box.left, x)),
      Math.min(box.bottom, Math.max(box.top, y)),
      1, rng() * Math.PI * 2, size, 0.85, size, rng() * Math.PI * 2);
  }
  return {data, count: SPARKLE_CAP};
}

export function stepSparkles(state, dt, frame, place) {
  const box = sparkleBox(place, frame);
  const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
  const data = state.data;
  for (let i = 0; i < state.count; i++) {
    const o = i * PARTICLE_STRIDE;
    const phase = data[o + 7];
    data[o] = wrap(data[o] + Math.cos(phase) * frame.faceWidth * 0.08 * step, box.left, box.right);
    data[o + 1] = wrap(data[o + 1] + Math.sin(phase * 1.3) * frame.faceWidth * 0.06 * step, box.top, box.bottom);
    data[o + 3] = data[o + 3] + 0.8 * step;
    data[o + 5] = 0.45 + 0.5 * (0.5 + 0.5 * Math.sin((state.time ?? 0) * 3 + phase));
  }
  state.time = (state.time ?? 0) + step;
  return state;
}

export function sparkleInBox(x, y, box) {
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}
