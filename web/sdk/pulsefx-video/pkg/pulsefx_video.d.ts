/* tslint:disable */
/* eslint-disable */

/**
 * A person segmenter whose mask stays on the GPU for the page's compositor.
 */
export class Segmenter {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Compiles this model's shaders concurrently and resolves when they are ready.
     * The run is not used: recurrent memory is restored afterwards.
     */
    compile_pipelines(canvas: OffscreenCanvas): Promise<void>;
    /**
     * Prepare a single-input RGB NCHW ONNX segmenter at `width` x `height`.
     * Each input channel is fed as `(value - mean) / std` from RGB in [0, 1];
     * `mean` and `std` hold one value per channel.
     */
    static create(model: Uint8Array | number[], width: number, height: number, mean: Float32Array | number[], std: Float32Array | number[], f16_body?: boolean | null): Promise<Segmenter>;
    /**
     * Robust Video Matting, MobileNetV3. `ratio` is the downsample factor for this run, in
     * (0, 1]. Pass it at init and change it later with [`Segmenter::set_ratio`]. The four
     * recurrent states stay on the GPU from frame to frame. Each input keeps the file's
     * dtype. Recurrent state stays that dtype. The matte is f32.
     */
    static create_rvm(model: Uint8Array | number[], width: number, height: number, ratio: number): Promise<Segmenter>;
    /**
     * The shared WebGPU device for capture and compositing.
     */
    device(): any;
    /**
     * Prepared model nodes for the page's GPU coverage audit.
     */
    graph(): string;
    /**
     * The GPU-only output mask texture.
     */
    mask_texture(): any;
    /**
     * Register `(reason: string, message: string) => void` for WebGPU device loss.
     * `reason` is `Unknown` for an unexpected loss and `Destroyed` when rebind
     * drops the previous device. Call [`Self::rebind`] after this returns.
     */
    on_device_lost(cb: Function): void;
    /**
     * Rebuild pipelines, buffers and the mask on a fresh GPU device after a loss.
     * Recurrent RVM state is cleared. The mask texture handle changes; call
     * [`Self::mask_texture`] and [`Self::device`] again.
     */
    rebind(): Promise<void>;
    /**
     * Submit GPU canvas ingest, inference and mask export, with no tensor readback.
     */
    run(canvas: OffscreenCanvas): void;
    /**
     * [`Segmenter::run`] on `crop` (`[x, y, width, height]` in display pixels) of a camera
     * frame, resized to the model resolution on the GPU. The frame is read in place, so it
     * may be closed once this returns.
     */
    run_frame(frame: VideoFrame, crop: Float32Array | number[]): void;
    /**
     * Use a different downsample factor without restarting the camera.
     *
     * The first time a factor is used, its network is built. A factor already built in this
     * session is swapped in. Recurrent memory is cleared, because its spatial size follows the
     * factor. The mask texture stays the camera size. The same factor is left as it is.
     */
    set_ratio(ratio: number): number;
    /**
     * Runs the model once on `canvas`, leaving the recurrent memory as it was, so the browser
     * starts compiling its shaders before there is a camera frame. Returns before it is done.
     */
    warm_up(canvas: OffscreenCanvas): void;
}

/**
 * Set one Tract knob before the device is created or a model is prepared.
 * `value` is the string the knob parser accepts (`true`, `false`, or an integer).
 */
export function set_tract_knob(name: string, value: string): void;

/**
 * Lets tract use the GPU's matrix units, where the browser has them. Call it before the first
 * [`Segmenter`] is created: the GPU device is asked for them once.
 */
export function use_cooperative_matrices(): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_segmenter_free: (a: number, b: number) => void;
    readonly segmenter_compile_pipelines: (a: number, b: any) => any;
    readonly segmenter_create: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly segmenter_create_rvm: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly segmenter_device: (a: number) => [number, number, number];
    readonly segmenter_graph: (a: number) => [number, number];
    readonly segmenter_mask_texture: (a: number) => any;
    readonly segmenter_on_device_lost: (a: number, b: any) => void;
    readonly segmenter_rebind: (a: number) => any;
    readonly segmenter_run: (a: number, b: any) => [number, number];
    readonly segmenter_run_frame: (a: number, b: any, c: number, d: number) => [number, number];
    readonly segmenter_set_ratio: (a: number, b: number) => [number, number, number];
    readonly segmenter_warm_up: (a: number, b: any) => [number, number];
    readonly set_tract_knob: (a: number, b: number, c: number, d: number) => [number, number];
    readonly use_cooperative_matrices: () => [number, number];
    readonly __wasm_bindgen_func_elem_7438: (a: number, b: number, c: any) => [number, number];
    readonly __wasm_bindgen_func_elem_7438_18: (a: number, b: number, c: any) => [number, number];
    readonly __wasm_bindgen_func_elem_7578: (a: number, b: number, c: any) => [number, number];
    readonly __wasm_bindgen_func_elem_7579: (a: number, b: number, c: any, d: any) => void;
    readonly __wasm_bindgen_func_elem_7439: (a: number, b: number, c: any) => void;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_export5: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_export6: (a: number, b: number) => void;
    readonly __wbindgen_export7: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
