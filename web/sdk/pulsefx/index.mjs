// Single entry for a page that has one MediaStream and wants one MediaStream back.
// Video models are the entries in fx-inference/models.json. Audio models, including
// voice-activity detectors, are the entries in pulsefx-audio/models.json. Neither
// list can be extended at runtime: add or remove a model by editing that JSON.
//
// One opt-in, off unless the caller sets it:
//   cooperative  workgroup cooperative matrices (WebGPU subgroups + chromium-experimental-subgroup-matrix)
// The voice gate is not in this release.
import videoManifest from '../fx-inference/models.json' with { type: 'json' };
import audioManifest from '../pulsefx-audio/models.json' with { type: 'json' };
import { cooperativeSupport } from '../pulsefx-core/cooperative.mjs';
import { BUILTIN_PROPS } from '../pulsefx-compositor/props.mjs';
import { PACK_SCHEMA } from '../pulsefx-compositor/prop-pack.mjs';
import { support, resolveBackends, videoBackends, audioBackends, defaultVideoBackend, defaultAudioBackend } from './backends.mjs';

export { cooperativeSupport };
export { support, videoBackends, audioBackends, defaultVideoBackend, defaultAudioBackend };
export { formatR, rvmNetworkSize } from '../fx-inference/models.mjs';
export { inspectorView } from '../pulsefx-core/inspector.mjs';
export { FrameRate } from '../pulsefx-core/frame-rate.mjs';
export {createLogger, setLogLevel, getLogLevel, addLogSink, removeLogSink, LOG_LEVELS} from '../pulsefx-core/logger.mjs';
export {listModels} from '../fx-inference/model-select.mjs';
export {CAPTURES} from '../fx-inference/models.mjs';
export {buildInfo, versionLine} from '../pulsefx-video/version.mjs';
export {loadPropPack} from '../pulsefx-compositor/prop-pack.mjs';
export {BUILTIN_PROPS as PROP_PRESETS, ANCHOR_LANDMARK as PROP_ANCHOR_LANDMARKS, CLOWN_PARTS, ANGINE_SETS} from '../pulsefx-compositor/props.mjs';
export {OVERLAY_DEFAULTS, ANCHORS as OVERLAY_ANCHORS} from '../pulsefx-compositor/overlay.mjs';
export {listAudioModels, loadAudioManifest} from '../pulsefx-audio/index.mjs';
export {minLatencySamples} from '../pulsefx-audio/pipeline.mjs';
export {AV_WINDOW, avSkew, matchExtraDelay} from '../pulsefx-core/av-sync.mjs';

const AUDIO_WASM = new URL('../pulsefx-audio/pulsefx_audio.wasm', import.meta.url).href;
const AUDIO_WEIGHTS = new URL('../../samples/playground/weights/audio/', import.meta.url).href;

function familyOf(entry) {
  return entry.family ?? entry.id.split('-')[0];
}
function nsModels() {
  return audioManifest.models.filter(entry => entry.type === 'ns' && entry.enabled !== false);
}
export function defaultNsModel() {
  return nsModels().find(entry => entry.default)?.id ?? nsModels()[0]?.id ?? null;
}

