/** One MediaStream in, one MediaStream out. Models come from JSON, not from runtime registration. */

export const PACK_SCHEMA: 'fx-props/1';

/** Empty string when video can start. Otherwise the reason it cannot. */
export function support(win?: typeof globalThis): string;

/** Video inference runs on WebGPU. WebGL is not a backend. */
export type VideoBackend = 'webgpu';
/** Audio inference runs in WebAssembly, on the CPU. */
export type AudioBackend = 'wasm';
export interface BackendInfo<Id extends string> {
  backend: Id;
  /** Whether it works in this browser, on this device. */
  available: boolean;
  /** The one 'auto' picks. */
  isDefault: boolean;
  /** GPU name, when the browser tells it. */
  device: string | null;
  unavailableReason: string | null;
}
/** Backends each effect can use in a browser, best first. */
export function videoBackends(win?: typeof globalThis): Promise<BackendInfo<VideoBackend>[]>;
export function audioBackends(win?: typeof globalThis): Promise<BackendInfo<AudioBackend>[]>;
/** What 'auto' picks here. Rejects with the reason when nothing works. */
export function defaultVideoBackend(win?: typeof globalThis): Promise<VideoBackend>;
export function defaultAudioBackend(win?: typeof globalThis): Promise<AudioBackend>;

export function defaultNsModel(): string;

export interface PulseFXPlan {
  model: string;
  /** null means the video track is passed through. */
  background: {mode: 'blur' | 'colour' | 'image' | 'video'; [key: string]: unknown} | null;
  audio: {enabled: boolean; model: string | null};
  prop: {id: string; [key: string]: unknown} | null;
  /** Workgroup cooperative matrices. Off unless requested. */
  cooperative: boolean;
  backends: {video: VideoBackend; audio: AudioBackend};
  video: boolean;
}

export function resolvePlan(options?: PulseFXOptions): PulseFXPlan;

export interface PulseFXOptions {
  /** 'blur', 'none', or {blur:{strength}} | {colour} | {image} | {video}. Omitted is 'none'. */
  background?: 'blur' | 'none' | {blur?: {strength?: number} | true; colour?: string; color?: string; image?: ImageBitmap; video?: HTMLVideoElement};
  /** 'denoise' uses the default noise-suppression entry (DeepFilterNet3). false skips pulsefx_audio.wasm. */
  audio?: 'denoise' | false | {model: string};
  /**
   * Workgroup cooperative matrices (WebGPU subgroups and chromium-experimental-subgroup-matrix).
   * Off by default. When the adapter cannot do it, the normal kernels run and nothing is thrown.
   */
  cooperative?: boolean;
  /** Inference backend of each effect, chosen apart. Omitted is 'auto'. An unknown one throws. */
  backends?: {video?: 'auto' | VideoBackend; audio?: 'auto' | AudioBackend};
  /** Same flag as cooperative. */
  subgroupMatrices?: boolean;
  /** Camera ingest. auto sends a VideoFrame when both devices can import one, otherwise an ImageBitmap. */
  ingest?: 'auto' | 'videoframe' | 'canvas';
  /** Tract knob overrides. Defaults match the declared knobs. Names are TRACT_* strings. */
  tractKnobs?: Record<string, boolean | number | null>;
  /** Built-in prop id, a pack spec, or null. */
  props?: string | {id: string; [key: string]: unknown} | null;
  /** Video model id or family from sdk/fx-inference/models.json. Default 'rvm'. */
  model?: string;
  logLevel?: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  audioWasmUrl?: string;
  weightsUrl?: string;
  audioContext?: AudioContext;
  onAudioState?: (state: object) => void;
  audioSettings?: {enabled?: boolean; attenLimDb?: number; bypass?: boolean};
  canvas?: HTMLCanvasElement;
  onEvent?: (event: {type: string; [key: string]: unknown}) => void;
  face?: {landmarker?: 'fast' | 'accurate'; [key: string]: unknown};
  /** Smooth mask edges. Omitted uses the model default: off for RVM, on for every other model. */
  refine?: boolean;
  hold?: boolean;
  view?: 'final' | 'composited' | 'mask';
  motion?: boolean;
  harmonize?: boolean;
  f16?: boolean;
  sharedDevice?: boolean;
  stallTimeoutMs?: number;
  switchable?: boolean;
}

