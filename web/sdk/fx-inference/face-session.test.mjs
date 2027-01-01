// End-to-end on the box: tract (sdk/pulsefx-video/pulsefx_video_face.wasm, CPU, NNEF) runs BlazeFace + the 256 Face Landmarker on a
// 720p sample frame (a raw RGBA fixture is decoded here with ffmpeg when present), then pose and head frame.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createFaceSession} from './face-session.mjs';
import {loadTract} from './tract-cpu.mjs';
import {rodrigues} from './face-track.mjs';

const root = new URL('../../', import.meta.url);
const f = p => new URL(p, root);
const assets = ['sdk/pulsefx-video/pulsefx_video_face.wasm', 'samples/playground/weights/face/blaze_face_short_range.nnef.tgz', 'samples/playground/weights/face/face_landmarks.nnef.tgz', 'samples/playground/weights/face/canonical_face_model.obj', 'sdk/public/samples/sample-call-720p.mp4', 'samples/playground/weights/face/face_landmark_192.nnef.tgz'];
let ffmpeg = true; try { execFileSync('ffmpeg', ['-version'], {stdio: 'ignore'}); } catch { ffmpeg = false; }
const missing = assets.filter(a => !existsSync(f(a)));
const skip = !ffmpeg ? 'ffmpeg is not installed' : missing.length ? `missing ${missing.join(', ')}` : false;

function readers(rgba, W, H, cropSize = 256) {
  const sample = (sx, sy, out, o) => {
    const x0 = Math.floor(sx - 0.5), y0 = Math.floor(sy - 0.5), fx = sx - 0.5 - x0, fy = sy - 0.5 - y0;
    for (let c = 0; c < 3; c++) {
      let v = 0;
      for (const [dx, dy, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
        const xx = x0 + dx, yy = y0 + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) v += w * rgba[(yy * W + xx) * 4 + c];
      }
      out[o + c] = v;
    }
    out[o + 3] = 255;
  };
  const warp = (size, map) => { const d = new Uint8ClampedArray(size * size * 4); for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const [sx, sy] = map(x + 0.5, y + 0.5); sample(sx, sy, d, (y * size + x) * 4); } return d; };
  return {
    detector: lb => warp(lb.size, (u, v) => [(u - lb.padX) / lb.scale, (v - lb.padY) / lb.scale]),
    crop: c => warp(cropSize, (u, v) => [c.x + u * c.size / cropSize, c.y + v * c.size / cropSize]),
  };
}