function assertVideoModel(model) {
  const id = model ?? 'rvm';
  const known = videoManifest.models.some(entry => entry.id === id || familyOf(entry) === id);
  if (!known) throw new Error(`Unknown video model "${id}". Video models are the entries in sdk/fx-inference/models.json. Edit that file to add or remove one. PulseFX has no runtime model registry.`);
  return id;
}
function resolveAudio(audio) {
  if (audio == null || audio === false) return {enabled: false, model: null};
  if (audio === 'denoise') return {enabled: true, model: defaultNsModel()};
  if (typeof audio === 'object' && typeof audio.model === 'string') {
    if (!nsModels().some(entry => entry.id === audio.model)) {
      throw new Error(`Unknown noise-suppression model "${audio.model}". Models are the type "ns" entries in sdk/pulsefx-audio/models.json. Edit that file to add or remove one.`);
    }
    return {enabled: true, model: audio.model};
  }
  throw new TypeError('audio must be "denoise", false, or { model } using an id from pulsefx-audio/models.json');
}
function resolveBackground(background) {
  if (background == null || background === 'none') return null;
  if (background === 'blur') return {mode: 'blur', blur: 'high'};
  if (typeof background !== 'object') throw new TypeError('background must be "blur", "none", or an object');
  if (background.blur) {
    const blur = background.blur;
    if (blur === 'low' || blur === 'high') return {mode: 'blur', blur};
    const strength = typeof blur === 'object' ? blur.strength : background.strength;
    if (typeof blur === 'object' && (blur.level === 'low' || blur.level === 'high') && strength == null) {
      return {mode: 'blur', blur: blur.level};
    }
    return {mode: 'blur', blur: strength == null ? 'high' : 'custom', ...(strength == null ? {} : {strength})};
  }
  if (background.colour != null || background.color != null) return {mode: 'colour', colour: background.colour ?? background.color};
  if (background.image != null) return {mode: 'image', image: background.image};
  if (background.video != null) return {mode: 'video', video: background.video};
  throw new TypeError('background object needs blur, colour, image, or video');
}
function resolveProp(props) {
  if (props == null) return null;
  if (typeof props === 'string') {
    if (!BUILTIN_PROPS[props]) {
      throw new Error(`Unknown built-in prop "${props}". Built-ins: ${Object.keys(BUILTIN_PROPS).join(', ')}. A new prop is a ${PACK_SCHEMA} props.json pack, loaded with loadPropPack, then setProp(pack.spec(id)).`);
    }
    return {id: props};
  }
  if (typeof props === 'object' && typeof props.id === 'string') return props;
  throw new TypeError('props must be null, a built-in id, or a prop spec');
}

/** Pure reading of create() options. Throws when a model, detector, or prop id is not already in the JSON. */
export function resolvePlan(options = {}) {
  if (options.vad != null && options.vad !== false) throw new Error('The voice gate is not in this release.');
  const audio = resolveAudio(options.audio);
  const background = resolveBackground(options.background);
  const prop = resolveProp(options.props);
  const cooperative = options.cooperative === true || options.subgroupMatrices === true;
  return {
    model: assertVideoModel(options.model),
    background,
    audio,
    prop,
    cooperative,
    backends: resolveBackends(options.backends),
    ingest: options.ingest,
    tractKnobs: options.tractKnobs,
    logLevel: options.logLevel,
    canvas: options.canvas,
    onEvent: options.onEvent,
    face: options.face,
    refine: options.refine,
    hold: options.hold,
    view: options.view,
    motion: options.motion,
    harmonize: options.harmonize,
    f16: options.f16,
    sharedDevice: options.sharedDevice,
    stallTimeoutMs: options.stallTimeoutMs,
    switchable: options.switchable,
    audioWasmUrl: options.audioWasmUrl ?? AUDIO_WASM,
    weightsUrl: options.weightsUrl ?? AUDIO_WEIGHTS,
    audioContext: options.audioContext,
    onAudioState: options.onAudioState,
    audioSettings: options.audioSettings,
    video: Boolean(background || prop || options.canvas || options.view || options.refine != null || options.hold != null || options.motion || options.face),
  };
}

function outputStream(tracks) {
  const list = tracks.filter(Boolean);
  if (typeof MediaStream === 'function') return new MediaStream(list);
  return {
    getTracks: () => list.slice(),
    getVideoTracks: () => list.filter(track => track.kind === 'video'),
    getAudioTracks: () => list.filter(track => track.kind === 'audio'),
    addTrack(track) { list.push(track); },
    removeTrack(track) { const index = list.indexOf(track); if (index >= 0) list.splice(index, 1); },
  };
}
function replaceTrack(stream, previous, next) {
  if (!next || previous === next) return next ?? previous ?? null;
  try { if (previous) stream.removeTrack(previous); } catch { /* a clone that was never added */ }
  try { stream.addTrack(next); } catch { /* test double */ }
  return next;
}

async function adapterCooperative(requested) {
  if (!requested) return {requested: false, supported: false, pass: false};
  let supported = false;
  try {
    const adapter = await globalThis.navigator?.gpu?.requestAdapter?.();
    supported = cooperativeSupport(adapter);
  } catch { supported = false; }
  return {requested: true, supported, pass: supported};
}

