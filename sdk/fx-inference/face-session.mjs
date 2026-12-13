// BlazeFace short-range + 256x256 Face Landmarker (float32 Tract NNEF) on tract wasm CPU, with ROI tracking, solvePnP and
// One Euro smoothing. New fx-sdk file. Environment-free: the caller supplies `prepare(bitmap-like) -> {detector(lb),
// crop(c)}` pixel readers, so the browser worker (OffscreenCanvas) and the Node tests (raw RGBA) share it.
import * as FT from './face-track.mjs';

// ASSUMPTIONS (not tuned on a real camera): focal length = image width (about 53 degrees horizontal field of view, as in
// COD-5); re-run the detector every 90 landmark runs even while tracking (the ROI comes from the previous landmarks, so the
// detector only runs on loss, on a low presence score, and this safety refresh; it was every 30 before the speed work);
// One Euro minCutoff 1.0 Hz / beta 0.05 for 2D anchors and pose translation, minCutoff 1.5 / beta 0.3 for the rotation quaternion.
// `landmarkerSize` is the landmarker's square input (256: Face Landmarker f32; 192: MediaPipe's smaller 468-point face_landmark
// f32, ~3x faster on tract wasm, see weights/face/PROVENANCE.md). `warmup` runs both models once on a blank input at load so the
// first camera frame does not pay tract's first-run cost.
export const FACE_DEFAULTS = Object.freeze({redetectEvery: 90, focalScale: 1.0, smoothing: true, landmarkerSize: FT.LANDMARKER_SIZE, warmup: true});

