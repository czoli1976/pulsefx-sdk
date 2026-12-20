/** One MediaStream in, one MediaStream out. Models come from JSON, not from runtime registration. */

export const PACK_SCHEMA: 'fx-props/1';

/** Empty string when video can start. Otherwise the reason it cannot. */
export function support(win?: typeof globalThis): string;

export function defaultNsModel(): string;

export interface PulseFXPlan {
  model: string;
  /** null means the video track is passed through. */
  background: {mode: 'blur' | 'colour' | 'image' | 'video'; [key: string]: unknown} | null;
  audio: {enabled: boolean; model: string | null};
  prop: {id: string; [key: string]: unknown} | null;
  /** Workgroup cooperative matrices. Off unless requested. */
  cooperative: boolean;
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
  setModel(model: string): Promise<void>;
  setEnabled(on: boolean): void;
  getStats(): {
    enabled: boolean;
    model: string | null;
    audioModel: string | null;
    cooperative: {requested: boolean; supported: boolean; active: boolean};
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
