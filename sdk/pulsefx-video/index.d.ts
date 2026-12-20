/** Video track in, track out. Models come from sdk/fx-inference/models.json. */

export const VERSION: '1.0.0-rc.1';
export const BUILD_COMMIT: 'v1.0.0-rc.1';
export function versionLine(build?: {tract?: string | null; tractCommit?: string | null} | null): string;
export function buildInfo(): Promise<{
  sdk: string;
  sdkCommit: string;
  tract: string | null;
  tractCommit: string | null;
  builtAt: string | null;
}>;

export const VIEWS: readonly ['final', 'composited', 'mask'];
export const PASSES: readonly ['overlay', 'props'];

export interface VideoBackground {
  mode: 'blur' | 'colour' | 'image' | 'video' | 'none';
  blur?: 'low' | 'high' | 'custom';
  strength?: number;
  colour?: string;
  bitmap?: ImageBitmap;
  video?: HTMLVideoElement;
  harmonize?: boolean;
}

export interface VideoEffectsOptions {
  track: MediaStreamTrack;
  /** Exact id or family from sdk/fx-inference/models.json. Default family is rvm (fp16 when shader-f16 is present). */
  model?: string;
  background?: VideoBackground;
  width?: number;
  height?: number;
  /** Smooth mask edges. Omitted uses the model default: off for RVM, on for every other model. */
  refine?: boolean;
  hold?: boolean;
  view?: 'final' | 'composited' | 'mask';
  motion?: boolean;
  harmonize?: boolean;
  f16?: boolean;
  shaderF16?: boolean;
  sharedDevice?: boolean;
  /** Workgroup cooperative matrices. Off unless true. A missing feature does not throw. */
  cooperative?: boolean;
  switchable?: boolean;
  frameRate?: number;
  logLevel?: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  onEvent?: (event: {type: string; [key: string]: unknown}) => void;
  canvas?: HTMLCanvasElement;
  face?: {landmarker?: 'fast' | 'accurate'; [key: string]: unknown};
  /** Camera ingest. auto sends a VideoFrame when both devices can import one, otherwise an ImageBitmap. */
  ingest?: 'auto' | 'videoframe' | 'canvas';
  /** Tract knob overrides. Defaults match the declared knobs. Names are TRACT_* strings. */
  tractKnobs?: Record<string, boolean | number | null>;
  /** A handle from preloadVideoEffects. The worker is reused, so the first frames do not download or warm up again. */
  preloaded?: PreloadedVideoEffects;
  /**
   * Milliseconds without an inference mask or a composite before onEvent receives {type: 'stall'}.
   * Default 3000. 0 disables the watchdog. Call recover() to restart the worker.
   */
  stallTimeoutMs?: number;
}

export interface PreloadedVideoEffects {
  readonly modelId: string;
  readonly width: number;
  readonly height: number;
  /** RVM downsample ratio, or null for every other model. */
  readonly ratio: number | null;
  readonly ops: number | null;
  readonly f16: boolean;
  readonly cooperative: boolean;
  readonly sharedDevice: boolean;
  dispose(): void;
}

export interface PreloadVideoEffectsOptions {
  /** Exact id or family. Default family is rvm. */
  model?: string;
  width: number;
  height: number;
  f16?: boolean;
  shaderF16?: boolean;
  sharedDevice?: boolean;
  /** Workgroup cooperative matrices. Off unless true. */
  cooperative?: boolean;
  tractKnobs?: Record<string, boolean | number | null>;
  logLevel?: VideoEffectsOptions['logLevel'];
  onEvent?: VideoEffectsOptions['onEvent'];
}

export interface VideoEffects {
  track: MediaStreamTrack;
  readonly ready: Promise<void>;
  readonly status: string | null;
  readonly modelId: string;
  readonly family: string;
  readonly info: {
    modelId: string;
    modelName?: string;
    family: string;
    defaults: {refine: boolean; hold: boolean};
    supportsHold: boolean;
    /** RVM downsample ratio currently in use, or null for every other model. */
    ratio: number | null;
    [key: string]: unknown;
  };
  readonly switching: string | null;
  readonly running: boolean;
  getStats(): {
    sent: number;
    drops: number;
    mask: unknown;
    compositeMs: number | null;
    compositeMsMean: number | null;
    outputFrames: number;
    gpuFrames: number;
    liveSince: number;
    fps: number;
    modelFps: number;
    modelMs: number | null;
    inputFps: number | null;
    status: string;
    modelId: string;
    [key: string]: unknown;
  };
  setBackground(next: VideoBackground): Promise<void>;
  setHarmonize(enabled: boolean): Promise<unknown>;
  /** Restart the segmenter worker after a stall. The output track does not change. */
  recover(): Promise<unknown>;
  setModel(model: string): Promise<unknown>;
  setOptions(next: {refine?: boolean; hold?: boolean; view?: VideoEffectsOptions['view']; motion?: boolean; ingest?: VideoEffectsOptions['ingest']}): void;
  setOverlay(next: {bitmap?: ImageBitmap; url?: string; src?: string; enabled?: boolean; [key: string]: unknown}): Promise<unknown>;
  clearOverlay(): Promise<void>;
  setProp(next: {id: string; [key: string]: unknown} | null): Promise<void>;
  clearProp(id?: string): Promise<void>;
  setPropLevel(level: number): void;
  followAudioLevel(track: MediaStreamTrack | null, opts?: object): object | null;
  setFaceDebug(on: boolean): void;
  setFaceModel(kind: 'fast' | 'accurate'): Promise<'fast' | 'accurate'>;
  warmProps(opts?: {face?: boolean}): Promise<void>;
  readonly props: object[];
  setHold(enabled: boolean): Promise<unknown>;
  setEnabled(pass: 'overlay' | 'props', on?: boolean): void;
  stop(): void;
  models(): {camera: {width: number; height: number}; recommended: unknown; models: unknown[]};
  buildInfo(): ReturnType<typeof buildInfo>;
}