export function createFaceSession({tract, detectorBytes, landmarkerBytes, canonicalObj, options = {}}) {
  const opts = {...FACE_DEFAULTS, ...options};
  const det = tract.load(detectorBytes, [[1, FT.DETECTOR_SIZE, FT.DETECTOR_SIZE, 3]]);
  const size = opts.landmarkerSize;
  const lm = tract.load(landmarkerBytes, [[1, size, size, 3]]);
  if (opts.warmup) { det.run(); lm.run(); }
  const anchors = FT.blazeAnchors();
  const mesh = FT.parseObj(canonicalObj);
  const posePts = FT.posePoints(mesh.vertices);
  let roi = null, sinceDetect = 0, lastPose = null, lastMotion = null;
  const frameFilter = new FT.VectorFilter(15, {minCutoff: 1.0, beta: 0.05}, [10]);
  const tFilter = new FT.VectorFilter(3, {minCutoff: 1.0, beta: 0.05});
  const qFilter = new FT.VectorFilter(4, {minCutoff: 1.5, beta: 0.3});
  const reset = () => { roi = null; lastPose = null; lastMotion = null; frameFilter.reset(); tFilter.reset(); qFilter.reset(); };

  /** One tracking step. `pixels.detector(lb)` returns 128x128 RGBA of the letterboxed image; `pixels.crop(c)` size x size
   *  RGBA (size = opts.landmarkerSize) of the square crop c. Returns the head (image pixels) plus per-stage timings. */
  function track(pixels, width, height, tMs) {
    const t0 = performance.now();
    let detMs = 0, detectorRan = false;
    if (!roi || sinceDetect >= opts.redetectEvery) {
      const td = performance.now();
      const lb = FT.letterbox(width, height, FT.DETECTOR_SIZE);
      FT.rgbaToTensorInto(det.input(0), pixels.detector(lb), FT.DETECTOR_SIZE, FT.DETECTOR_SIZE, 'blaze');
      det.run();
      const best = FT.decodeBest(det.output(0), det.output(1), anchors);
      detMs = performance.now() - td; detectorRan = true; sinceDetect = 0;
      if (!best) { reset(); return {tracked: false, detectorRan, timings: {detMs, lmMs: 0, pnpMs: 0, totalMs: performance.now() - t0}}; }
      roi = FT.cropFromDetection(best, lb);
    }
    sinceDetect++;
    const tp = performance.now();
    FT.rgbaToTensorInto(lm.input(0), pixels.crop(roi), size, size, 'mesh');
    const prepMs = performance.now() - tp;
    const tl = performance.now();
    lm.run();
    const raw = lm.output(0).slice(0, 478 * 3);   // 478 points (256 model) or 468 (192 model): length decides below
    const presence = FT.sigmoid(lm.output(1)[0]);
    const lmMs = performance.now() - tl;
    if (presence < FT.PRESENCE_MIN) { reset(); return {tracked: false, presence, detectorRan, timings: {detMs, prepMs, lmMs, pnpMs: 0, totalMs: performance.now() - t0}}; }
    const pts = FT.landmarksToImage(raw, roi, size);
    const usedCrop = roi;
    roi = FT.cropFromLandmarks(pts);
    const tq = performance.now();
    const focal = width * opts.focalScale, cx = width / 2, cy = height / 2;
    const solved = FT.solvePnP(posePts, FT.poseObservations(pts), focal, cx, cy, {start: lastPose ?? FT.FRONTAL_POSE, iterations: lastPose ? 4 : 8});
    lastPose = solved.pose;
    let R = FT.rodrigues(solved.pose), t = solved.pose.slice(3);
    const pnpMs = performance.now() - tq;
    let frame = FT.headFrame(pts);
    // Sticker sizes and offsets are in face widths. The cheek-to-cheek distance shrinks as the head turns (about cos yaw), which
    // would shrink a hat or moustache with it; undo that with the yaw from the solved pose (capped at cos 0.75: beyond that one
    // cheek is half hidden and the landmarks are weaker anyway).
    const cosYaw = Math.max(0.75, Math.sqrt(Math.max(0, 1 - R[6] * R[6])));
    frame = {...frame, faceWidth: frame.faceWidth / cosYaw, eyeSpan: frame.eyeSpan / cosYaw};
    if (opts.smoothing) {
      const a = frame.anchors;
      const f = frameFilter.filter([...a.forehead, ...a.eyes, ...a.nose, ...a.lip, ...a.chin, frame.roll, frame.eyeSpan, frame.faceWidth, 0, 0], tMs);
      frame = {anchors: {forehead: [f[0], f[1]], eyes: [f[2], f[3]], nose: [f[4], f[5]], lip: [f[6], f[7]], chin: [f[8], f[9]]}, roll: f[10], eyeSpan: f[11], faceWidth: f[12]};
      let q = FT.rotationToQuat(R);
      const prevQ = qFilter.f[0].x === null ? null : qFilter.f.map(g => g.x);
      if (prevQ && q[0] * prevQ[0] + q[1] * prevQ[1] + q[2] * prevQ[2] + q[3] * prevQ[3] < 0) q = q.map(v => -v);   // same hemisphere
      R = FT.quatToRotation(qFilter.filter(q, tMs));
      t = tFilter.filter(t, tMs);
    }
    // Motion of the smoothed head since the previous run: nose travel in face widths per second and rotation in rad/s. The
    // page-thread scheduler (pulsefx-video/face-tracker.mjs) uses it to run every frame while the head moves and less often when still.
    let motion = {speed: 0, angular: 0};
    const nose = frame.anchors.nose;
    if (lastMotion && tMs > lastMotion.t) {
      const dt = (tMs - lastMotion.t) / 1000;
      motion = {speed: Math.hypot(nose[0] - lastMotion.nose[0], nose[1] - lastMotion.nose[1]) / Math.max(1, frame.faceWidth) / dt, angular: FT.rotationAngleBetween(lastMotion.R, R) / dt};
    }
    lastMotion = {t: tMs, nose: [nose[0], nose[1]], R: Array.from(R)};
    return {
      tracked: true, presence, detectorRan, crop: usedCrop, rmsPx: solved.rmsPx, landmarks: pts, motion,
      frame, pose: {R, t}, camera: {focal, cx, cy}, width, height,
      timings: {detMs, prepMs, lmMs, pnpMs, totalMs: performance.now() - t0},
    };
  }
  return {track, reset, canonical: mesh, landmarkerSize: size};
}
