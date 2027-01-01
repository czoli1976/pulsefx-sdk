// Mood rain cloud and seasonal particles. Thresholds are the design deltas in weather.mjs, checked against the
// canonical face mesh (measured neutrals) and against synthetic landmarks. No camera timings.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseObj} from '../fx-inference/face-track.mjs';
import {MAX_PROPS} from './props.mjs';
import {
  MOUTH_NEUTRAL_DROP, BROW_NEUTRAL_GAP, MOOD_THRESHOLDS, MOOD_LANDMARKS, expressionSignals, stepMood,
  SEASON_BY_MONTH, seasonForMonth, seasonForDate, resolvedSeason, seasonCount, SEASON_CAP,
  createSeasonParticles, stepSeason, particleInBounds, PARTICLE_STRIDE, stepMoodBlend, particleExtent,
  cloudPlacement, createRain, stepRain, rainInBox, rainBox, RAIN_ALPHA, RAIN_FRONT_ALPHA, insideFace,
  createSparkles, stepSparkles, sparkleInBox, sparkleBox, normaliseWeather, mulberry32,
  thunderFlash, THUNDER_PERIOD, RAIN_CAP,
} from './weather.mjs';

const mesh = parseObj(readFileSync(new URL('../../samples/playground/weights/face/canonical_face_model.obj', import.meta.url), 'utf8'));
const V = mesh.vertices;
const at = i => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
const cheek = Math.hypot(at(234)[0] - at(454)[0], at(234)[1] - at(454)[1], at(234)[2] - at(454)[2]);

function project(roll, nudge) {
  const nose = at(MOOD_LANDMARKS.nose);
  const xy = new Float32Array(468 * 2);
  const c = Math.cos(roll), s = Math.sin(roll);
  for (let i = 0; i < 468; i++) {
    let x = (V[i * 3] - nose[0]) / cheek * 300;
    let y = -(V[i * 3 + 1] - nose[1]) / cheek * 300;
    if (nudge) { const n = nudge(i, x, y); x = n[0]; y = n[1]; }
    xy[i * 2] = 640 + c * x - s * y;
    xy[i * 2 + 1] = 360 + s * x + c * y;
  }
  return xy;
}
function eyeRoll(xy) {
  return Math.atan2(xy[263 * 2 + 1] - xy[33 * 2 + 1], xy[263 * 2] - xy[33 * 2]);
}
const frameOf = (xy, roll) => ({roll, faceWidth: 300, anchors: {
  forehead: [xy[10 * 2], xy[10 * 2 + 1]],
  eyes: [(xy[33 * 2] + xy[263 * 2]) / 2, (xy[33 * 2 + 1] + xy[263 * 2 + 1]) / 2],
  nose: [xy[1 * 2], xy[1 * 2 + 1]],
  chin: [xy[152 * 2], xy[152 * 2 + 1]],
}});

test('canonical neutrals match the measured mouth drop and brow gap', () => {
  const midY = (at(13)[1] + at(14)[1]) / 2, cornerY = (at(61)[1] + at(291)[1]) / 2;
  const browY = (at(105)[1] + at(334)[1]) / 2, lidY = (at(159)[1] + at(386)[1]) / 2;
  assert.ok(Math.abs((midY - cornerY) / cheek - MOUTH_NEUTRAL_DROP) < 1e-12);
  assert.ok(Math.abs((browY - lidY) / cheek - BROW_NEUTRAL_GAP) < 1e-12);
  const xy = project(0);
  const signals = expressionSignals(xy, frameOf(xy, eyeRoll(xy)));
  assert.ok(Math.abs(signals.mouthDrop - MOUTH_NEUTRAL_DROP) < 1e-6, signals.mouthDrop);
  assert.ok(Math.abs(signals.browGap - BROW_NEUTRAL_GAP) < 1e-6, signals.browGap);
  assert.equal(stepMood({mood: 'idle'}, signals).mood, 'idle');
});

