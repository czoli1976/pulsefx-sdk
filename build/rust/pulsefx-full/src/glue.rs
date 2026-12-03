//! wasm-bindgen exports of the audio/face C ABI, compiled into the segmenter
//! crate only with `--features full`. One getrandom backend (wasm_js) and one
//! Tract core: the face ABI is the audio crate without `fx_load_pulsed`, so the
//! face rlib is not linked (its `fx_*` symbols would collide).
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn pulsefx_full_marker() -> u32 {
    1
}

#[wasm_bindgen]
pub fn fx_alloc(len: usize) -> *mut u8 {
    fx_tract_pulse_wasm::fx_alloc(len)
}
#[wasm_bindgen]
pub unsafe fn fx_free(p: *mut u8, len: usize) {
    fx_tract_pulse_wasm::fx_free(p, len)
}
#[wasm_bindgen]
pub unsafe fn fx_load(model: *const u8, model_len: usize, spec: *const u8, spec_len: usize) -> u32 {
    fx_tract_pulse_wasm::fx_load(model, model_len, spec, spec_len)
}
#[wasm_bindgen]
pub unsafe fn fx_load_pulsed(model: *const u8, model_len: usize, spec: *const u8, spec_len: usize) -> u32 {
    fx_tract_pulse_wasm::fx_load_pulsed(model, model_len, spec, spec_len)
}
#[wasm_bindgen]
pub fn fx_input_len(h: u32, i: usize) -> usize {
    fx_tract_pulse_wasm::fx_input_len(h, i)
}
#[wasm_bindgen]
pub fn fx_n_inputs(h: u32) -> usize {
    fx_tract_pulse_wasm::fx_n_inputs(h)
}
#[wasm_bindgen]
pub fn fx_n_outputs(h: u32) -> usize {
    fx_tract_pulse_wasm::fx_n_outputs(h)
}
#[wasm_bindgen]
pub fn fx_input_ptr(h: u32, i: usize) -> *mut f32 {
    fx_tract_pulse_wasm::fx_input_ptr(h, i)
}
#[wasm_bindgen]
pub unsafe fn fx_bind_input(h: u32, i: usize, ptr: *mut f32, len: usize) -> i32 {
    fx_tract_pulse_wasm::fx_bind_input(h, i, ptr, len)
}
#[wasm_bindgen]
pub unsafe fn fx_bind_output(h: u32, i: usize, ptr: *mut f32, len: usize) -> i32 {
    fx_tract_pulse_wasm::fx_bind_output(h, i, ptr, len)
}
#[wasm_bindgen]
pub fn fx_run(h: u32) -> i32 {
    fx_tract_pulse_wasm::fx_run(h)
}
#[wasm_bindgen]
pub fn fx_output_ptr(h: u32, i: usize) -> *const f32 {
    fx_tract_pulse_wasm::fx_output_ptr(h, i)
}
#[wasm_bindgen]
pub fn fx_output_len(h: u32, i: usize) -> usize {
    fx_tract_pulse_wasm::fx_output_len(h, i)
}
#[wasm_bindgen]
pub fn fx_reset(h: u32) {
    fx_tract_pulse_wasm::fx_reset(h)
}
#[wasm_bindgen]
pub fn fx_load_istft(nfft: usize, hop: usize, window: u32, norm: u32) -> u32 {
    fx_tract_pulse_wasm::fx_load_istft(nfft, hop, window, norm)
}
#[wasm_bindgen]
pub fn fx_spawn(h: u32) -> u32 {
    fx_tract_pulse_wasm::fx_spawn(h)
}
#[wasm_bindgen]
pub fn fx_state_export(h: u32) -> u32 {
    fx_tract_pulse_wasm::fx_state_export(h)
}
#[wasm_bindgen]
pub fn fx_state_import(h: u32, b: u32) -> i32 {
    fx_tract_pulse_wasm::fx_state_import(h, b)
}
#[wasm_bindgen]
pub fn fx_state_free(b: u32) {
    fx_tract_pulse_wasm::fx_state_free(b)
}
#[wasm_bindgen]
pub fn fx_drop(h: u32) {
    fx_tract_pulse_wasm::fx_drop(h)
}
#[wasm_bindgen]
pub fn fx_census(h: u32) -> u32 {
    fx_tract_pulse_wasm::fx_census(h)
}
#[wasm_bindgen]
pub fn fx_err_ptr() -> *const u8 {
    fx_tract_pulse_wasm::fx_err_ptr()
}
#[wasm_bindgen]
pub fn fx_err_len() -> usize {
    fx_tract_pulse_wasm::fx_err_len()
}
