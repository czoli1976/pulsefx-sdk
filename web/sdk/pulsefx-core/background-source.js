// Decodes the backgroundReplace source on the main thread. A video plays muted
// and looping here; requestVideoFrameCallback posts a VideoFrame only when
// presentedFrames changes. The camera clock is not stalled on this decoder.
// Stopping or swapping the element goes through releaseVideoSource so Chrome
// does not keep the old currentSrc.

import {isNewSourceFrame} from './frame-rate.mjs';
import {assignVideoSource, releaseVideoSource} from './video-source.mjs';

export function cameraSyncTime(seconds, duration) {
  if (!(duration > 0) || !Number.isFinite(seconds)) return 0;
  const wrapped = seconds % duration;
  return wrapped < 0 ? wrapped + duration : wrapped;
}

export function normaliseBackgroundSource(source) {
  if (typeof source === 'string') {
    const video = /\.(mp4|webm|ogv)(\?|#|$)/i.test(source);
    return video
      ? {kind: 'video-url', url: source, loop: true, muted: true, sync: 'realtime', fit: 'cover'}
      : {kind: 'image-url', url: source, fit: 'cover'};
  }
  if (source && typeof source === 'object' && ('video' in source || source.kind === 'video-url')) {
    const video = source.video ?? source.url;
    const url = typeof video === 'string' ? video : null;
    return {
      kind: url ? 'video-url' : 'video-element',
      url,
      element: url ? null : video,
      loop: source.loop !== false,
      muted: true,
      sync: source.sync === 'camera' ? 'camera' : 'realtime',
      fit: source.fit === 'contain' ? 'contain' : 'cover',
    };
  }
  return {kind: 'image', image: source, fit: 'cover'};
}

export class BackgroundSource {
  constructor({sink, createVideo, requestFrame}) {
    this.sink = sink;
    this.createVideo = createVideo;
    this.requestFrame = requestFrame;
    this.presented = undefined;
    this.video = null;
    this.owned = false;
    this.callback = null;
    this.active = false;
    this.spec = null;
  }

  // `presentedFrames` from requestVideoFrameCallback. The same value is not uploaded again.
  notePresented(presentedFrames, emit) {
    if (!isNewSourceFrame(this.presented, presentedFrames)) return false;
    this.presented = presentedFrames;
    emit();
    return true;
  }

  stop() {
    this.active = false;
    if (this.video && this.callback != null && this.video.cancelVideoFrameCallback) {
      this.video.cancelVideoFrameCallback(this.callback);
    }
    this.callback = null;
    if (this.owned) releaseVideoSource(this.video);
    this.video = null;
    this.owned = false;
    this.presented = undefined;
    this.spec = null;
  }

  async setSource(source) {
    this.stop();
    const spec = normaliseBackgroundSource(source);
    this.spec = spec;
    if (spec.kind !== 'video-url' && spec.kind !== 'video-element') {
      this.active = false;
      if (this.sink) this.sink({kind: 'image', image: spec.image ?? spec.url, fit: spec.fit});
      return spec;
    }
    const video = spec.element || this.createVideo();
    this.video = video;
    this.owned = !spec.element;
    video.muted = true;
    video.loop = spec.loop;
    if (spec.url) assignVideoSource(video, spec.url);
    this.active = spec.sync !== 'camera';
    if (this.active && video.play) video.play();
    this.arm();
    return spec;
  }

  arm() {
    const video = this.video;
    if (!video || !this.requestFrame || !this.active) return;
    const tick = (_now, metadata) => {
      if (!this.active || this.video !== video) return;
      this.callback = this.requestFrame(video, tick);
      this.notePresented(metadata?.presentedFrames, () => {
        this.sink?.({kind: 'video-frame', video, metadata, fit: this.spec?.fit || 'cover', sync: 'realtime'});
      });
    };
    this.callback = this.requestFrame(video, tick);
  }

  // Deterministic mode: the camera timestamp chooses the position. Playback stays paused.
  syncToCamera(seconds) {
    const video = this.video;
    if (!video || this.spec?.sync !== 'camera') return null;
    const time = cameraSyncTime(seconds, video.duration);
    if (video.pause) video.pause();
    this.active = false;
    if (Math.abs((video.currentTime || 0) - time) > 1e-3 && typeof video.seek === 'function') video.seek(time);
    else video.currentTime = time;
    return time;
  }
}
