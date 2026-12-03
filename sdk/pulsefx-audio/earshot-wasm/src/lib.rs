//! Tiny C-ABI wrapper around Earshot v2 for the pulsefx-audio worker: 16 kHz, 256-sample (16 ms) f32 frames in [-1, 1] -> speech probability.
//! No wasm-bindgen. `earshot_new` returns an opaque handle; one handle = one stream (state kept across frames).
use earshot::Detector;
#[no_mangle] pub extern "C" fn fx_alloc(n: usize) -> *mut u8 { let mut v = Vec::<u8>::with_capacity(n.max(4)); let p = v.as_mut_ptr(); std::mem::forget(v); p }
#[no_mangle] pub extern "C" fn fx_free(p: *mut u8, n: usize) { unsafe { drop(Vec::from_raw_parts(p, 0, n.max(4))); } }
#[no_mangle] pub extern "C" fn earshot_new() -> *mut Detector { Box::into_raw(Box::new(Detector::default())) }
#[no_mangle] pub extern "C" fn earshot_reset(h: *mut Detector) { unsafe { *h = Detector::default(); } }
#[no_mangle] pub extern "C" fn earshot_drop(h: *mut Detector) { unsafe { drop(Box::from_raw(h)); } }
/// One 256-sample frame -> probability.
#[no_mangle] pub extern "C" fn earshot_predict(h: *mut Detector, frame: *const f32) -> f32 {
    let d = unsafe { &mut *h }; let x = unsafe { std::slice::from_raw_parts(frame, 256) }; d.predict(x).as_f32()
}
/// n consecutive frames -> n probabilities (for the offline parity check).
#[no_mangle] pub extern "C" fn earshot_run(h: *mut Detector, frames: *const f32, n: usize, out: *mut f32) {
    let d = unsafe { &mut *h }; let x = unsafe { std::slice::from_raw_parts(frames, n * 256) }; let o = unsafe { std::slice::from_raw_parts_mut(out, n) };
    for i in 0..n { o[i] = d.predict(&x[i * 256..(i + 1) * 256]).as_f32(); }
}
