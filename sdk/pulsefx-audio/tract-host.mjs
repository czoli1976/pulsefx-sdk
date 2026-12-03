// JS glue for the Tract wasm builds used by pulsefx-audio: sdk/pulsefx-video/fx_tract_wasm.wasm (fx_load) and sdk/pulsefx-audio/pulsefx_audio.wasm
// (sdk/pulsefx-audio/tract-pulse-wasm: the same C ABI plus fx_load_pulsed, which loads a whole-utterance ONNX graph as a per-frame (S = 1)
// tract-pulse model whose state stays inside tract between runs). Same calls as fx-inference/tract-cpu.mjs, but it also accepts an already
// compiled WebAssembly.Module and does not need TextEncoder/TextDecoder or fetch, so it runs inside an AudioWorkletGlobalScope too.
// Both wasm builds (sonos/tract main b6734741f) also carry fx_load_istft (streaming Istft + overlap-add, sonos/tract#3576) and
// session state snapshots (fx_state_export / fx_state_import / fx_spawn, sonos/tract#3584): see `istft()` and `saveState()` below.
// Tract is the only runtime. A URL is loaded with pulsefx-core/load-wasm.mjs (Cache Storage + MIME-resilient streaming compile;
// opts = its options, e.g. {sha256}); the worklet only ever passes a compiled Module, so it never calls the loader.
import {loadWasm} from '../pulsefx-core/load-wasm.mjs';
const ascii = s => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0x7f; return b; };
const text = b => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; };
export async function loadTractHost(source, opts = {}) {
  let instance;
  if (source instanceof WebAssembly.Module) instance = await WebAssembly.instantiate(source, {});
  else if (typeof source === 'string' || source instanceof URL) instance = await WebAssembly.instantiate(await loadWasm(source, opts), {});
  else ({instance} = await WebAssembly.instantiate(source, {}));
  const x = instance.exports;
  const err = () => text(new Uint8Array(x.memory.buffer, x.fx_err_ptr(), x.fx_err_len()));
  function put(bytes) { const p = x.fx_alloc(bytes.length); new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes); return p; }
  // Views into the load-time slots. Recreated only when wasm memory grows (the buffer detaches).
  // Steady hops return the same Float32Array objects. Valid until that grow.
  function handle(h, sizes) {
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
      handle: h, sizes,
      input(i) { refresh(); return inputs[i] || viewAt(x.fx_input_ptr(h, i), sizes[i]); },
      run() {
        if (x.fx_run(h) !== 0) throw new Error(err());
        refresh();
        // A slot resized on the first concrete hop (symbolic fact was not concrete at load).
        for (let i = 0; i < outputs.length; i++) if (outputs[i].length !== x.fx_output_len(h, i)) outputs[i] = viewAt(x.fx_output_ptr(h, i), x.fx_output_len(h, i));
      },
      output(i) {
        refresh();
        if (typeof x.fx_n_outputs !== 'function') return viewAt(x.fx_output_ptr(h, i), x.fx_output_len(h, i));
        const n = x.fx_output_len(h, i);
        if (!outputs[i] || outputs[i].length !== n) outputs[i] = viewAt(x.fx_output_ptr(h, i), n);
        return outputs[i];
      },
      /** One-input sessions (istft): write input 0, run, return output 0. */
      push(v) { this.input(0).set(v); this.run(); return this.output(0); },
      reset() { x.fx_reset(h); },
      drop() { x.fx_drop(h); },
      /** Snapshot of this session's Tract op states (sonos/tract#3584 export_state): an opaque id that lives in this wasm instance
       *  until freeState(id), loadable only into this session or one spawn()ed from it. Not bytes; it cannot move to another instance. */
      saveState() { const b = x.fx_state_export(h); if (!b) throw new Error(err()); return b; },
      /** import_state: replaces every op state with the snapshot's. Throws for a snapshot taken on another plan. */
      loadState(b) { if (x.fx_state_import(h, b) !== 0) throw new Error(err()); },
      freeState(b) { x.fx_state_free(b); },
      /** A second session on the same optimised plan (fresh state, own slots): no second optimiser pass. */
      spawn() { const h2 = x.fx_spawn(h); if (!h2) throw new Error(err()); return handle(h2, sizes); },
    };
  }
  function call(fn, modelBytes, spec) {
    const sb = ascii(spec), bytes = modelBytes instanceof Uint8Array ? modelBytes : new Uint8Array(modelBytes);
    const mp = put(bytes), sp = put(sb);
    const h = fn(mp, bytes.length, sp, sb.length);
    x.fx_free(mp, bytes.length); x.fx_free(sp, sb.length);
    if (!h) throw new Error(err());
    return h;
  }
  const ISTFT_WINDOW = {rect: 0, hann: 1, 'sqrt-hann': 2, vorbis: 3}, ISTFT_NORM = {none: 0, 'window-product': 1, 'scale-n': 2};
  return {
    exports: x, pulse: typeof x.fx_load_pulsed === 'function', istftOp: typeof x.fx_load_istft === 'function',
    /** Streaming inverse STFT + overlap-add in Tract (sonos/tract#3576 Istft, pulsed: the overlap tail stays in Tract's OpState).
     *  push(spec): one onesided frame, nfft/2+1 bins interleaved [re, im] -> the `hop` finished samples it completes (a view into
     *  wasm memory, valid until the next call on this host). window: rect | hann | sqrt-hann | vorbis (periodic, the dsp.mjs
     *  formulas). norm: none (1/N inverse, plain OLA) | window-product (divide by the running sum of w^2, = olaNorm once the window
     *  is covered) | scale-n (raw inverse, DeepFilterNet). reset() clears the tail; saveState/loadState as for any session. */
    istft({nfft, hop, window, norm}) {
      if (typeof x.fx_load_istft !== 'function') throw new Error('this Tract wasm has no fx_load_istft (rebuild against sonos/tract main with #3576 and #3584)');
      const w = ISTFT_WINDOW[window], n = ISTFT_NORM[norm];
      if (w == null || n == null) throw new TypeError(`istft window ${window} / norm ${norm}`);
      const h = x.fx_load_istft(nfft, hop, w, n);
      if (!h) throw new Error(err());
      return handle(h, [nfft + 2]);
    },
    memoryBytes: () => x.memory.buffer.byteLength,
    /** Fixed shapes (as fx-inference/tract-cpu.mjs): shapes = [[1,1,481,2], [56436]]. */
    load(modelBytes, shapes) {
      const h = call(x.fx_load, modelBytes, shapes.map(s => s.join(',')).join(';'));
      return handle(h, shapes.map(s => s.reduce((a, b) => a * b, 1)));
    },
    /** Pulsed (pulsefx_audio.wasm only): spec = one string per input with S for the streaming axis, e.g. ['1,1,S,32', '1,2,S,96']. */
    loadPulsed(modelBytes, spec) {
      if (typeof x.fx_load_pulsed !== 'function') throw new Error('this Tract wasm has no fx_load_pulsed (use pulsefx_audio.wasm)');
      const h = call(x.fx_load_pulsed, modelBytes, spec.join(';'));
      const n = x.fx_n_inputs(h); return handle(h, Array.from({length: n}, (_, i) => x.fx_input_len(h, i)));
    },
  };
}
