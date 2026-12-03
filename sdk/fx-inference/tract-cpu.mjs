// Thin JS glue over fx_tract_wasm.wasm (tract-onnx, CPU, wasm, C ABI, no wasm-bindgen). Reused from the test page's
// samples/playground/js/fx/tract.js (same exports and calls); changed only to accept wasm bytes as well as a URL, so the face
// worker and Node tests share it, and a URL now goes through pulsefx-core/load-wasm.mjs (Cache Storage keyed by opts.sha256,
// MIME-resilient streaming compile). Tract is the only runtime.
import {loadWasm} from '../pulsefx-core/load-wasm.mjs';
export async function loadTract(source, opts = {}) {
  const {instance} = typeof source === 'string' || source instanceof URL
    ? {instance: await WebAssembly.instantiate(await loadWasm(source, opts), {})}
    : await WebAssembly.instantiate(source, {});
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
      // Same slot views as tract-host.mjs: one Float32Array per input/output until wasm memory grows.
      const nOut = typeof x.fx_n_outputs === 'function' ? x.fx_n_outputs(h) : 0;
      let buffer = x.memory.buffer;
      const viewAt = (ptr, len) => len ? new Float32Array(x.memory.buffer, ptr, len) : new Float32Array();
      let inputs = sizes.map((n, i) => viewAt(x.fx_input_ptr(h, i), n));
      let outputs = Array.from({length: nOut}, (_, i) => viewAt(x.fx_output_ptr(h, i), x.fx_output_len(h, i)));
      const refresh = () => {
        if (x.memory.buffer === buffer) return;
        buffer = x.memory.buffer;
        inputs = sizes.map((n, i) => viewAt(x.fx_input_ptr(h, i), n));
        outputs = Array.from({length: nOut}, (_, i) => viewAt(x.fx_output_ptr(h, i), x.fx_output_len(h, i)));
      };
      return {
        handle: h,
        input(i) { refresh(); return inputs[i] || viewAt(x.fx_input_ptr(h, i), sizes[i]); },
        run() {
          if (x.fx_run(h) !== 0) throw new Error(err());
          refresh();
          for (let i = 0; i < outputs.length; i++) if (outputs[i].length !== x.fx_output_len(h, i)) outputs[i] = viewAt(x.fx_output_ptr(h, i), x.fx_output_len(h, i));
        },
        output(i) {
          refresh();
          if (typeof x.fx_n_outputs !== 'function') return viewAt(x.fx_output_ptr(h, i), x.fx_output_len(h, i));
          const n = x.fx_output_len(h, i);
          if (!outputs[i] || outputs[i].length !== n) outputs[i] = viewAt(x.fx_output_ptr(h, i), n);
          return outputs[i];
        },
        reset() { x.fx_reset(h); },
        drop() { x.fx_drop(h); },
      };
    },
  };
}
