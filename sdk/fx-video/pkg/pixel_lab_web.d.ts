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
     * Submit GPU canvas ingest, inference and mask export, with no tensor readback.
     */
    run(canvas: OffscreenCanvas): void;
    /**
     * One profiled run: per-kernel GPU milliseconds from timestamp queries.
     * A profiled run uses one compute pass per dispatch, so the sum is not the
     * unprofiled frame cost. Compare labels across calls.
     */
    run_profiled(canvas: OffscreenCanvas): Promise<string>;
    /**
     * Use a different downsample factor without restarting the camera.
     *
     * The first time a factor is used, its network is built. A factor already built in this
     * session is swapped in. Recurrent memory is cleared, because its spatial size follows the
     * factor. The mask texture stays the camera size. The same factor is left as it is.
     */
    set_ratio(ratio: number): number;
}

/**
 * Lets tract use the GPU's matrix units, where the browser has them. Call it before the first
 * [`Segmenter`] is created: the GPU device is asked for them once.
 */
export function use_cooperative_matrices(): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_segmenter_free: (a: number, b: number) => void;
    readonly segmenter_create: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly segmenter_create_rvm: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly segmenter_device: (a: number) => [number, number, number];
    readonly segmenter_graph: (a: number) => [number, number];
    readonly segmenter_mask_texture: (a: number) => any;
    readonly segmenter_run: (a: number, b: any) => [number, number];
    readonly segmenter_run_profiled: (a: number, b: any) => any;
    readonly segmenter_set_ratio: (a: number, b: number) => [number, number, number];
    readonly use_cooperative_matrices: () => [number, number];
    readonly wasm_bindgen_4ecbc8f8d02c73f___convert__closures_____invoke___js_sys_a24496bbeb54b495___Function_fn_wasm_bindgen_4ecbc8f8d02c73f___JsValue_____wasm_bindgen_4ecbc8f8d02c73f___sys__Undefined___js_sys_a24496bbeb54b495___Function_fn_wasm_bindgen_4ecbc8f8d02c73f___JsValue_____wasm_bindgen_4ecbc8f8d02c73f___sys__Undefined_______true_: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen_4ecbc8f8d02c73f___convert__closures_____invoke___wasm_bindgen_4ecbc8f8d02c73f___JsValue__core_9b3796e30d99ddb7___result__Result_____wasm_bindgen_4ecbc8f8d02c73f___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_4ecbc8f8d02c73f___convert__closures_____invoke___wasm_bindgen_4ecbc8f8d02c73f___sys__JsNullable_wgpu_5044895468e23061___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_9b3796e30d99ddb7___result__Result_____wasm_bindgen_4ecbc8f8d02c73f___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_4ecbc8f8d02c73f___convert__closures_____invoke___wasm_bindgen_4ecbc8f8d02c73f___sys__JsNullable_wgpu_5044895468e23061___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_9b3796e30d99ddb7___result__Result_____wasm_bindgen_4ecbc8f8d02c73f___JsError___true__12: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_4ecbc8f8d02c73f___convert__closures_____invoke___wasm_bindgen_4ecbc8f8d02c73f___sys__JsNullable_wgpu_5044895468e23061___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_9b3796e30d99ddb7___result__Result_____wasm_bindgen_4ecbc8f8d02c73f___JsError___true__13: (a: number, b: number, c: any) => [number, number];
    readonly __wbindgen_malloc_command_export: (a: number, b: number) => number;
    readonly __wbindgen_realloc_command_export: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free_command_export: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store_command_export: (a: number) => void;
    readonly __externref_table_alloc_command_export: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure_command_export: (a: number, b: number) => void;
    readonly __externref_table_dealloc_command_export: (a: number) => void;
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
