//! Send-safe Tract pulse & NNEF runner (ported from web/sdk/pulsefx-audio/tract-pulse-wasm/src/lib.rs).
//!
//! Slots are allocated once at load so steady-state hops do not reallocate.

use std::io::Cursor;
use std::sync::Arc;

use anyhow::{Result, bail};
use tract_core::internal::OutletId;
use tract_core::ops::fft::{Istft, IstftNorm, IstftWindow};
use tract_nnef::prelude::*;
use tract_pulse::WithPulse;
use tract_pulse::model::{PulsedModel, PulsedModelExt};

pub struct PulseModel {
    plan: Arc<TypedSimplePlan>,
    state: Option<TypedSimpleState>,
    /// Pre-allocated input tensors (one per input).
    inputs: Vec<Arc<Tensor>>,
    /// Pre-allocated output buffers (one per output).
    outputs: Vec<Vec<f32>>,
    /// Reused across hops to avoid per-hop TVec allocation where possible.
    scratch: TVec<TValue>,
    /// Guard against resetting a session that never ran.
    ran: bool,
}

// `TypedSimplePlan` and `TypedSimpleState` hold Send+Sync state in tract-core.
// We keep `PulseModel` owned by a single engine/mutex.
unsafe impl Send for PulseModel {}

impl PulseModel {
    pub fn from_plan(plan: Arc<TypedSimplePlan>, in_shapes: Vec<Vec<usize>>) -> Result<Self> {
        let mut inputs = Vec::with_capacity(in_shapes.len());
        for s in &in_shapes {
            let n: usize = s.iter().product();
            inputs.push(Arc::new(Tensor::from_shape(s, &vec![0f32; n])?));
        }

        let model = plan.model();
        let mut outputs = Vec::with_capacity(model.outputs.len());
        for ix in 0..model.outputs.len() {
            let fact = model.output_fact(ix)?;
            let n = fact
                .shape
                .as_concrete()
                .map(|c| c.iter().product::<usize>())
                .unwrap_or(0);
            outputs.push(vec![0f32; n]);
        }

        Ok(Self {
            plan,
            state: None,
            inputs,
            outputs,
            scratch: TVec::new(),
            ran: false,
        })
    }

    /// Load a pulsed gzip NNEF archive (e.g. DeepFilterNet3 member with concrete S = 1).
    pub fn from_pulsed_nnef_bytes(bytes: &[u8]) -> Result<Self> {
        let typed = tract_nnef::nnef()
            .with_pulse()
            .model_for_read(&mut Cursor::new(bytes))?
            .into_optimized()?;
        let plan = typed.into_runnable()?;
        let shapes = plan
            .model()
            .input_outlets()?
            .iter()
            .map(|o| {
                Ok(plan
                    .model()
                    .outlet_fact(*o)?
                    .shape
                    .as_concrete()
                    .map(|c| c.to_vec())
                    .unwrap_or_default())
            })
            .collect::<TractResult<Vec<Vec<usize>>>>()?;
        Self::from_plan(plan, shapes)
    }

    /// Build a streaming inverse STFT + overlap-add pulsed model using Tract's `Istft` op.
    pub fn build_istft(nfft: usize, hop: usize, window: IstftWindow, norm: IstftNorm) -> Result<Self> {
        if hop == 0 || hop > nfft || !nfft.is_multiple_of(2) {
            bail!("invalid istft parameters: nfft={nfft}, hop={hop}");
        }
        let mut model = TypedModel::default();
        let s = model.symbols.sym("S");
        let src = model.add_source(
            "spec",
            f32::fact(tvec![s.to_dim(), (nfft / 2 + 1).to_dim(), 2.to_dim()]),
        )?;
        let y: TVec<OutletId> = model.wire_node(
            "istft",
            Istft {
                axis: 0,
                frame: nfft,
                stride: hop,
                window,
                onesided: true,
                norm,
            },
            &[src],
        )?;
        let re = model.wire_node(
            "re",
            tract_core::ops::array::Slice::new(1, 0, 1),
            &y,
        )?;
        model.select_output_outlets(&re)?;
        let pulsed = PulsedModel::new(&model, s, &1.to_dim())?
            .into_typed()?
            .into_optimized()?;
        let plan = pulsed.into_runnable()?;
        Self::from_plan(plan, vec![vec![1, nfft / 2 + 1, 2]])
    }

    pub fn input_count(&self) -> usize {
        self.inputs.len()
    }

    pub fn output_count(&self) -> usize {
        self.outputs.len()
    }

    /// Copy `src` into an input tensor's flat f32 buffer.
    pub fn set_input_slice(&mut self, index: usize, src: &[f32]) {
        let arc = &mut self.inputs[index];
        let tensor = Arc::make_mut(arc);
        let mut plain = tensor
            .try_as_plain_ram_mut()
            .expect("pulse input tensor is plain RAM");
        let dst = plain
            .as_slice_mut::<f32>()
            .expect("pulse input tensor is f32");
        dst.copy_from_slice(src);
    }

    /// Mutate an input tensor's flat f32 buffer in place via closure.
    ///
    /// Safe for single-owner use between `run()` calls because `PulseModel` owns
    /// the sole `Arc` reference to each input slot once `run()` returns.
    pub fn with_input_mut<R>(&mut self, index: usize, f: impl FnOnce(&mut [f32]) -> R) -> R {
        let arc = &mut self.inputs[index];
        let tensor = Arc::make_mut(arc);
        let mut plain = tensor
            .try_as_plain_ram_mut()
            .expect("pulse input tensor is plain RAM");
        let dst = plain
            .as_slice_mut::<f32>()
            .expect("pulse input tensor is f32");
        f(dst)
    }

    pub fn output_slice(&self, index: usize) -> &[f32] {
        &self.outputs[index]
    }

    pub fn run(&mut self) -> Result<()> {
        if self.state.is_none() {
            self.state = Some(TypedSimpleState::new(&self.plan)?);
        }
        let Self {
            state,
            scratch,
            inputs,
            outputs,
            ..
        } = self;
        scratch.clear();
        for a in inputs.iter() {
            scratch.push(TValue::from_const(Arc::clone(a)));
        }
        let state = state.as_mut().unwrap();
        let values = state.run(std::mem::take(scratch))?;
        for (dst, value) in outputs.iter_mut().zip(values.iter()) {
            let cast = value.cast_to::<f32>()?;
            let sl = cast.try_as_plain_ram()?.as_slice::<f32>()?;
            if dst.len() != sl.len() {
                dst.resize(sl.len(), 0.0);
            }
            dst.copy_from_slice(sl);
        }
        self.ran = true;
        Ok(())
    }

    /// Reset carried pulse / recurrent state without reallocating slots.
    pub fn reset(&mut self) -> Result<()> {
        if let Some(state) = self.state.as_mut() {
            if self.ran {
                state.reset_state()?;
            } else {
                self.state = None;
            }
        }
        self.ran = false;
        Ok(())
    }
}
