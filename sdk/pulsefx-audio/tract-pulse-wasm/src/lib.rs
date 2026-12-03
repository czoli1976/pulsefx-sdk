//! fx-tract-pulse-wasm: the fx-tract-wasm C ABI (copied from fx-mockup/samples/playground/rust/fx-tract-wasm) plus fx_load_pulsed (tract-pulse, S = 1).
//! Both binaries also carry fx_load_istft (streaming Istft + OLA, sonos/tract#3576) and fx_spawn / fx_state_export /
//! fx_state_import / fx_state_free (session OpState snapshots, sonos/tract#3584). Built from sonos/tract main b6734741f.
//! No wasm-bindgen: JS writes f32 inputs into wasm memory, calls `fx_run`, reads outputs.
//! Slots are allocated once at load. `fx_run` reads those tensors in place (an `Arc` clone, not a
//! copy of the floats) and writes into pre-sized output buffers. `fx_reset` clears session state
//! without reallocating the slots. Views stay valid until the wasm memory grows.
//! pulsefx-audio: CPU Tract runtime for noise suppression, including fx_load_pulsed.
use std::cell::RefCell;
use tract_nnef::prelude::*;
use tract_pulse::model::*;
use tract_pulse::WithPulse;
use tract_core::internal::StateBlob;

type Plan = std::sync::Arc<TypedSimplePlan>;

pub struct Model {
    plan: Plan,
    state: Option<TypedSimpleState>,
    /// One tensor per input. JS writes through `input_ptr`. `run` clones the `Arc`, not the floats.
    inputs: Vec<Arc<Tensor>>,
    /// Pre-sized at load. `run` copies results here. `reset` does not resize them.
    outputs: Vec<Vec<f32>>,
    /// Reused across hops so a model with more than four inputs does not spill a new `TVec` each call.
    scratch: TVec<TValue>,
    /// The session has run at least once (its turn values exist). On sonos/tract main b6734741f `reset_state` on a session that
    /// never ran indexes an empty turn and panics (the guard is in the still-open #3585), so `reset` drops such a session instead.
    ran: bool,
}

thread_local! {
    static MODELS: RefCell<Vec<Option<Model>>> = RefCell::new(Vec::new());
    static LAST_ERR: RefCell<String> = RefCell::new(String::new());
    /// fx_state_export snapshots, by id+1.
    static BLOBS: RefCell<Vec<Option<StateBlob>>> = RefCell::new(Vec::new());
}

fn set_err(e: impl std::fmt::Display) { LAST_ERR.with(|s| *s.borrow_mut() = e.to_string()); }

/// Parse "1,1,1,257;2,1,256" into shapes.
pub fn parse_shapes(spec: &str) -> Vec<Vec<usize>> {
    spec.split(';').filter(|s| !s.trim().is_empty())
        .map(|s| s.split(',').map(|d| d.trim().parse::<usize>().unwrap_or(1)).collect())
        .collect()
}

fn f32_slot(shape: &[usize]) -> TractResult<Arc<Tensor>> {
    let n = shape.iter().product::<usize>();
    let zeros = vec![0f32; n];
    Ok(Arc::new(Tensor::from_shape(shape, &zeros)?))
}

fn output_vecs(plan: &TypedSimplePlan) -> TractResult<Vec<Vec<f32>>> {
    let model = plan.model();
    let mut outs = Vec::with_capacity(model.outputs.len());
    for ix in 0..model.outputs.len() {
        let fact = model.output_fact(ix)?;
        let n = fact.shape.as_concrete().map(|s| s.iter().product::<usize>()).unwrap_or(0);
        outs.push(vec![0f32; n]);
    }
    Ok(outs)
}

/// A runnable plan plus the shapes of its inputs, in order. Slots are allocated here, once.
pub fn from_plan(plan: Arc<TypedSimplePlan>, in_shapes: Vec<Vec<usize>>) -> TractResult<Model> {
    let inputs = in_shapes.iter().map(|s| f32_slot(s)).collect::<TractResult<Vec<_>>>()?;
    let outputs = output_vecs(&plan)?;
    Ok(Model { plan, state: None, inputs, outputs, scratch: TVec::new(), ran: false })
}

