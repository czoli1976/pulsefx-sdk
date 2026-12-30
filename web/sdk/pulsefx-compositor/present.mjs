/**
 * What may be shown for one camera frame.
 *
 * Effects off, or on but not yet ready (pipelines, background source, first mask):
 * the raw camera frame. Those frames do not increment rawFramesPresented.
 *
 * Effects on and ready: the only outputs are a mask composite, a crossfade of two
 * mask composites of this same frame and mask, or a fail-closed privacy cover.
 * A raw frame in that state increments rawFramesPresented.
 *
 * Config changes wait until the new config is prepared, then swap on a frame
 * boundary and crossfade (default 200 ms) or cut. present() does not compile
 * pipelines or allocate. A camera frame that is not a normal drop always produces
 * an output; a missing output increments switchGapFrames.
 */

export const PRIVACY_COVERS = ['blur', 'freeze', 'color', 'image'];
export const DEFAULT_CROSSFADE_MS = 200;

export function createPresenter(options = {}) {
  const crossfadeMs = options.crossfadeMs ?? DEFAULT_CROSSFADE_MS;
  const requestedCover = options.privacy?.cover ?? 'blur';
  const cover = PRIVACY_COVERS.includes(requestedCover) ? requestedCover : 'blur';
  let effectsEnabled = options.effectsEnabled !== false;
  let active = false;
  let failed = false;
  let readiness = {pipelines: false, source: false, mask: false};
  let activeConfig = {...(options.config ?? {background: 'blur', strength: 48, passes: {}})};
  let pending = null;
  let fade = null;
  let rawFramesPresented = 0;
  let switchGapFrames = 0;
  let outputs = 0;
  let drops = 0;
  let built = 0;

  function configReady() {
    return readiness.pipelines && readiness.source && readiness.mask;
  }

  function setReadiness(patch) {
    Object.assign(readiness, patch);
    if (readiness.pipelines) built = 1;
  }

  function setEffectsEnabled(on) {
    effectsEnabled = Boolean(on);
    if (!effectsEnabled) {
      active = false;
      fade = null;
      failed = false;
    }
  }

  function requestConfig(config, change = {}) {
    pending = {
      config: {...activeConfig, ...config},
      ready: false,
      cut: change.cut === true,
    };
  }

  function markPendingReady() {
    if (pending) pending.ready = true;
  }

  function failClosed() {
    if (active) failed = true;
  }

  function recover() {
    failed = false;
  }

  function startFade(frame) {
    const dur = pending.cut ? 0 : crossfadeMs;
    const from = activeConfig;
    const to = pending.config;
    activeConfig = to;
    pending = null;
    fade = dur > 0 ? {from, to, start: frame.timeMs, dur} : null;
  }

  function composite(frame) {
    let weight = 1;
    let from = null;
    let to = activeConfig;
    if (fade) {
      weight = fade.dur <= 0 ? 1 : (frame.timeMs - fade.start) / fade.dur;
      if (weight >= 1) {
        fade = null;
        weight = 1;
      } else {
        from = fade.from;
        to = fade.to;
        weight = Math.max(0, weight);
      }
    }
    if (from && weight < 1) {
      return {
        kind: 'crossfade',
        cameraId: frame.id,
        maskId: frame.maskId,
        from,
        to,
        weight,
        maskBased: true,
      };
    }
    return {kind: 'composite', cameraId: frame.id, maskId: frame.maskId, config: activeConfig, maskBased: true, weight: 1};
  }

  function present(frame) {
    if (frame.dropped) {
      drops += 1;
      return {dropped: true, cameraId: frame.id};
    }
    const turningOn = effectsEnabled && !active && configReady() && !failed;
    let out;
    if (!effectsEnabled || !turningOn && !active) {
      out = {kind: 'raw', cameraId: frame.id, counted: false, maskBased: false};
    } else if (turningOn) {
      active = true;
      if (pending?.ready) {
        activeConfig = pending.config;
        pending = null;
      }
      out = composite(frame);
    } else if (failed) {
      out = {kind: 'cover', cover, cameraId: frame.id, maskId: frame.maskId, maskBased: false};
    } else {
      if (pending?.ready && !fade) startFade(frame);
      out = composite(frame);
    }
    if (!out) {
      switchGapFrames += 1;
      out = {kind: 'gap', cameraId: frame.id, maskBased: false};
    }
    if (out.kind === 'raw' && (out.counted || active)) rawFramesPresented += 1;
    outputs += 1;
    return out;
  }

  return {
    present,
    setEffectsEnabled,
    setReadiness,
    requestConfig,
    markPendingReady,
    failClosed,
    recover,
    get activeConfig() { return activeConfig; },
    get stats() {
      return {
        rawFramesPresented,
        switchGapFrames,
        outputs,
        drops,
        built,
        effectsEnabled,
        active,
        cover,
        compiledDuringPresent: 0,
      };
    },
  };
}