/** Empty string when video can start. Otherwise the reason it cannot. */
export function videoEffectsSupport(win?: typeof globalThis): string;
export function createVideoEffects(options: VideoEffectsOptions): Promise<VideoEffects>;
/** Fetch weights, build the plan and warm up before a camera track exists. */
export function preloadVideoEffects(options: PreloadVideoEffectsOptions): Promise<PreloadedVideoEffects>;

export function selectModel(query: {width: number; height: number; model?: string; shaderF16?: boolean; previous?: string}): {id: string; family: string};
export function modelsForSize(width: number, height: number): unknown;
export function modelFamilies(): string[];
export function optionDefaults(entry: {id: string}): {refine: boolean; hold: boolean};
export function refinesByDefault(entry: {id: string}): boolean;
export function featuresOf(entry: unknown): unknown;
export function supports(entry: unknown, feature: string): boolean;
export function listModels(query: {width: number; height: number; shaderF16?: boolean}): {camera: unknown; recommended: unknown; models: unknown[]};
export const DEFAULT_MODEL_ID: string;
export const MODELS: unknown;
export const MANIFEST: unknown;
export const MANIFEST_URL: string;
export const CAPTURES: unknown;
export function modelInfo(id: string): unknown;
/** One decimal when that is the value, otherwise up to three. */
export function formatR(ratio: number): string;
/** The size RVM's main network sees. `ratio` defaults to auto for this camera size. */
export function rvmNetworkSize(width: number, height: number, ratio?: number): {ratio: number; width: number; height: number};

export function cooperativeSupport(adapter?: {
  features?: {has(feature: string): boolean};
  info?: {
    subgroupMinSize?: number;
    subgroupMaxSize?: number;
    subgroupMatrixConfigs?: Array<{M: number; N: number; K: number; componentType: string; resultComponentType: string}>;
  };
} | null): boolean;

export function inspectorView(input?: {
  cameraFps?: number | null;
  cameraTimes?: number[];
  captureWidth?: number;
  captureHeight?: number;
  latencies?: number[];
  tensor?: string;
  compositeMs?: number[];
  bytes?: number;
  outputFps?: number | null;
  outputTimes?: number[];
  sent?: number;
  drops?: number;
}): {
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

export const PROPS: unknown;
export const FACE_ASSETS: unknown;
export const FACE_LANDMARKERS: unknown;
export function createLogger(scope: string): unknown;
export function setLogLevel(level: VideoEffectsOptions['logLevel']): void;
export function getLogLevel(): string;
export function addLogSink(sink: (record: unknown) => void): void;
export function removeLogSink(sink: (record: unknown) => void): void;
export function consoleSink(record: unknown): void;
export const LOG_LEVELS: readonly string[];
export const DEFAULT_LOG_LEVEL: string;

export const OVERLAY_ANCHORS: unknown;
export const OVERLAY_BLENDS: unknown;
export const OVERLAY_DEFAULTS: unknown;
export const PROP_PRESETS: unknown;
export const PROP_ANCHORS: unknown;
export const PROP_DEFAULTS: unknown;
export const PROP_ANCHOR_LANDMARKS: unknown;
export const PROP_RENDERS: unknown;
export const FLAME_DEFAULTS: unknown;
export const AUDIO_REACTIVE_DEFAULTS: unknown;
export function reactiveLevel(level: number, sensitivity?: number): number;
export function packPropSpec(spec: unknown): unknown;
export const CLOWN_PARTS: unknown;
export const ANGINE_SETS: unknown;
export function loadPropPack(url: string): Promise<unknown>;
export function parsePropPack(pack: unknown, base: string): unknown;
export function listProps(pack: unknown): unknown;
export const PACK_SCHEMA: 'fx-props/1';
export function createAudioLevel(track: MediaStreamTrack, options?: unknown): unknown;
export function createLevelFollower(options?: unknown): unknown;
export function dbToLevel(db: number, options?: unknown): number;
export function rmsDb(samples: Float32Array): number;
export const AUDIO_LEVEL_DEFAULTS: unknown;