/// Load a gzip NNEF archive produced by scripts/convert-models.sh. The graph is already
/// decluttered and optimised. `shapes` must match the concrete inputs baked into the file.
pub fn build(bytes: &[u8], shapes: &[Vec<usize>]) -> TractResult<Model> {
    let typed = tract_nnef::nnef().with_pulse().model_for_read(&mut std::io::Cursor::new(bytes))?.into_optimized()?;
    let plan = typed.into_runnable()?;
    let got = input_shapes(&plan)?;
    if got != shapes {
        return Err(std::io::Error::other(format!("nnef inputs {got:?} do not match {shapes:?}")).into());
    }
    from_plan(plan, shapes.to_vec())
}

fn input_shapes(plan: &TypedSimplePlan) -> TractResult<Vec<Vec<usize>>> {
    plan.model().input_outlets()?.iter()
        .map(|o| Ok(plan.model().outlet_fact(*o)?.shape.as_concrete().map(|c| c.to_vec()).unwrap_or_default()))
        .collect()
}

/// Load a DeepFilterNet3 member that convert-models.sh already pulsified (S = 1).
/// `spec` is the streaming shape the page still passes; the concrete lengths come from the file.
pub fn build_pulsed(bytes: &[u8], _spec: &str) -> TractResult<Model> {
    let typed = tract_nnef::nnef().with_pulse().model_for_read(&mut std::io::Cursor::new(bytes))?.into_optimized()?;
    let plan = typed.into_runnable()?;
    let shapes = input_shapes(&plan)?;
    from_plan(plan, shapes)
}

/// Streaming inverse STFT + overlap-add (`tract_core::ops::fft::Istft`, sonos/tract#3576, pulsed on the frames axis into
/// `PulsedIstft`, whose OLA tail lives in OpState). One input `[1, nfft/2+1, 2]` (one onesided frame, interleaved re/im),
/// one output: the `hop` real samples that frame completes. window: 0 rect (ones), 1 periodic Hann, 2 periodic sqrt-Hann,
/// 3 Vorbis. norm: 0 None (plain OLA, 1/N inverse), 1 WindowProduct (divide by the running sum of w^2), 2 ScaleN (raw inverse).
pub fn build_istft(nfft: usize, hop: usize, window: u32, norm: u32) -> TractResult<Model> {
    use tract_core::ops::fft::{Istft, IstftNorm, IstftWindow};
    let window = match window {
        0 => IstftWindow::Custom(Arc::new(Tensor::from_shape(&[nfft], &vec![1f32; nfft])?)),
        1 => IstftWindow::HannPeriodic, 2 => IstftWindow::SqrtHannPeriodic, 3 => IstftWindow::Vorbis,
        w => return Err(std::io::Error::other(format!("istft window code {w}")).into()),
    };
    let norm = match norm { 0 => IstftNorm::None, 1 => IstftNorm::WindowProduct, 2 => IstftNorm::ScaleN,
        n => return Err(std::io::Error::other(format!("istft norm code {n}")).into()) };
    if hop == 0 || hop > nfft || nfft % 2 != 0 { return Err(std::io::Error::other(format!("istft nfft {nfft} hop {hop}")).into()); }
    let mut model = TypedModel::default();
    let s = model.symbols.sym("S");
    let src = model.add_source("spec", f32::fact(tvec![s.to_dim(), (nfft / 2 + 1).to_dim(), 2.to_dim()]))?;
    let y = model.wire_node("istft", Istft { axis: 0, frame: nfft, stride: hop, window, onesided: true, norm }, &[src])?;
    let re = model.wire_node("re", tract_core::ops::array::Slice::new(1, 0, 1), &y)?;
    model.select_output_outlets(&re)?;
    let pulsed = PulsedModel::new(&model, s, &1.to_dim())?.into_typed()?.into_optimized()?;
    let plan = pulsed.into_runnable()?;
    from_plan(plan, vec![vec![1, nfft / 2 + 1, 2]])
}

fn f32_ptr(t: &Tensor) -> Option<*mut f32> {
    let view = t.try_as_plain_ram().ok()?;
    Some(view.as_slice::<f32>().ok()?.as_ptr() as *mut f32)
}

