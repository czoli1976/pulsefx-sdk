// Audio level for audio-reactive props (audio flame batch, 29 Nov 2026). New fx-sdk file, derived from the neon-abstract pack's
// palm/audio-level.mjs. Track in, track out: it only reads a MediaStreamTrack (normally the processed pulsefx-audio output) through an
// AnalyserNode that is not connected to any destination, so it never changes the audio pipeline, adds no runtime and no model.
// The smoother is time based (attack / release time constants in ms), so the result does not depend on how often it is read.

/** Defaults shared with the pack's `audioReactive` block (props.json): fast attack, slow release, -50..-12 dBFS mapped to 0..1. */
export const AUDIO_LEVEL_DEFAULTS = Object.freeze({attackMs: 40, releaseMs: 350, floorDb: -50, ceilDb: -12});

/** RMS of a Float32 time-domain block in dBFS (silence -> -120). */
export function rmsDb(block) {
  let a = 0; for (let i = 0; i < block.length; i++) a += block[i] * block[i];
  return Math.max(-120, 10 * Math.log10(a / Math.max(1, block.length) + 1e-12));
}

/** dBFS -> 0..1: floorDb and below is 0 (noise floor / silence), ceilDb and above is 1. */
export function dbToLevel(db, {floorDb = AUDIO_LEVEL_DEFAULTS.floorDb, ceilDb = AUDIO_LEVEL_DEFAULTS.ceilDb} = {}) {
  if (!(ceilDb > floorDb)) throw new RangeError('audio level: ceilDb must be above floorDb');
  return Math.min(1, Math.max(0, (db - floorDb) / (ceilDb - floorDb)));
}

/** Check and fill follower options. */
export function normaliseLevelOptions(opts = {}) {
  const o = {...AUDIO_LEVEL_DEFAULTS};
  for (const k of Object.keys(AUDIO_LEVEL_DEFAULTS)) if (opts[k] !== undefined) o[k] = opts[k];
  if (!(o.attackMs > 0 && o.attackMs <= 5000) || !(o.releaseMs > 0 && o.releaseMs <= 20000)) throw new RangeError('audio level: attackMs / releaseMs must be positive (ms)');
  if (!Number.isFinite(o.floorDb) || !Number.isFinite(o.ceilDb) || !(o.ceilDb > o.floorDb)) throw new RangeError('audio level: floorDb < ceilDb (dBFS)');
  return Object.freeze(o);
}

/** Pure, time-based envelope follower: push(dBFS, dtMs) -> smoothed level 0..1 (one-pole; attack when rising, release when falling). */
export function createLevelFollower(opts = {}) {
  const o = normaliseLevelOptions(opts);
  let s = 0;
  return {
    options: o,
    push(db, dtMs) {
      const target = dbToLevel(db, o), dt = Math.max(0, Math.min(1000, dtMs || 0));
      const k = 1 - Math.exp(-dt / (target > s ? o.attackMs : o.releaseMs));
      s += (target - s) * k;
      if (s < 1e-4) s = 0;
      return s;
    },
    get value() { return s; },
    reset() { s = 0; },
  };
}

/** Browser only. track: an audio MediaStreamTrack (e.g. the pulsefx-audio output track). opts: follower options plus `context`
 *  (an AudioContext to reuse, e.g. the one pulsefx-audio runs in; otherwise one is created and closed by close()).
 *  read(nowMs) -> {level, db}. */
export function createAudioLevel(track, opts = {}) {
  if (!track || track.kind !== 'audio') throw new TypeError('createAudioLevel needs an audio MediaStreamTrack');
  const follower = createLevelFollower(opts);
  const ctx = opts.context ?? new AudioContext();
  const src = ctx.createMediaStreamSource(new MediaStream([track]));
  const an = ctx.createAnalyser(); an.fftSize = 1024; src.connect(an);   // analyser only: not routed to the destination
  const buf = new Float32Array(an.fftSize);
  let last = null, db = -120;
  return {
    options: follower.options,
    read(now = performance.now()) {
      an.getFloatTimeDomainData(buf); db = rmsDb(buf);
      const level = follower.push(db, last === null ? 0 : now - last); last = now;
      return {level, db};
    },
    get level() { return follower.value; },
    close() { try { src.disconnect(); } catch {} if (!opts.context) ctx.close?.(); },
  };
}