test('a rolled head gives the same neutral signals', () => {
  const xy = project(0.4);
  const signals = expressionSignals(xy, frameOf(xy, eyeRoll(xy)));
  assert.ok(Math.abs(signals.mouthDrop - MOUTH_NEUTRAL_DROP) < 1e-5);
  assert.ok(Math.abs(signals.browGap - BROW_NEUTRAL_GAP) < 1e-5);
});

test('frown needs mouth-corner drop and brow lowering, with hysteresis; a wide smile stops the rain', () => {
  const T = MOOD_THRESHOLDS;
  const fw = 300;
  const extra = 0.002; // past the threshold: the canonical projection is a few ulps short of the exact enter value
  const frown = project(0, (i, x, y) => {
    if (i === 61 || i === 291) return [x, y + (T.mouthFrownEnter - MOUTH_NEUTRAL_DROP + extra) * fw];
    if (i === 105 || i === 334) return [x, y + (BROW_NEUTRAL_GAP - T.browFrownEnter + extra) * fw];
    return [x, y];
  });
  const entered = expressionSignals(frown, frameOf(frown, eyeRoll(frown)));
  assert.ok(entered.mouthDrop >= T.mouthFrownEnter - 1e-6, entered.mouthDrop);
  assert.ok(entered.browGap <= T.browFrownEnter + 1e-6, entered.browGap);
  assert.equal(stepMood({mood: 'idle'}, entered).mood, 'rain');

  let s = {mood: 'idle'};
  s = stepMood(s, {mouthDrop: T.mouthFrownEnter, browGap: T.browNeutralGap});
  assert.equal(s.mood, 'idle', 'mouth alone does not frown');
  s = stepMood(s, {mouthDrop: MOUTH_NEUTRAL_DROP, browGap: T.browFrownEnter});
  assert.equal(s.mood, 'idle', 'brows alone do not frown');
  s = stepMood(s, {mouthDrop: T.mouthFrownEnter - 1e-6, browGap: T.browFrownEnter});
  assert.equal(s.mood, 'idle', 'just under the mouth enter threshold');
  s = stepMood(s, {mouthDrop: T.mouthFrownEnter, browGap: T.browFrownEnter});
  assert.equal(s.mood, 'rain');
  s = stepMood(s, {mouthDrop: (T.mouthFrownEnter + T.mouthFrownHold) / 2, browGap: (T.browFrownEnter + T.browFrownHold) / 2});
  assert.equal(s.mood, 'rain', 'between enter and hold the rain holds');
  s = stepMood(s, {mouthDrop: T.mouthFrownEnter, browGap: T.browFrownHold + 1e-4});
  assert.equal(s.mood, 'idle', 'brows above the hold threshold release the rain');

  s = stepMood({mood: 'rain'}, {mouthDrop: T.mouthSmileEnter, browGap: T.browFrownEnter});
  assert.equal(s.mood, 'rainbow', 'a wide smile stops the rain');
  s = stepMood(s, {mouthDrop: (T.mouthSmileEnter + T.mouthSmileHold) / 2, browGap: BROW_NEUTRAL_GAP});
  assert.equal(s.mood, 'rainbow', 'between smile enter and hold the rainbow holds');
  s = stepMood(s, {mouthDrop: T.mouthSmileHold + 1e-4, browGap: BROW_NEUTRAL_GAP});
  assert.equal(s.mood, 'idle');
  s = stepMood({mood: 'rainbow'}, {mouthDrop: T.mouthFrownEnter, browGap: T.browFrownEnter});
  assert.equal(s.mood, 'rain');
  assert.equal(stepMood({mood: 'idle'}, null).mood, 'idle');
});