impl Model {
    /// Synchronous. No float clone and no grow of the bound slots on the steady path.
    /// The first call builds the session; later calls reuse it. A memory grow inside
    /// tract (a kernel output, or the first session) is not a slot realloc.
    /// Upstream `SimpleState::run` consumes its input `TVec`: up to four inputs stay inline,
    /// a fifth spills one small Vec per hop (the drain-and-reuse run is sonos/tract#3585, not merged).
    pub fn run(&mut self) -> TractResult<()> {
        if self.state.is_none() { self.state = Some(TypedSimpleState::new(&self.plan)?); }
        let Model { state, scratch, inputs, outputs, .. } = self;
        scratch.clear();
        for a in inputs.iter() { scratch.push(TValue::from_const(Arc::clone(a))); }
        let state = state.as_mut().unwrap();
        let values = state.run(std::mem::take(scratch))?;
        for (dst, value) in outputs.iter_mut().zip(values.iter()) {
            let cast = value.cast_to::<f32>()?;
            let sl = cast.try_as_plain_ram()?.as_slice::<f32>()?;
            if dst.len() != sl.len() { dst.resize(sl.len(), 0.); }
            dst.copy_from_slice(sl);
        }
        self.ran = true;
        Ok(())
    }
    /// Drop pulse / recurrent op state (`SimpleState::reset_state`, sonos/tract#3584). The input tensors and output buffers stay put.
    pub fn reset(&mut self) -> TractResult<()> {
        if !self.ran { self.state = None; return Ok(()); }   // nothing ran: a fresh session is the reset state (see `ran`)
        if let Some(state) = self.state.as_mut() { state.reset_state()?; }
        Ok(())
    }
    fn session(&mut self) -> TractResult<&mut TypedSimpleState> {
        if self.state.is_none() { self.state = Some(TypedSimpleState::new(&self.plan)?); }
        Ok(self.state.as_mut().unwrap())
    }
    /// Snapshot of every op state (`SimpleState::export_state`, sonos/tract#3584). Opaque, in this wasm instance only,
    /// and only loadable into a session of this same plan (this model or one `spawn`ed from it).
    pub fn export_state(&mut self) -> TractResult<StateBlob> { self.session()?.export_state() }
    /// Load a snapshot (`SimpleState::import_state`). Fails for a blob from another plan.
    pub fn import_state(&mut self, blob: &StateBlob) -> TractResult<()> { self.session()?.import_state(blob) }
    /// A second session on the same plan `Arc` (fresh state, its own slots): a shadow that can hand its state over.
    pub fn spawn(&self) -> TractResult<Model> {
        let shapes = self.inputs.iter().map(|t| t.shape().to_vec()).collect();
        from_plan(self.plan.clone(), shapes)
    }
    fn bind_ptr(slot: *const f32, slot_len: usize, ptr: *const f32, len: usize, what: &str) -> TractResult<()> {
        if slot_len != len { return Err(std::io::Error::other(format!("{what}: bind len {len}, slot {slot_len}")).into()); }
        if !ptr.is_null() && ptr != slot { return Err(std::io::Error::other(format!("{what}: pointer is not the pre-sized slot")).into()); }
        Ok(())
    }
    pub fn bind_input(&self, i: usize, ptr: *mut f32, len: usize) -> TractResult<()> {
        let t = self.inputs.get(i).ok_or_else(|| std::io::Error::other("input index"))?;
        let p = f32_ptr(t).ok_or_else(|| std::io::Error::other("input is not a plain f32 tensor"))?;
        Self::bind_ptr(p, t.len(), ptr, len, "input")
    }
    pub fn bind_output(&self, i: usize, ptr: *mut f32, len: usize) -> TractResult<()> {
        let s = self.outputs.get(i).ok_or_else(|| std::io::Error::other("output index"))?;
        Self::bind_ptr(s.as_ptr(), s.len(), ptr, len, "output")
    }
    pub fn input_ptr(&self, i: usize) -> *mut f32 { self.inputs.get(i).and_then(|t| f32_ptr(t)).unwrap_or(std::ptr::null_mut()) }
    pub fn input_len(&self, i: usize) -> usize { self.inputs.get(i).map(|t| t.len()).unwrap_or(0) }
    pub fn output(&self, i: usize) -> &[f32] { self.outputs.get(i).map(|v| v.as_slice()).unwrap_or(&[]) }
    pub fn output_ptr(&self, i: usize) -> *const f32 { self.outputs.get(i).map(|v| v.as_ptr()).unwrap_or(std::ptr::null()) }
    pub fn op_census(&self) -> String {
        let mut v: Vec<String> = self.plan.model().nodes.iter().map(|n| n.op.name().to_string()).collect();
        v.sort(); v.dedup(); v.join(",")
    }
}