/**
 * @param {MediaStream} stream
 * @param {object} [options]
 * @param {'blur'|'none'|object} [options.background]  omitted or 'none' leaves the video track untouched
 * @param {'denoise'|false|object} [options.audio]     'denoise' is the models.json default (DeepFilterNet3)
 * @param {boolean} [options.cooperative]              workgroup cooperative matrices, off unless true
 * @param {object} [options.backends]                 {video, audio}, each 'auto' or an id from videoBackends()/audioBackends()
 * @param {string|null} [options.props]                built-in prop id, or a pack spec object
 * @param {string} [options.model]                     video model id or family from models.json, default rvm
 */
export async function create(stream, options = {}) {
  if (!stream || typeof stream.getVideoTracks !== 'function' || typeof stream.getAudioTracks !== 'function') {
    throw new TypeError('PulseFX.create needs a MediaStream');
  }
  const plan = resolvePlan(options);
  const inputVideo = stream.getVideoTracks()[0] ?? null;
  let inputAudio = stream.getAudioTracks()[0] ?? null;
  if (plan.video && !inputVideo) throw new Error('background and props need a video track');
  if (plan.audio.enabled && !inputAudio) throw new Error('audio denoise needs an audio track');
  if (plan.video) {
    const reason = support();
    if (reason) throw new Error(reason);
  }
  if (plan.logLevel) {
    const {setLogLevel} = await import('../pulsefx-core/logger.mjs');
    setLogLevel(plan.logLevel);
  }

  let videoFx = null;
  let audioFx = null;
  let videoTrack = inputVideo;
  let audioTrack = inputAudio;
  let enabled = true;
  let coop = {requested: plan.cooperative, supported: false, pass: false};

  async function startVideo() {
    if (videoFx || !inputVideo) return videoFx;
    const reason = support();
    if (reason) throw new Error(reason);
    coop = await adapterCooperative(plan.cooperative);
    const {createVideoEffects} = await import('../pulsefx-video/video-effects.mjs');
    // A prop with no background keeps the camera. Blur is not implied.
    const background = plan.background ?? {mode: 'none'};
    videoFx = await createVideoEffects({
      track: inputVideo,
      model: plan.model,
      background: background.image ? {mode: 'none'} : background,
      cooperative: coop.pass,
      ingest: plan.ingest,
      tractKnobs: plan.tractKnobs,
      logLevel: plan.logLevel,
      canvas: plan.canvas,
      onEvent: plan.onEvent,
      face: plan.face,
      refine: plan.refine,
      hold: plan.hold,
      view: plan.view,
      motion: plan.motion,
      harmonize: plan.harmonize,
      f16: plan.f16,
      sharedDevice: plan.sharedDevice,
      stallTimeoutMs: plan.stallTimeoutMs,
      switchable: plan.switchable,
    });
    // The processed track is live immediately and carries the unprocessed camera until the first composite.
    videoTrack = replaceTrack(out, videoTrack, videoFx.track);
    const report = (phase, error) => {
      const message = error?.message || String(error);
      plan.onEvent?.({type: 'error', phase, message});
    };
    if (background.image) videoFx.setBackground({mode: 'image', bitmap: background.image.bitmap ?? background.image}).catch(error => report('background', error));
    if (plan.prop) videoFx.setProp(plan.prop).catch(error => report('prop', error));
    return videoFx;
  }
  async function startAudio() {
    if (audioFx || !plan.audio.enabled || !inputAudio) return audioFx;
    const {createAudioEffects} = await import('../pulsefx-audio/index.mjs');
    audioFx = await createAudioEffects({
      audioContext: plan.audioContext,
      wasmUrl: plan.audioWasmUrl,
      weightsUrl: plan.weightsUrl,
      model: plan.audio.model,
      vad: {enabled: false},
      onState: plan.onAudioState,
      settings: plan.audioSettings,
    });
    for (const type of ['stats', 'state', 'error', 'modelchange', 'modelloading', 'modelloaded', 'modelparams', 'execution', 'vadchange', 'speechstart', 'speechend']) {
      audioFx.addEventListener(type, event => plan.onEvent?.({type, ...(event.detail || {}), detail: event.detail}));
    }
    audioTrack = replaceTrack(out, audioTrack, await audioFx.process(inputAudio));
    return audioFx;
  }

  const out = outputStream([inputVideo, inputAudio]);
  if (plan.video) await startVideo();
  if (plan.audio.enabled) await startAudio();

  const api = {
    stream: out,
    get video() { return videoFx; },
    get audio() { return audioFx; },
    get ready() { return videoFx?.ready ?? Promise.resolve(); },
    get status() { return videoFx?.status ?? null; },
    get info() { return videoFx?.info ?? null; },
    get modelId() { return videoFx?.modelId ?? null; },
    get switching() { return videoFx?.switching ?? null; },
    get audioLatencySamples() { return audioFx?.latencySamples ?? null; },
    get audioInfo() { return audioFx?.info ?? null; },
    get audioTrack() { return audioFx?._track ?? null; },
    models() { return videoFx?.models?.() ?? null; },
    async setBackground(next) {
      const background = resolveBackground(next);
      plan.background = background;
      if (!background) {
        if (videoFx && !plan.prop) {
          videoFx.stop?.();
          videoFx = null;
          videoTrack = replaceTrack(out, videoTrack, inputVideo);
          return;
        }
        if (videoFx) await videoFx.setBackground({mode: 'none'});
        return;
      }
      if (!videoFx) await startVideo();
      if (background.image) await videoFx.setBackground({mode: 'image', bitmap: background.image.bitmap ?? background.image});
      else await videoFx.setBackground(background);
    },
    async setAudio(next) {
      const audio = resolveAudio(next);
      if (!audio.enabled) {
        audioFx?.setEnabled(false);
        plan.audio = audio;
        if (inputAudio) audioTrack = replaceTrack(out, audioTrack, inputAudio);
        return;
      }
      const previous = plan.audio;
      try {
        if (!audioFx) {
          plan.audio = audio;
          await startAudio();
        } else {
          audioFx.setEnabled(true);
          await audioFx.setModel(audio.model);
          plan.audio = audio;
          const processed = audioFx._track;
          if (processed) audioTrack = replaceTrack(out, audioTrack, processed);
        }
      } catch (error) {
        if (error.name !== 'AbortError') plan.audio = previous;
        throw error;
      }
    },
    async setAudioModel(id) {
      if (!audioFx) throw new Error('setAudioModel needs a running audio session');
      const next = id || null;
      if (next) audioFx.setEnabled(true);
      await audioFx.setModel(next);
      plan.audio = next ? {enabled: true, model: next} : {enabled: false, model: null};
      if (!next && inputAudio) audioTrack = replaceTrack(out, audioTrack, inputAudio);
      else if (next && audioFx._track) audioTrack = replaceTrack(out, audioTrack, audioFx._track);
    },
    async setProp(next) {
      const prop = resolveProp(next);
      plan.prop = prop;
      if (!prop) {
        if (videoFx) await videoFx.clearProp();
        if (videoFx && !plan.background) {
          videoFx.stop?.();
          videoFx = null;
          videoTrack = replaceTrack(out, videoTrack, inputVideo);
        }
        return;
      }
      if (!videoFx) await startVideo();
      await videoFx.setProp(prop);
    },
    async setWeather(next) {
      if (!videoFx) await startVideo();
      return videoFx.setWeather(next);
    },
    async setModel(model) {
      plan.model = assertVideoModel(model);
      if (!videoFx) await startVideo();
      else return videoFx.setModel(plan.model);
      return videoFx?.info ?? null;
    },
    setHarmonize(on) {
      if (!videoFx) throw new Error('setHarmonize needs a running video session');
      return videoFx.setHarmonize(on);
    },
    setHold(on) {
      if (!videoFx) throw new Error('setHold needs a running video session');
      return videoFx.setHold(on);
    },
    setOptions(next) {
      if (!videoFx) throw new Error('setOptions needs a running video session');
      return videoFx.setOptions(next);
    },
    async setOverlay(next) {
      if (!videoFx) await startVideo();
      return videoFx.setOverlay(next);
    },
    async clearOverlay() {
      if (!videoFx) return;
      return videoFx.clearOverlay();
    },
    async setPassEnabled(pass, on) {
      if (!videoFx) throw new Error('setPassEnabled needs a running video session');
      return videoFx.setEnabled(pass, on);
    },
    async clearProp(id) {
      if (!videoFx) return;
      if (id == null) plan.prop = null;
      return videoFx.clearProp(id);
    },
    async setFaceModel(kind) {
      if (!videoFx) await startVideo();
      return videoFx.setFaceModel(kind);
    },
    setFaceDebug(on) {
      if (!videoFx) throw new Error('setFaceDebug needs a running video session');
      return videoFx.setFaceDebug(on);
    },
    warmProps(options) {
      if (!videoFx) return Promise.resolve();
      return videoFx.warmProps(options);
    },
    followAudioLevel(track, options) {
      if (!videoFx) throw new Error('followAudioLevel needs a running video session');
      return videoFx.followAudioLevel(track, options);
    },
    setAudioExecution(mode) {
      if (!audioFx) throw new Error('setAudioExecution needs a running audio session');
      return audioFx.setExecution(mode);
    },
    setAudioModelParams(params) {
      if (!audioFx) throw new Error('setAudioModelParams needs a running audio session');
      return audioFx.setModelParams(params);
    },
    setAudioControl(path, value) {
      if (!audioFx) throw new Error('setAudioControl needs a running audio session');
      return audioFx.setControl(path, value);
    },
    setAudioAdaptiveBuffer(on) {
      if (!audioFx) throw new Error('setAudioAdaptiveBuffer needs a running audio session');
      return audioFx.setAdaptiveBuffer(on);
    },
    setAudioBypass(on) {
      if (!audioFx) throw new Error('setAudioBypass needs a running audio session');
      return audioFx.setBypass(on);
    },
    setAudioAttenuation(attenLimDb) {
      if (!audioFx) throw new Error('setAudioAttenuation needs a running audio session');
      return audioFx.set({attenLimDb});
    },
    setAudioExtraDelayMs(ms) {
      if (!audioFx) throw new Error('setAudioExtraDelayMs needs a running audio session');
      return audioFx.setExtraDelayMs(ms);
    },
    get audioExtraDelayMs() { return audioFx?.extraDelayMs ?? 0; },
    async replaceAudioInput(track) {
      if (!audioFx) throw new Error('replaceAudioInput needs a running audio session');
      const processed = await audioFx.replaceInput(track);
      inputAudio = track;
      audioTrack = replaceTrack(out, audioTrack, processed);
      return processed;
    },
    addEventListener(type, listener) {
      if (!audioFx) throw new Error('addEventListener needs a running audio session');
      return audioFx.addEventListener(type, listener);
    },
    removeEventListener(type, listener) {
      return audioFx?.removeEventListener(type, listener);
    },
    setEnabled(on) {
      enabled = Boolean(on);
      audioFx?.setEnabled(enabled);
      if (inputAudio) {
        const shownAudio = enabled && audioFx?._track ? audioFx._track : inputAudio;
        audioTrack = replaceTrack(out, audioTrack, shownAudio);
      }
      if (!videoFx) return;
      const processed = videoFx.track;
      const shown = enabled ? processed : inputVideo;
      videoTrack = replaceTrack(out, videoTrack, shown);
    },
    getStats() {
      const video = videoFx?.getStats?.() ?? null;
      const audio = audioFx?.getStats?.().audio ?? null;
      return {
        enabled,
        model: videoFx?.modelId ?? (plan.video ? plan.model : null),
        audioModel: plan.audio.enabled ? plan.audio.model : null,
        cooperative: {
          requested: plan.cooperative,
          supported: coop.supported,
          active: Boolean(videoFx?.info?.cooperative),
        },
        backends: {video: videoFx ? plan.backends.video : null, audio: audioFx ? plan.backends.audio : null},
        info: videoFx?.info ?? null,
        video,
        audio,
      };
    },
    async destroy() {
      const processedVideo = videoTrack && videoTrack !== inputVideo ? videoTrack : null;
      const processedAudio = audioTrack && audioTrack !== inputAudio ? audioTrack : null;
      if (inputVideo) videoTrack = replaceTrack(out, videoTrack, inputVideo);
      if (inputAudio) audioTrack = replaceTrack(out, audioTrack, inputAudio);
      videoFx?.stop?.();
      await audioFx?.dispose?.();
      videoFx = null;
      audioFx = null;
      processedVideo?.stop?.();
      processedAudio?.stop?.();
    },
  };
  return api;
}

export const PulseFX = {create, support, videoBackends, audioBackends, defaultVideoBackend, defaultAudioBackend, resolvePlan, defaultNsModel, PACK_SCHEMA};
