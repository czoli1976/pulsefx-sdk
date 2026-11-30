import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assignVideoSource, releaseVideoSource} from './video-source.mjs';

function fakeVideo(attrs = {}) {
  const attributes = {...attrs};
  return {
    srcObject: null,
    readyState: 0,
    currentSrc: attributes.src || '',
    paused: false,
    getAttribute(name) { return attributes[name] ?? null; },
    removeAttribute(name) { delete attributes[name]; },
    setAttribute(name, value) { attributes[name] = value; },
    pause() { this.paused = true; },
    loadCount: 0,
    load() { this.loadCount++; },
    set src(value) { this.assigned = value; attributes.src = value; },
    get src() { return attributes.src ?? ''; },
  };
}

test('releasing a file source removes src and calls load()', () => {
  const video = fakeVideo({src: 'loop.mp4'});
  video.srcObject = {getTracks: () => []};
  releaseVideoSource(video);
  assert.equal(video.srcObject, null);
  assert.equal(video.paused, true);
  assert.equal(video.getAttribute('src'), null);
  assert.equal(video.loadCount, 1);
});

test('a camera stream with no src attribute is not reloaded', () => {
  const video = fakeVideo();
  video.srcObject = {id: 'cam'};
  releaseVideoSource(video);
  assert.equal(video.srcObject, null);
  assert.equal(video.loadCount, 0);
});

test('the next assignment does not consult currentSrc', () => {
  const video = fakeVideo({src: 'old.mp4'});
  video.currentSrc = 'old.mp4';
  video.readyState = 0;
  releaseVideoSource(video);
  assignVideoSource(video, 'backgrounds/loop.mp4');
  assert.equal(video.assigned, 'backgrounds/loop.mp4');
  assert.equal(video.getAttribute('src'), 'backgrounds/loop.mp4');
});
