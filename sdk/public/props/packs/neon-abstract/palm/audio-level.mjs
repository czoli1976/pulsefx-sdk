// v1.3.0: superseded in the SDK by pulsefx-core/audio-level.mjs + fx.followAudioLevel(track) (time-based attack/release); kept for reference.
// App-side audio level for intensityFrom: 'audio-level' (track in, track out: reads the processed OUTPUT track,
// never touches the audio pipeline). pulsefx-audio getStats() exposes no level, so the SDK has nothing to wire to;
// this helper taps the MediaStreamTrack with an AnalyserNode and smooths it (fast attack, slow release).
// Usage: const lvl = createAudioLevel(outTrack); per frame: flame.encode(enc, tex, {time, place, intensity: lvl.intensity()});

/** Pure smoother: level 0..1 in, intensity out. Same constants as the preview (render/audio-env.json). */
export function createLevelSmoother({attack = 0.6, release = 0.15, floor = 0.35, gain = 1.6, max = 1.5} = {}) {
  let s = 0;
  return {
    push(level) { const k = level > s ? attack : release; s += (level - s) * k; return Math.min(max, floor + gain * s); },
    get value() { return s; },
  };
}

/** RMS of a Float32 time-domain block, mapped from dBFS (-60..0) to 0..1. */
export function rmsLevel(block) {
  let a = 0; for (let i = 0; i < block.length; i++) a += block[i] * block[i];
  const db = 10 * Math.log10(a / Math.max(1, block.length) + 1e-12);
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

/** Browser only. track: an audio MediaStreamTrack (e.g. the pulsefx-audio output track). */
export function createAudioLevel(track, opts = {}) {
  const ctx = opts.context ?? new AudioContext();
  const src = ctx.createMediaStreamSource(new MediaStream([track]));
  const an = ctx.createAnalyser(); an.fftSize = 1024; src.connect(an);   // analyser only: not routed to destination
  const buf = new Float32Array(an.fftSize), sm = createLevelSmoother(opts);
  return {
    intensity() { an.getFloatTimeDomainData(buf); return sm.push(rmsLevel(buf)); },
    close() { src.disconnect(); if (!opts.context) ctx.close(); },
  };
}