export interface PulseFXHandle {
  stream: MediaStream;
  /** Live video session, or null until a video effect starts. */
  readonly video: object | null;
  /** Live audio session, or null until denoise starts. */
  readonly audio: object | null;
  /** Resolves when the first composited video frame is showing. Rejects if the segmenter fails to start; the output track keeps the camera. */
  readonly ready: Promise<void>;
  /** 'passthrough' until the first masked composite, then 'ready', or 'error' if startup failed. Null when this stream has no video effect. */
  readonly status: 'passthrough' | 'ready' | 'error' | null;
  setBackground(next: PulseFXOptions['background']): Promise<void>;
  /** Resolves when the requested noise-suppression model is active. Rejects if that model fails to load. */
  setAudio(next: PulseFXOptions['audio']): Promise<void>;
  setProp(next: PulseFXOptions['props']): Promise<void>;
  /** Mood cloud and seasonal particles. Starts the video session when it is not already running. */
  setWeather(next?: {cloud?: boolean; season?: 'off' | 'snow' | 'autumn-leaves' | 'cherry-blossom' | 'summer' | 'auto'; density?: number; preview?: 'live' | 'idle' | 'rain' | 'rainbow'}): Promise<{cloud: boolean; season: string; density: number; preview: string}>;
  setModel(model: string): Promise<object | null>;
  setEnabled(on: boolean): void;
  readonly info: object | null;
  readonly modelId: string | null;
  readonly switching: string | null;
  readonly audioLatencySamples: number | null;
  readonly audioExtraDelayMs: number;
  readonly audioInfo: object | null;
  readonly audioTrack: MediaStreamTrack | null;
  models(): object | null;
  setAudioModel(id: string | null): Promise<void>;
  setHarmonize(on: boolean): Promise<unknown>;
  setHold(on: boolean): Promise<unknown>;
  setOptions(next: {refine?: boolean; hold?: boolean; view?: 'final' | 'composited' | 'mask'; motion?: boolean}): unknown;
  setOverlay(next: object): Promise<unknown>;
  clearOverlay(): Promise<unknown>;
  setPassEnabled(pass: 'overlay' | 'props', on: boolean): Promise<unknown>;
  clearProp(id?: string | null): Promise<unknown>;
  setFaceModel(kind: 'fast' | 'accurate'): Promise<unknown>;
  setFaceDebug(on: boolean): unknown;
  warmProps(options?: {face?: boolean}): Promise<unknown>;
  followAudioLevel(track: MediaStreamTrack | null, options?: object): unknown;
  setAudioExecution(mode: 'worklet' | 'worker' | 'auto' | null): unknown;
  setAudioModelParams(params: object): unknown;
  setAudioControl(path: string, value: unknown): unknown;
  setAudioAdaptiveBuffer(on: boolean): unknown;
  setAudioBypass(on: boolean): unknown;
  setAudioAttenuation(attenLimDb: number): unknown;
  setAudioExtraDelayMs(ms: number): unknown;
  replaceAudioInput(track: MediaStreamTrack): Promise<MediaStreamTrack>;
  addEventListener(type: string, listener: (event: Event) => void): unknown;
  removeEventListener(type: string, listener: (event: Event) => void): unknown;
  getStats(): {
    enabled: boolean;
    model: string | null;
    audioModel: string | null;
    cooperative: {requested: boolean; supported: boolean; active: boolean};
    /** Backend each running effect is on. Null while that effect is not running. */
    backends: {video: VideoBackend | null; audio: AudioBackend | null};
    info: object | null;
    video: {
      fps: number; modelFps: number; modelMs: number | null; compositeMs: number | null; compositeMsMean: number | null;
      inputFps: number | null; status: 'passthrough' | 'ready' | 'error'; modelId: string; outputFrames: number;
      /** How the camera frame reaches the segmenter. `effective` is `videoframe` only when both devices can import one and the segmenter exports run_frame. */
      ingest: {requested: 'auto' | 'videoframe' | 'canvas'; effective: 'videoframe' | 'canvas'; reason: string};
    } | null;
    audio: unknown;
  };
  destroy(): Promise<void>;
}

