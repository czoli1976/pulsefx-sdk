import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BackgroundSource, cameraSyncTime, normaliseBackgroundSource} from './background-source.js';

test('camera sync wraps the background duration', () => {
  assert.equal(cameraSyncTime(10.5, 3), 1.5);
  assert.equal(cameraSyncTime(3, 3), 0);
  assert.equal(cameraSyncTime(-1, 4), 3);
});

test('a file url and an image url take different paths', () => {
  assert.equal(normaliseBackgroundSource('/backgrounds/loop.mp4').kind, 'video-url');
  assert.equal(normaliseBackgroundSource('/backgrounds/beach.jpg').kind, 'image-url');
  const spec = normaliseBackgroundSource({video: '/backgrounds/loop.mp4', sync: 'camera', fit: 'contain', muted: true});
  assert.equal(spec.sync, 'camera');
  assert.equal(spec.fit, 'contain');
  assert.equal(spec.muted, true);
  assert.equal(spec.loop, true);
});

test('presentedFrames dedupes uploads and stop releases an owned video', async () => {
  const events = [];
  let callback = null;
  const video = {
    muted: false,
    loop: false,
    duration: 3,
    currentTime: 0,
    srcObject: null,
    attributes: {},
    paused: false,
    getAttribute(name) { return this.attributes[name] ?? null; },
    removeAttribute(name) { delete this.attributes[name]; },
    set src(value) { this.attributes.src = value; this.assigned = value; },
    get src() { return this.attributes.src ?? ''; },
    pause() { this.paused = true; },
    play() { this.played = true; this.paused = false; },
    load() { this.loaded = (this.loaded || 0) + 1; },
    cancelVideoFrameCallback() { this.cancelled = true; },
  };
  const source = new BackgroundSource({
    sink: (event) => events.push(event.metadata?.presentedFrames ?? event.kind),
    createVideo: () => video,
    requestFrame(_video, tick) {
      callback = tick;
      return 1;
    },
  });
  await source.setSource({video: '/backgrounds/loop.mp4', loop: true, muted: true});
  assert.equal(video.played, true);
  assert.equal(video.muted, true);
  callback(0, {presentedFrames: 4});
  callback(1, {presentedFrames: 4});
  callback(2, {presentedFrames: 5});
  assert.deepEqual(events, [4, 5]);
  source.stop();
  assert.equal(video.loaded, 1);
  assert.equal(video.getAttribute('src'), null);
  assert.equal(video.cancelled, true);
});
