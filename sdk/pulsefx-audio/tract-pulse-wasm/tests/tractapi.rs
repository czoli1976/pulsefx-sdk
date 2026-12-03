//! sonos/tract#3576 (Istft) and #3584 (OpState export / import / reset) through the fx C ABI's Rust side.
use fx_tract_pulse_wasm::{build_istft, from_plan, Model};
use tract_onnx::prelude::*;
use tract_pulse::model::{PulsedModel, PulsedModelExt};

fn hann(n: usize) -> Vec<f64> { (0..n).map(|i| 0.5 - 0.5 * (2. * std::f64::consts::PI * i as f64 / n as f64).cos()).collect() }

/// f64 reference: numpy irfft (1/N), times the window, overlap-add, divide by the steady-state sum of w^2.
fn reference(frames: &[Vec<f32>], n: usize, h: usize, w: &[f64]) -> Vec<f64> {
    let f = n / 2 + 1;
    let mut acc = vec![0f64; (frames.len() - 1) * h + n];
    for (t, spec) in frames.iter().enumerate() {
        for i in 0..n {
            let mut v = spec[0] as f64;
            for k in 1..f { let ang = 2. * std::f64::consts::PI * (k * i) as f64 / n as f64;
                let m = if k == f - 1 { 1. } else { 2. };
                v += m * (spec[2 * k] as f64 * ang.cos() - if k == f - 1 { 0. } else { spec[2 * k + 1] as f64 * ang.sin() }); }
            acc[t * h + i] += v / n as f64 * w[i];
        }
    }
    let norm: Vec<f64> = (0..h).map(|p| (p..n).step_by(h).map(|k| w[k] * w[k]).sum()).collect();
    acc.iter().enumerate().map(|(i, v)| v / norm[i % h]).collect()
}

fn frames(count: usize, f: usize) -> Vec<Vec<f32>> {
    let mut s = 0x1234_5678u32;
    (0..count).map(|_| (0..2 * f).map(|_| { s ^= s << 13; s ^= s >> 17; s ^= s << 5; (s as f32 / u32::MAX as f32) - 0.5 }).collect()).collect()
}

fn hop(m: &mut Model, spec: &[f32]) -> Vec<f32> {
    unsafe { std::slice::from_raw_parts_mut(m.input_ptr(0), m.input_len(0)).copy_from_slice(spec); }
    m.run().unwrap();
    m.output(0).to_vec()
}

#[test]
fn istft_hann_window_product_matches_reference_after_warmup() {
    let (n, h) = (64, 32);
    let fr = frames(12, n / 2 + 1);
    let mut m = build_istft(n, h, 1, 1).unwrap();
    let got: Vec<f32> = fr.iter().flat_map(|s| hop(&mut m, s)).collect();
    let want = reference(&fr, n, h, &hann(n));
    // hop t emits samples [t*h, t*h+h); from the second hop on every sample has its full window cover
    for i in h..got.len() { assert!((got[i] as f64 - want[i]).abs() < 1e-5, "sample {i}: {} vs {}", got[i], want[i]); }
}

#[test]
fn istft_state_round_trip_and_plan_check() {
    let (n, h) = (64, 32);
    let fr = frames(10, n / 2 + 1);
    let mut a = build_istft(n, h, 3, 2).unwrap();
    for s in &fr[..5] { hop(&mut a, s); }
    let blob = a.export_state().unwrap();
    let mut b = a.spawn().unwrap();
    b.import_state(&blob).unwrap();
    for s in &fr[5..] { assert_eq!(hop(&mut a, s), hop(&mut b, s)); }
    // a blob from another plan (same op, separate build) is refused
    let mut other = build_istft(n, h, 3, 2).unwrap();
    assert!(other.import_state(&blob).is_err());
    // reset == fresh session
    let mut fresh = a.spawn().unwrap();
    a.reset().unwrap();
    for s in &fr[..3] { assert_eq!(hop(&mut a, s), hop(&mut fresh, s)); }
}

#[test]
fn pulsed_delay_state_round_trip() -> TractResult<()> {
    // A pulsed graph with real OpState: a 3-step delay on the streaming axis (what DFN3's pulsed convs carry).
    let mut model = TypedModel::default();
    let s = model.symbols.sym("S");
    let a = model.add_source("a", f32::fact(tvec![s.to_dim(), 2.to_dim()]))?;
    let d = model.wire_node("d", tract_core::ops::array::Pad::new(vec![(3, 0), (0, 0)], tract_core::ops::array::PadMode::Constant(Arc::new(tensor0(0f32)))), &[a])?;
    let d = model.wire_node("sl", tract_core::ops::array::Slice::new(0, 0, s.to_dim()), &d)?;
    model.select_output_outlets(&d)?;
    let plan = PulsedModel::new(&model, s, &1.to_dim())?.into_typed()?.into_optimized()?.into_runnable()?;
    let mut m = from_plan(plan, vec![vec![1, 2]])?;
    let feed = |m: &mut Model, v: f32| -> Vec<f32> { hop(m, &[v, -v]) };
    for k in 0..4 { feed(&mut m, k as f32 + 1.); }
    let blob = m.export_state()?;
    let mut twin = m.spawn()?;
    twin.import_state(&blob)?;
    for k in 4..8 { assert_eq!(feed(&mut m, k as f32 + 1.), feed(&mut twin, k as f32 + 1.)); }
    Ok(())
}

#[test]
fn reset_before_first_run_and_after_import_does_not_panic() {
    let (n, h) = (64, 32);
    let fr = frames(4, n / 2 + 1);
    let mut a = build_istft(n, h, 1, 1).unwrap();
    a.reset().unwrap(); // never ran
    for s in &fr { hop(&mut a, s); }
    let blob = a.export_state().unwrap();
    let mut b = a.spawn().unwrap();
    b.import_state(&blob).unwrap();
    b.reset().unwrap(); // imported, never ran: back to fresh
    let mut fresh = a.spawn().unwrap();
    assert_eq!(hop(&mut b, &fr[0]), hop(&mut fresh, &fr[0]));
}