test('local month maps onto snow, blossom, summer and autumn leaves', () => {
  const expect = ['snow', 'snow', 'cherry-blossom', 'cherry-blossom', 'cherry-blossom', 'summer', 'summer', 'summer', 'autumn-leaves', 'autumn-leaves', 'autumn-leaves', 'snow'];
  for (let month = 1; month <= 12; month++) {
    assert.equal(seasonForMonth(month), expect[month - 1], month);
    assert.equal(SEASON_BY_MONTH[month], expect[month - 1]);
    assert.equal(seasonForDate(new Date(2026, month - 1, 15, 12, 0, 0)), expect[month - 1]);
  }
  assert.equal(resolvedSeason('auto', new Date(2026, 0, 2)), 'snow');
  assert.equal(resolvedSeason('auto', new Date(2026, 5, 2)), 'summer');
  assert.equal(resolvedSeason('auto', new Date(2026, 6, 2)), 'summer');
  assert.equal(resolvedSeason('auto', new Date(2026, 7, 2)), 'summer');
  assert.equal(resolvedSeason('summer', new Date(2026, 0, 2)), 'summer');
  assert.equal(resolvedSeason('snow', new Date(2026, 6, 2)), 'snow');
  assert.equal(resolvedSeason('off', new Date(2026, 0, 2)), 'off');
  assert.throws(() => seasonForMonth(0), RangeError);
  assert.throws(() => seasonForMonth(13), RangeError);
  assert.equal(seasonCount(0), 0);
  assert.equal(seasonCount(1), SEASON_CAP);
  assert.equal(seasonCount(0.55), 220);
  assert.equal(SEASON_CAP, 400);
});

test('the drawn mood eases toward rain and rainbow instead of jumping', () => {
  let shown = 0;
  shown = stepMoodBlend(shown, 'rain', 0.05);
  assert.ok(shown > 0 && shown < 0.3, shown);
  for (let i = 0; i < 40; i++) shown = stepMoodBlend(shown, 'rain', 0.05);
  assert.ok(shown > 0.95, shown);
  const mid = stepMoodBlend(1, 'rainbow', 0.05);
  assert.ok(mid > 1 && mid < 1.3, mid);
  assert.equal(stepMoodBlend(0, 'idle', 0), 0);
});

test('snow flakes and autumn leaves stay readable at 720p', () => {
  const state = createSeasonParticles(SEASON_CAP, 1280, 720, mulberry32(4));
  stepSeason(state, 0.016, 1280, 720, 'snow');
  let max = 0;
  for (let i = 0; i < state.count; i++) max = Math.max(max, state.data[i * PARTICLE_STRIDE + 4], state.data[i * PARTICLE_STRIDE + 6]);
  assert.ok(max < 18, max);
  assert.ok(max > 6, max);
  const leaf = particleExtent('autumn-leaves', 2, 1, 720);
  assert.ok(leaf.halfH > leaf.halfW);
  assert.ok(leaf.halfH > 40, leaf.halfH);
  const flare = particleExtent('summer', 0, 6.2, 720);
  assert.ok(flare.halfW > 10);
});

test('season particles stay inside the padded frame, including after a wrap', () => {
  const width = 1280, height = 720;
  const state = createSeasonParticles(SEASON_CAP, width, height, mulberry32(4));
  for (const mode of ['snow', 'autumn-leaves', 'cherry-blossom', 'summer']) {
    for (let n = 0; n < 240; n++) stepSeason(state, 0.05, width, height, mode);
    for (let i = 0; i < state.count; i++) assert.equal(particleInBounds(state.data, i, width, height), true, `${mode} ${i}`);
  }
  state.data[0] = width + 5000;
  state.data[1] = -4000;
  stepSeason(state, 0.016, width, height, 'snow');
  assert.equal(particleInBounds(state.data, 0, width, height), true);
  const empty = createSeasonParticles(0, width, height, mulberry32(1));
  stepSeason(empty, 1, width, height, 'snow');
  assert.equal(empty.count, 0);
});