test('tract CPU: detector + landmarker + solvePnP track the face in the 720p sample', {skip, timeout: 60000}, async () => {
  const W = 640, H = 360;
  const rgba = execFileSync('ffmpeg', ['-v', 'error', '-ss', '2', '-i', f('sdk/public/samples/sample-call-720p.mp4').pathname, '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], {maxBuffer: 1 << 24});
  const tract = await loadTract(readFileSync(f(assets[0])));
  const s = createFaceSession({tract, detectorBytes: readFileSync(f(assets[1])), landmarkerBytes: readFileSync(f(assets[2])), canonicalObj: readFileSync(f(assets[3]), 'utf8')});
  const px = readers(rgba, W, H);
  const a = s.track(px, W, H, 0);
  assert.equal(a.tracked, true); assert.equal(a.detectorRan, true);
  assert.ok(a.presence > 0.9);
  assert.ok(a.rmsPx < 8, `reprojection rms ${a.rmsPx} px`);
  const [ex, ey] = a.frame.anchors.eyes;
  assert.ok(ex > 280 && ex < 360 && ey > 130 && ey < 180, `eyes at ${ex},${ey} (face is centred in the sample)`);
  const R = a.pose.R; assert.ok(R[8] < -0.9, 'face normal points at the camera');
  assert.ok(a.pose.t[2] > 30 && a.pose.t[2] < 200, `distance ${a.pose.t[2]} cm (canonical scale)`);
  // props-fix: landmarks come back, the lip anchor is the mean of the nose base (2) and upper-lip top (0), and the face width
  // is the cheek distance corrected for yaw (the sample is near frontal, so the correction is small).
  assert.equal(a.landmarks.length, 478 * 3);
  const lm = i => [a.landmarks[i * 3], a.landmarks[i * 3 + 1]];
  assert.ok(Math.hypot(a.frame.anchors.lip[0] - (lm(2)[0] + lm(0)[0]) / 2, a.frame.anchors.lip[1] - (lm(2)[1] + lm(0)[1]) / 2) < 1e-3);
  assert.ok(a.frame.anchors.nose[1] < a.frame.anchors.lip[1] && a.frame.anchors.lip[1] < a.frame.anchors.chin[1], 'nose tip above lip anchor above chin');
  const cheeks = Math.hypot(lm(234)[0] - lm(454)[0], lm(234)[1] - lm(454)[1]);
  assert.ok(a.frame.faceWidth >= cheeks && a.frame.faceWidth < cheeks * 1.1, `face width ${a.frame.faceWidth.toFixed(1)} vs cheeks ${cheeks.toFixed(1)}`);
  const b = s.track(px, W, H, 33);
  assert.equal(b.detectorRan, false, 'second run tracks from the landmarks, no detector');
  assert.equal(b.tracked, true);
  assert.ok(Math.hypot(b.frame.anchors.eyes[0] - ex, b.frame.anchors.eyes[1] - ey) < 3, 'same frame, stable anchor');
});

test('props speed: the 192 landmarker tracks the same face; the detector is skipped while tracking; motion and warm-up', {skip, timeout: 90000}, async () => {
  const W = 640, H = 360;
  const rgba = execFileSync('ffmpeg', ['-v', 'error', '-ss', '2', '-i', f('sdk/public/samples/sample-call-720p.mp4').pathname, '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], {maxBuffer: 1 << 24});
  const tract = await loadTract(readFileSync(f(assets[0])));
  const mk = (file, size, options = {}) => createFaceSession({tract, detectorBytes: readFileSync(f(assets[1])), landmarkerBytes: readFileSync(f(file)), canonicalObj: readFileSync(f(assets[3]), 'utf8'), options: {landmarkerSize: size, ...options}});
  const accurate = mk(assets[2], 256), fast = mk(assets[5], 192);
  assert.equal(accurate.landmarkerSize, 256); assert.equal(fast.landmarkerSize, 192);
  const a = accurate.track(readers(rgba, W, H, 256), W, H, 0), b = fast.track(readers(rgba, W, H, 192), W, H, 0);
  assert.equal(b.tracked, true); assert.ok(b.presence > 0.9); assert.ok(b.rmsPx < 8, `reprojection rms ${b.rmsPx} px`);
  assert.equal(b.landmarks.length, 468 * 3, 'the 192 model has 468 points');
  // Disagreement with the 256 model on this frame (smoothing has no history yet): anchors within 5% of the face width.
  for (const name of ['forehead', 'eyes', 'nose', 'lip']) {
    const d = Math.hypot(a.frame.anchors[name][0] - b.frame.anchors[name][0], a.frame.anchors[name][1] - b.frame.anchors[name][1]) / a.frame.faceWidth;
    assert.ok(d < 0.05, `${name} differs by ${(d * 100).toFixed(1)}% of the face width`);
  }
  assert.ok(Math.abs(a.frame.faceWidth / b.frame.faceWidth - 1) < 0.1);
  assert.deepEqual(b.motion, {speed: 0, angular: 0}, 'first result has no motion yet');
  let detectorRuns = b.detectorRan ? 1 : 0, last = b;
  const px = readers(rgba, W, H, 192);
  for (let i = 1; i < 40; i++) { last = fast.track(px, W, H, i * 33); assert.equal(last.tracked, true); if (last.detectorRan) detectorRuns++; }
  assert.equal(detectorRuns, 1, 'one detector run in 40 tracked frames (default safety refresh is every 90 runs)');
  assert.ok(last.motion.speed < 0.05 && last.motion.angular < 0.05, `a still image has no motion (${JSON.stringify(last.motion)})`);
  // A shifted image moves the nose: speed is in face widths per second.
  const shifted = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const sx = x - 20; if (sx >= 0) shifted.set(rgba.subarray((y * W + sx) * 4, (y * W + sx) * 4 + 4), (y * W + x) * 4); }
  const m = fast.track(readers(shifted, W, H, 192), W, H, 40 * 33 + 100);
  assert.ok(m.motion.speed > 0.2, `20 px shift in 100 ms -> ${m.motion.speed.toFixed(2)} face widths/s`);
  // redetectEvery is honoured.
  const often = mk(assets[5], 192, {redetectEvery: 3}); let runs = 0; for (let i = 0; i < 9; i++) if (often.track(px, W, H, i * 33).detectorRan) runs++;
  assert.equal(runs, 3);
});