// ---------------- C ABI ----------------
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1)); let p = v.as_mut_ptr(); std::mem::forget(v); p
}
#[cfg_attr(feature = "c-exports", no_mangle)] pub unsafe extern "C" fn fx_free(p: *mut u8, len: usize) { drop(Vec::from_raw_parts(p, 0, len.max(1))); }

/// Returns handle+1 (0 = error, read fx_err_*).
#[cfg_attr(feature = "c-exports", no_mangle)] pub unsafe extern "C" fn fx_load(model: *const u8, model_len: usize, spec: *const u8, spec_len: usize) -> u32 {
    let bytes = std::slice::from_raw_parts(model, model_len);
    let spec = std::str::from_utf8(std::slice::from_raw_parts(spec, spec_len)).unwrap_or("");
    match build(bytes, &parse_shapes(spec)) {
        Ok(m) => MODELS.with(|ms| { let mut ms = ms.borrow_mut(); ms.push(Some(m)); ms.len() as u32 }),
        Err(e) => { set_err(format!("{:?}", e)); 0 }
    }
}
fn with<R>(h: u32, f: impl FnOnce(&mut Model) -> R) -> Option<R> {
    MODELS.with(|ms| ms.borrow_mut().get_mut(h as usize - 1).and_then(|m| m.as_mut()).map(f))
}
/// Pulsed variant of fx_load (see build_pulsed). Returns handle+1 (0 = error).
#[cfg_attr(feature = "c-exports", no_mangle)] pub unsafe extern "C" fn fx_load_pulsed(model: *const u8, model_len: usize, spec: *const u8, spec_len: usize) -> u32 {
    let bytes = std::slice::from_raw_parts(model, model_len);
    let spec = std::str::from_utf8(std::slice::from_raw_parts(spec, spec_len)).unwrap_or("");
    match build_pulsed(bytes, spec) {
        Ok(m) => MODELS.with(|ms| { let mut ms = ms.borrow_mut(); ms.push(Some(m)); ms.len() as u32 }),
        Err(e) => { set_err(format!("{:?}", e)); 0 }
    }
}
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_input_len(h: u32, i: usize) -> usize { with(h, |m| m.input_len(i)).unwrap_or(0) }
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_n_inputs(h: u32) -> usize { with(h, |m| m.inputs.len()).unwrap_or(0) }
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_n_outputs(h: u32) -> usize { with(h, |m| m.outputs.len()).unwrap_or(0) }
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_input_ptr(h: u32, i: usize) -> *mut f32 { with(h, |m| m.input_ptr(i)).unwrap_or(std::ptr::null_mut()) }
/// Confirm slot `i` is the buffer `fx_run` reads. `ptr == NULL` keeps the load-time slot;
/// otherwise it must be that slot (`fx_input_ptr`). Does not allocate. 0 ok, -1 mismatch, -2 bad handle.
#[cfg_attr(feature = "c-exports", no_mangle)] pub unsafe extern "C" fn fx_bind_input(h: u32, i: usize, ptr: *mut f32, len: usize) -> i32 {
    with(h, |m| match m.bind_input(i, ptr, len) { Ok(()) => 0, Err(e) => { set_err(format!("{:?}", e)); -1 } }).unwrap_or(-2)
}
/// Same contract as `fx_bind_input` for an output slot. Does not allocate.
#[cfg_attr(feature = "c-exports", no_mangle)] pub unsafe extern "C" fn fx_bind_output(h: u32, i: usize, ptr: *mut f32, len: usize) -> i32 {
    with(h, |m| match m.bind_output(i, ptr, len) { Ok(()) => 0, Err(e) => { set_err(format!("{:?}", e)); -1 } }).unwrap_or(-2)
}
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_run(h: u32) -> i32 {
    with(h, |m| match m.run() { Ok(()) => 0, Err(e) => { set_err(format!("{:?}", e)); -1 } }).unwrap_or(-2)
}
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_output_ptr(h: u32, i: usize) -> *const f32 { with(h, |m| m.output_ptr(i)).unwrap_or(std::ptr::null()) }
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_output_len(h: u32, i: usize) -> usize { with(h, |m| m.output(i).len()).unwrap_or(0) }
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_reset(h: u32) {
    with(h, |m| if let Err(e) = m.reset() { set_err(format!("{:?}", e)); });
}
/// Streaming ISTFT session (see build_istft). Returns handle+1 (0 = error).
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_load_istft(nfft: usize, hop: usize, window: u32, norm: u32) -> u32 {
    match build_istft(nfft, hop, window, norm) {
        Ok(m) => MODELS.with(|ms| { let mut ms = ms.borrow_mut(); ms.push(Some(m)); ms.len() as u32 }),
        Err(e) => { set_err(format!("{:?}", e)); 0 }
    }
}
/// A new session on the same plan as `h` (fresh state, its own slots). Returns handle+1 (0 = error).
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_spawn(h: u32) -> u32 {
    match with(h, |m| m.spawn()) {
        Some(Ok(m)) => MODELS.with(|ms| { let mut ms = ms.borrow_mut(); ms.push(Some(m)); ms.len() as u32 }),
        Some(Err(e)) => { set_err(format!("{:?}", e)); 0 }
        None => { set_err("bad handle"); 0 }
    }
}
/// Export the session state of `h` (sonos/tract#3584 `export_state`). Returns blob id+1 (0 = error). The blob stays in this
/// wasm instance until fx_state_free; it is not bytes and cannot move to another instance.
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_state_export(h: u32) -> u32 {
    match with(h, |m| m.export_state()) {
        Some(Ok(b)) => BLOBS.with(|bs| { let mut bs = bs.borrow_mut();
            if let Some(i) = bs.iter().position(|x| x.is_none()) { bs[i] = Some(b); (i + 1) as u32 } else { bs.push(Some(b)); bs.len() as u32 } }),
        Some(Err(e)) => { set_err(format!("{:?}", e)); 0 }
        None => { set_err("bad handle"); 0 }
    }
}
/// Import blob `b` into `h` (`import_state`). 0 ok, -1 rejected (another plan, read fx_err_*), -2 bad handle or blob.
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_state_import(h: u32, b: u32) -> i32 {
    let blob = BLOBS.with(|bs| bs.borrow().get((b as usize).wrapping_sub(1)).and_then(|x| x.clone()));
    let Some(blob) = blob else { set_err("bad state blob"); return -2 };
    with(h, |m| match m.import_state(&blob) { Ok(()) => 0, Err(e) => { set_err(format!("{:?}", e)); -1 } }).unwrap_or(-2)
}
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_state_free(b: u32) {
    BLOBS.with(|bs| if let Some(x) = bs.borrow_mut().get_mut((b as usize).wrapping_sub(1)) { *x = None; });
}
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_drop(h: u32) { MODELS.with(|ms| if let Some(s) = ms.borrow_mut().get_mut(h as usize - 1) { *s = None; }); }
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_census(h: u32) -> u32 { if let Some(s) = with(h, |m| m.op_census()) { set_err(s); 1 } else { 0 } }
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_err_ptr() -> *const u8 { LAST_ERR.with(|s| s.borrow().as_ptr()) }
#[cfg_attr(feature = "c-exports", no_mangle)] pub extern "C" fn fx_err_len() -> usize { LAST_ERR.with(|s| s.borrow().len()) }

/// getrandom "custom" backend: tract only needs randomness for ONNX Random* ops, which
/// neither prototype model uses. Deterministic xorshift, NOT cryptographic. Avoids wasm-bindgen.
#[cfg(target_arch = "wasm32")]
#[cfg_attr(feature = "c-exports", no_mangle)]
unsafe extern "Rust" fn __getrandom_v03_custom(dest: *mut u8, len: usize) -> Result<(), getrandom::Error> {
    static mut S: u64 = 0x9E3779B97F4A7C15;
    for i in 0..len { S ^= S << 13; S ^= S >> 7; S ^= S << 17; *dest.add(i) = S as u8; }
    Ok(())
}