export function create(stream: MediaStream, options?: PulseFXOptions): Promise<PulseFXHandle>;

export const PulseFX: {
  create: typeof create;
  support: typeof support;
  videoBackends: typeof videoBackends;
  audioBackends: typeof audioBackends;
  defaultVideoBackend: typeof defaultVideoBackend;
  defaultAudioBackend: typeof defaultAudioBackend;
  resolvePlan: typeof resolvePlan;
  defaultNsModel: typeof defaultNsModel;
  PACK_SCHEMA: typeof PACK_SCHEMA;
};

export function formatR(ratio: number): string;
export function rvmNetworkSize(width: number, height: number, ratio?: number): {ratio: number; width: number; height: number};
export function cooperativeSupport(adapter?: {features?: {has(feature: string): boolean}; info?: object} | null): boolean;
export function inspectorView(input?: object): {
  ingest: {value: string; detail: string; points: string};
  inference: {value: string; detail: string; points: string};
  composite: {value: string; detail: string; points: string};
  output: {value: string; detail: string; points: string};
  budget: {text: string; fill: number; over: boolean};
};
export class FrameRate {
  constructor(capacity?: number);
  add(time: number, count: number): void;
  fps(): number | null;
}

export const LOG_LEVELS: readonly ['debug', 'info', 'warn', 'error', 'silent'];
export function createLogger(scope: string): {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
};
export function setLogLevel(level: 'debug' | 'info' | 'warn' | 'error' | 'silent'): void;
export function getLogLevel(): 'debug' | 'info' | 'warn' | 'error' | 'silent';
export function addLogSink(sink: (entry: {time: number; level: string; scope: string; message: string; data?: unknown}) => void): () => void;
export function removeLogSink(sink: (entry: {time: number; level: string; scope: string; message: string; data?: unknown}) => void): void;

export function listModels(query: {width: number; height: number; shaderF16?: boolean}): {camera: unknown; recommended: unknown; models: unknown[]};
export const CAPTURES: readonly {id: string; width: number; height: number}[];
export function buildInfo(): Promise<{sdk: string; sdkCommit: string; tract: string | null; tractCommit: string | null; builtAt: string | null}>;
export function versionLine(build?: {tract?: string | null; tractCommit?: string | null} | null): string;
export function loadPropPack(url: string): Promise<{version: string; props: unknown[]; skipped: {id: string; reason: string}[]; spec(id: string): object}>;
export const PROP_PRESETS: Record<string, object>;
export const PROP_ANCHOR_LANDMARKS: Record<string, readonly number[]>;
export const CLOWN_PARTS: {makeup: string; nose: string; hair: string};
export const ANGINE_SETS: Record<string, readonly string[]>;
export const OVERLAY_DEFAULTS: {anchor: string; offset: {x: number; y: number}; size: {heightPx: number}; opacity: number; blend: string};
export const OVERLAY_ANCHORS: readonly string[];
export function listAudioModels(query?: {type?: 'ns' | 'vad'; includeDisabled?: boolean; manifest?: object}): object[];
export function loadAudioManifest(url?: string): Promise<object>;
export function minLatencySamples(input: {rate: number; N: number; H: number; lag?: number}): number;
export const AV_WINDOW: {audioAheadMs: number; audioBehindMs: number};
export function avSkew(input: {audioMs: number; videoMs: number | null}): object;
export function matchExtraDelay(input: {audioBaseMs: number; videoMs: number | null; currentExtraMs: number}): {changed: boolean; extraMs: number; reason: string};
