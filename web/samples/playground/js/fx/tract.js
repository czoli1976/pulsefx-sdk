// Thin JS glue over fx_tract_wasm.wasm (tract-onnx, CPU, wasm SIMD, C ABI, no wasm-bindgen).
// Prototype code (page-side), not part of fx-sdk main. Loads through the SDK's pulsefx-core/load-wasm.mjs (MIME-resilient streaming
// compile; cached in Cache Storage only when opts carries a sha256 or version).
import {loadWasm} from '/pulsefx-core/load-wasm.mjs';
export async function loadTract(wasmUrl, opts = {}) {
  const instance = await WebAssembly.instantiate(await loadWasm(wasmUrl, opts), {});
  const x = instance.exports;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const err = () => dec.decode(new Uint8Array(x.memory.buffer, x.fx_err_ptr(), x.fx_err_len()));
  function put(bytes) { const p = x.fx_alloc(bytes.length); new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes); return p; }
  return {
    exports: x,
    memoryBytes: () => x.memory.buffer.byteLength,
    load(modelBytes, shapes) {
      const spec = enc.encode(shapes.map(s => s.join(',')).join(';'));
      const mp = put(modelBytes), sp = put(spec);
      const h = x.fx_load(mp, modelBytes.length, sp, spec.length);
      x.fx_free(mp, modelBytes.length); x.fx_free(sp, spec.length);
      if (!h) throw new Error(err());
      const sizes = shapes.map(s => s.reduce((a, b) => a * b, 1));
      return {
        handle: h,
        input(i) { return new Float32Array(x.memory.buffer, x.fx_input_ptr(h, i), sizes[i]); },
        run() { if (x.fx_run(h) !== 0) throw new Error(err()); },
        output(i) { return new Float32Array(x.memory.buffer, x.fx_output_ptr(h, i), x.fx_output_len(h, i)); },
        reset() { x.fx_reset(h); },
        ops() { x.fx_census(h); return err(); },
        drop() { x.fx_drop(h); },
      };
    },
  };
}
