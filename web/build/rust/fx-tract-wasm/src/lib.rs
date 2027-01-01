//! Face WASM runtime. Share the slot, state and C ABI implementation with audio.
//! The `pulsed` feature remains off in this binary, preserving its export set.
#[path = "../../../../sdk/pulsefx-audio/tract-pulse-wasm/src/runtime.rs"]
mod runtime;
pub use runtime::*;