test('rain stays in the head box and is fainter over the face; sparkles stay by the cloud', () => {
  const xy = project(0.2);
  const frame = frameOf(xy, eyeRoll(xy));
  const place = cloudPlacement(frame);
  assert.ok(place.halfW > 0 && Number.isFinite(place.cx));
  const flat = cloudPlacement({...frame, roll: 0});
  assert.notEqual(place.cx, flat.cx);
  const rain = createRain(frame, place, mulberry32(8));
  let front = 0, back = 0;
  for (let n = 0; n < 180; n++) stepRain(rain, 0.05, frame, place);
  const box = rainBox(frame, place);
  for (let i = 0; i < rain.count; i++) {
    const o = i * PARTICLE_STRIDE;
    assert.equal(rainInBox(rain.data[o], rain.data[o + 1], box), true, i);
    if (rain.data[o + 2] === 1) { front++; assert.ok(rain.data[o + 5] <= RAIN_FRONT_ALPHA + 1e-4); assert.equal(insideFace(rain.data[o], rain.data[o + 1], frame), true); }
    else { back++; assert.ok(rain.data[o + 5] > RAIN_FRONT_ALPHA && rain.data[o + 5] <= RAIN_ALPHA + 1e-4); }
  }
  assert.ok(front > 0 && back > 0, `front ${front} back ${back}`);
  const spark = createSparkles(frame, place, mulberry32(9));
  const sbox = sparkleBox(place, frame);
  for (let n = 0; n < 180; n++) stepSparkles(spark, 0.05, frame, place);
  for (let i = 0; i < spark.count; i++) {
    const o = i * PARTICLE_STRIDE;
    assert.equal(sparkleInBox(spark.data[o], spark.data[o + 1], sbox), true, i);
    assert.ok(Number.isFinite(spark.data[o + 3]));
  }
});

test('thunder flashes only while it rains, twice in each period', () => {
  assert.equal(thunderFlash(0.02, false), 0);
  assert.ok(thunderFlash(0.04, true) > 0.8);
  assert.equal(thunderFlash(0.11, true), 0);
  assert.ok(thunderFlash(0.20, true) > 0.4);
  assert.equal(thunderFlash(THUNDER_PERIOD + 0.11, true), 0);
  assert.ok(RAIN_CAP >= 96);
  const rain = createRain(
    {faceWidth: 200, anchors: {eyes: [100, 80], forehead: [100, 40], chin: [100, 140]}, roll: 0},
    {cx: 100, cy: 20, halfW: 40, halfH: 28, cos: 1, sin: 0},
    mulberry32(3),
  );
  assert.ok(rain.data[4] >= 2.3, rain.data[4]);
});

test('weather is not a prop: normaliseWeather rejects a bad mode and MAX_PROPS stays 8', () => {
  assert.equal(MAX_PROPS, 8);
  const w = normaliseWeather({cloud: true, season: 'auto', density: 0.4, preview: 'rain'});
  assert.equal(w.season, 'auto');
  assert.throws(() => normaliseWeather({season: 'winter'}), RangeError);
  assert.equal(normaliseWeather({season: 'summer'}).season, 'summer');
  assert.throws(() => normaliseWeather({density: 2}), RangeError);
  assert.equal(normaliseWeather({}).cloud, false);
});

test('the shaders are procedural and the season pass discards the person', () => {
  const season = readFileSync(new URL('./shaders/season.wgsl', import.meta.url), 'utf8');
  const cloud = readFileSync(new URL('./shaders/mood-cloud.wgsl', import.meta.url), 'utf8');
  assert.match(season, /fn fs_behind/);
  assert.match(season, /person_mask/);
  assert.match(season, /discard/);
  assert.match(cloud, /fn cloud_sdf/);
  assert.match(cloud, /fn fbm/);
  assert.match(cloud, /fn rainbow/);
  assert.doesNotMatch(season + cloud, /https?:\/\//);
});

test('video-effects asks the existing landmarker for the cloud and does not add a worker command', () => {
  const ve = readFileSync(new URL('../pulsefx-video/video-effects.mjs', import.meta.url), 'utf8');
  assert.match(ve, /setWeather\(next = \{\}\)/);
  assert.match(ve, /expressionSignals\(paintLandmarks, mapped\.frame\)/);
  assert.match(ve, /prop: \{weather\}/);
  const worker = readFileSync(new URL('../pulsefx-video/worker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /setWeather|weatherSpec/);
});
