//! A warmed hop on the bound-buffer path allocates no heap (up to four inputs / outputs; see the five-input test).
//! Run single-threaded: the counter is process-wide (`cargo test --profile alloc-test --test steady_hop -- --test-threads=1`).
//!
//! Counted with a process-wide allocator, release optimisations (the audio thread
//! is a release wasm build: no debug_assertions). The plans are passthrough
//! sources, including a pulsed `S` axis at pulse 1, so tract itself does not
//! allocate a kernel output. A real conv still allocates its own output tensor
//! inside tract; these tests are the slot path that used to `clone` every hop.
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use tract_onnx::prelude::*;
use tract_pulse::model::{PulsedModel, PulsedModelExt};

static COUNT: AtomicUsize = AtomicUsize::new(0);
static ARMED: AtomicBool = AtomicBool::new(false);
static IN_BT: AtomicBool = AtomicBool::new(false);

struct CountAlloc;

unsafe impl GlobalAlloc for CountAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        note(layout.size());
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        note(layout.size());
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        note(new_size);
        unsafe { System.realloc(ptr, layout, new_size) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

fn note(size: usize) {
    if ARMED.load(Ordering::Relaxed) && !IN_BT.load(Ordering::Relaxed) {
        let n = COUNT.fetch_add(1, Ordering::Relaxed);
        if n == 0 {
            IN_BT.store(true, Ordering::Relaxed);
            let bt = std::backtrace::Backtrace::force_capture();
            eprintln!("steady hop allocated {size} bytes\n{bt}");
            IN_BT.store(false, Ordering::Relaxed);
        }
    }
}

#[global_allocator]
static GA: CountAlloc = CountAlloc;

fn plan_sources(n: usize) -> TractResult<Arc<TypedSimplePlan>> {
    let mut model = TypedModel::default();
    let mut outs = Vec::with_capacity(n);
    for i in 0..n {
        outs.push(model.add_source(format!("a{i}"), f32::fact(&[8]).into())?);
    }
    model.select_output_outlets(&outs)?;
    model.into_runnable()
}

fn shapes(plan: &TypedSimplePlan) -> TractResult<Vec<Vec<usize>>> {
    plan.model()
        .input_outlets()?
        .iter()
        .map(|o| {
            Ok(plan.model().outlet_fact(*o)?.shape.as_concrete().ok_or_else(|| std::io::Error::other("input shape"))?.to_vec())
        })
        .collect()
}

fn fill(m: &fx_tract_pulse_wasm::Model, i: usize, v: f32) {
    let p = m.input_ptr(i);
    let n = m.input_len(i);
    unsafe { std::slice::from_raw_parts_mut(p, n).fill(v); }
}

fn warm(m: &mut fx_tract_pulse_wasm::Model) {
    for _ in 0..3 {
        m.reset().unwrap();
        m.run().unwrap();
    }
}

fn armed_hop(m: &mut fx_tract_pulse_wasm::Model, also_reset: bool) -> usize {
    COUNT.store(0, Ordering::Relaxed);
    ARMED.store(true, Ordering::Relaxed);
    if also_reset {
        m.reset().unwrap();
    }
    m.run().unwrap();
    ARMED.store(false, Ordering::Relaxed);
    COUNT.load(Ordering::Relaxed)
}

#[test]
fn warmed_source_hop_allocates_nothing() -> TractResult<()> {
    let plan = plan_sources(1)?;
    let mut m = fx_tract_pulse_wasm::from_plan(plan.clone(), shapes(&plan)?)?;
    let ip = m.input_ptr(0);
    let op = m.output_ptr(0);
    warm(&mut m);
    assert_eq!(armed_hop(&mut m, true), 0, "CarriedSession hop (reset + run)");
    assert_eq!(armed_hop(&mut m, false), 0, "pulsed-style hop (run only)");
    assert_eq!(m.input_ptr(0), ip, "reset reallocated the input slot");
    assert_eq!(m.output_ptr(0), op, "reset reallocated the output slot");
    m.bind_input(0, ip, m.input_len(0))?;
    m.bind_input(0, std::ptr::null_mut(), m.input_len(0))?;
    assert!(m.bind_input(0, ip, m.input_len(0) + 1).is_err());
    let mut foreign = [0f32; 4];
    assert!(m.bind_input(0, foreign.as_mut_ptr(), m.input_len(0)).is_err());
    fill(&m, 0, 0.25);
    m.run()?;
    assert!(m.output(0).iter().all(|x| *x == 0.25));
    fill(&m, 0, -1.5);
    m.reset()?;
    m.run()?;
    assert!(m.output(0).iter().all(|x| *x == -1.5), "run cloned a stale input");
    assert_eq!(m.input_ptr(0), ip);
    assert_eq!(m.output_ptr(0), op);
    Ok(())
}

#[test]
fn five_inputs_spill_two_small_vecs_until_tract_3585() -> TractResult<()> {
    let plan = plan_sources(5)?;
    let sh = shapes(&plan)?;
    assert_eq!(sh.len(), 5, "plan dropped inputs; the scratch spill would not be tested");
    let mut m = fx_tract_pulse_wasm::from_plan(plan, sh)?;
    let ptrs: Vec<_> = (0..5).map(|i| (m.input_ptr(i), m.output_ptr(i))).collect();
    warm(&mut m);
    // Upstream main's `SimpleState::run` takes its inputs by value and collects a new output TVec: past four values the
    // SmallVec spills, so a five-input hop allocates twice (input + output). The drain-and-reuse run that made this 0 is
    // sonos/tract#3585, still open and not used here. Measured, kept as a guard so it does not get worse.
    const SPILLS: usize = 2;
    assert_eq!(armed_hop(&mut m, true), SPILLS);
    for (i, (ip, op)) in ptrs.iter().enumerate() {
        assert_eq!(m.input_ptr(i), *ip);
        assert_eq!(m.output_ptr(i), *op);
        fill(&m, i, i as f32);
    }
    assert_eq!(armed_hop(&mut m, false), SPILLS);
    for i in 0..5 {
        assert!(m.output(i).iter().all(|x| *x == i as f32));
    }
    Ok(())
}

#[test]
fn warmed_pulsed_hop_allocates_nothing() -> TractResult<()> {
    let mut model = TypedModel::default();
    let s = model.symbols.sym("S");
    let a = model.add_source("a", f32::fact(tvec![s.to_dim(), 4.to_dim()]).into())?;
    model.select_output_outlets(&[a])?;
    let pulsed = PulsedModel::new(&model, s, &1.to_dim())?.into_typed()?.into_optimized()?;
    let plan = pulsed.into_runnable()?;
    let sh = shapes(&plan)?;
    assert_eq!(sh, vec![vec![1, 4]]);
    let mut m = fx_tract_pulse_wasm::from_plan(plan, sh)?;
    let ip = m.input_ptr(0);
    let op = m.output_ptr(0);
    warm(&mut m);
    assert_eq!(armed_hop(&mut m, false), 0, "pulsed run");
    assert_eq!(armed_hop(&mut m, true), 0, "pulsed reset + run");
    assert_eq!(m.input_ptr(0), ip);
    assert_eq!(m.output_ptr(0), op);
    fill(&m, 0, 3.0);
    m.run()?;
    assert!(m.output(0).iter().all(|x| *x == 3.0));
    Ok(())
}
