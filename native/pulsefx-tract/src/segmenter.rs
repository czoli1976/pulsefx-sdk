//! GPU-resident person segmentation / matting runner backed by `tract-wgpu`.
//!
//! Supports:
//! - Fixed-size NNEF models (MediaPipe 256×256, MediaPipe Landscape 256×144, PP-HumanSegV2, MODNet, Longpipe).
//! - Recurrent RVM NNEF models (`rvm_mobilenetv3_fp16.nnef.tgz` / `fp32`) with dynamic
//!   `downsample_ratio` constant folding and `H`/`W`/`resize`/`resize_0` symbol binding.

use std::collections::HashMap;
use std::io::Cursor;
use std::sync::Arc;

use anyhow::{Context, Result};
use pulsefx_core::VideoModelDef;
use tract_core::internal::*;
use tract_core::knobs::KnobScope;
use tract_core::runtime::runtime_for_name;
use tract_gpu::tensor::{DeviceTensor, DeviceTensorExt, IntoDevice};
use tract_nnef::prelude::*;
use tract_onnx_opl::WithOnnx;
use tract_pulse::WithPulse;
use tract_wgpu::{
    Normalization, WgpuContext, compile_pipelines, ensure_wgpu_coverage,
    tensor_from_rgba8_normalized, tensor_from_texture, tensor_to_texture,
};

/// Replace input node `name` with a rank-1 f32 constant and drop it from model inputs.
fn plug_const_f32(model: &mut TypedModel, name: &str, values: &[f32]) -> Result<()> {
    let id = model
        .node_id_by_name(name)
        .with_context(|| format!("missing input node {name}"))?;
    let old = OutletId::new(id, 0);
    let tensor = tensor1(values);
    let konst = model.add_const(format!("{name}/value"), tensor)?;
    for node in model.nodes_mut() {
        for input in node.inputs.iter_mut() {
            if *input == old {
                *input = konst;
            }
        }
    }
    model.inputs.retain(|input| input.node != id);
    Ok(())
}

/// Choose an RVM downsample ratio that keeps the longest edge around 512 px without upscaling.
/// Matches `pulsefx-sdk/web/sdk/fx-inference/models.mjs` `rvmRatio`: `min(512 / max(w, h), 1)`.
pub fn auto_rvm_ratio(width: u32, height: u32) -> f32 {
    let long = width.max(height).max(1) as f32;
    (512.0 / long).min(1.0)
}

/// Resolve an RVM scale choice (`None` = Auto), matching Web's `rvmScale`.
pub fn rvm_scale(width: u32, height: u32, choice: Option<f32>) -> Result<f32> {
    match choice {
        None => Ok(auto_rvm_ratio(width, height)),
        Some(r) if r.is_finite() && r > 0.0 && r <= 1.0 => Ok(r),
        Some(r) => anyhow::bail!("RVM scale must be in (0, 1], got {r}"),
    }
}

/// Format an RVM `R` factor matching Web's `formatR` (`"0.4"`, `"1.0"`, `"0.267"`, `"0.533"`).
pub fn format_r(ratio: f32) -> String {
    let one = (ratio * 10.0).round() / 10.0;
    if (ratio - one).abs() < 1e-6 {
        format!("{one:.1}")
    } else {
        // Match JS `Number.prototype.toFixed(3)` (round-half-away-from-zero).
        let rounded = (f64::from(ratio) * 1000.0).round() / 1000.0;
        let s = format!("{rounded:.3}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

fn rvm_state_shapes(width: u32, height: u32, ratio: f32) -> [[usize; 4]; 4] {
    let down_h = ((height as f32 * ratio) as usize).max(1);
    let down_w = ((width as f32 * ratio) as usize).max(1);
    [(16usize, 2usize), (20, 4), (40, 8), (64, 16)].map(|(channels, stride)| {
        [1, channels, down_h.div_ceil(stride), down_w.div_ceil(stride)]
    })
}

fn zero_recurrent_tensors(shapes: &[[usize; 4]; 4], f16_recurrent: bool) -> Result<Vec<TValue>> {
    let mut out = Vec::with_capacity(shapes.len());
    for shape in shapes {
        let len: usize = shape.iter().product();
        let t = if f16_recurrent {
            unsafe { Tensor::from_raw_dt(DatumType::F16, shape, &vec![0u8; len * 2])? }
        } else {
            Tensor::from_shape(shape, &vec![0f32; len])?
        };
        out.push(t.into_device()?.into_tensor().into_tvalue());
    }
    Ok(out)
}

pub struct VideoSegmenter {
    model_def: VideoModelDef,
    ctx: WgpuContext,
    backend_name: String,
    runnable: Arc<dyn Runnable>,
    state: Box<dyn State>,
    /// Output index of the single-channel alpha mask. RVM outputs `[fgr, pha, r1o..r4o]`.
    alpha_index: usize,
    /// Model input dimensions (for fixed models, fixed from manifest; for RVM, camera size).
    model_w: u32,
    model_h: u32,
    /// Active RVM downsample ratio, or `None` for fixed models.
    rvm_ratio: Option<f32>,
    /// Recurrent state tensors (kept from outputs 2..6 between frames for RVM).
    recurrent: Vec<TValue>,
    recurrent_f16: bool,
    /// Whether the model expects `src` in f16.
    input_f16: bool,
    /// Reusable NCHW f32 host staging buffer for `infer_from_rgba` fallback if needed.
    nchw_buf: Vec<f32>,
    /// Output mask texture (`Rgba8Unorm`) owned by us on `ctx.device()`.
    mask_texture: wgpu::Texture,
    mask_view: wgpu::TextureView,
}

unsafe impl Send for VideoSegmenter {}

impl VideoSegmenter {
    /// Load a video segmentation/matting NNEF archive onto `tract-wgpu`.
    pub fn load(
        model_def: VideoModelDef,
        nnef_bytes: &[u8],
        frame_width: u32,
        frame_height: u32,
    ) -> Result<Self> {
        Self::load_with_ratio(model_def, nnef_bytes, frame_width, frame_height, None)
    }

    /// Load a video segmentation/matting NNEF archive onto `tract-wgpu`, optionally
    /// overriding RVM's `downsample_ratio` (`None` = Auto = `min(512 / max(w, h), 1)`).
    pub fn load_with_ratio(
        model_def: VideoModelDef,
        nnef_bytes: &[u8],
        frame_width: u32,
        frame_height: u32,
        ratio_override: Option<f32>,
    ) -> Result<Self> {
        let ctx = tract_wgpu::try_wgpu_context().context("initializing tract-wgpu context")?;
        let adapter_backend = format!("{:?}", "wgpu");
        let _ = adapter_backend;
        let runtime = runtime_for_name("wgpu")
            .context("wgpu runtime lookup")?
            .context("wgpu runtime not registered")?;

        let (typed, model_w, model_h, alpha_index, rvm_ratio, recurrent_f16, input_f16) =
            if model_def.is_rvm() {
                let ratio = rvm_scale(frame_width, frame_height, ratio_override)?;
                let mut loaded = tract_nnef::nnef()
                    .with_onnx()
                    .with_pulse()
                    .model_for_read(&mut Cursor::new(nnef_bytes))
                    .context("loading RVM NNEF archive")?;
                plug_const_f32(&mut loaded, "downsample_ratio", &[ratio])?;
                let down_h = ((frame_height as f32 * ratio) as i64).max(1);
                let down_w = ((frame_width as f32 * ratio) as i64).max(1);

                let mut subs: HashMap<Symbol, TDim> = HashMap::new();
                if let Some(s) = loaded.symbols.get("H") {
                    subs.insert(s, (frame_height as i64).to_dim());
                }
                if let Some(s) = loaded.symbols.get("W") {
                    subs.insert(s, (frame_width as i64).to_dim());
                }
                if let Some(s) = loaded.symbols.get("resize") {
                    subs.insert(s, down_h.to_dim());
                }
                if let Some(s) = loaded.symbols.get("resize_0") {
                    subs.insert(s, down_w.to_dim());
                }
                let mut concrete = loaded.set_symbols(&subs)?;
                concrete.declutter().context("decluttering RVM graph")?;

                let in_f16 = concrete.input_fact(0)?.datum_type == DatumType::F16;
                let rec_f16 = concrete.inputs.len() > 1
                    && concrete.input_fact(1)?.datum_type == DatumType::F16;
                (
                    concrete,
                    frame_width,
                    frame_height,
                    1usize,
                    Some(ratio),
                    rec_f16,
                    in_f16,
                )
            } else {
                let (w, h) = model_def
                    .fixed_dims()
                    .context("fixed model missing input dimensions")?;
                let mut loaded = tract_nnef::nnef()
                    .with_onnx()
                    .with_pulse()
                    .model_for_read(&mut Cursor::new(nnef_bytes))
                    .context("loading fixed segmenter NNEF archive")?;
                loaded.declutter().context("decluttering fixed segmenter graph")?;
                let in_f16 = loaded.input_fact(0)?.datum_type == DatumType::F16;
                (loaded, w, h, 0usize, None, false, in_f16)
            };

        let scope = KnobScope::new([
            ("TRACT_WGPU_KEEP_OUTPUTS_ON_DEVICE", "true"),
            ("TRACT_WGPU_LAUNCH_TAPE", "true"),
        ])
        .context("configuring tract-wgpu knobs")?;
        let runnable = scope
            .enter(|| runtime.prepare(typed))
            .context("preparing model on tract-wgpu")?;
        if let Some(m) = runnable.typed_model() {
            ensure_wgpu_coverage(m).context("verifying full GPU coverage")?;
        }
        let mut state = runnable.spawn().context("spawning tract-wgpu state")?;

        let recurrent = if let Some(ratio) = rvm_ratio {
            let shapes = rvm_state_shapes(model_w, model_h, ratio);
            zero_recurrent_tensors(&shapes, recurrent_f16)?
        } else {
            Vec::new()
        };

        let mask_texture = ctx.device().create_texture(&wgpu::TextureDescriptor {
            label: Some("pulsefx-mask"),
            size: wgpu::Extent3d {
                width: model_w,
                height: model_h,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::STORAGE_BINDING
                | wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::COPY_SRC
                | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
            texture_binding_view_dimension: None,
        });
        let mask_view = mask_texture.create_view(&wgpu::TextureViewDescriptor::default());

        // Pre-compile all compute shaders in parallel during load instead of on frame 1.
        let dummy_src = DeviceTensor::uninitialized_dt(
            if input_f16 { DatumType::F16 } else { DatumType::F32 },
            &[1, 3, model_h as usize, model_w as usize],
        )?
        .into_tensor()
        .into_tvalue();
        let mut dummy_inputs: TVec<TValue> = TVec::new();
        dummy_inputs.push(dummy_src);
        for r in &recurrent {
            dummy_inputs.push(r.clone());
        }
        pollster::block_on(compile_pipelines(|| {
            if !input_f16 {
                let _ = tensor_from_texture(
                    &mask_texture,
                    &mask_view,
                    model_w,
                    model_h,
                    Normalization::IDENTITY,
                )?;
            }
            let outputs = state.run(dummy_inputs)?;
            if let Some(dev) = outputs[alpha_index].as_device_tensor() {
                tensor_to_texture(dev, &mask_texture, model_w, model_h)?;
            }
            Ok(())
        }))
        .context("precompiling tract-wgpu shaders")?;

        let backend_name = detect_backend_label();

        Ok(Self {
            model_def,
            ctx,
            backend_name,
            runnable: Arc::from(runnable),
            state,
            alpha_index,
            model_w,
            model_h,
            rvm_ratio,
            recurrent,
            recurrent_f16,
            input_f16,
            nchw_buf: vec![0.0; (3 * model_w * model_h) as usize],
            mask_texture,
            mask_view,
        })
    }

    pub fn context(&self) -> &WgpuContext {
        &self.ctx
    }

    pub fn backend_name(&self) -> &str {
        &self.backend_name
    }

    pub fn model_def(&self) -> &VideoModelDef {
        &self.model_def
    }

    pub fn model_dims(&self) -> (u32, u32) {
        (self.model_w, self.model_h)
    }

    pub fn mask_texture(&self) -> &wgpu::Texture {
        &self.mask_texture
    }

    pub fn mask_view(&self) -> &wgpu::TextureView {
        &self.mask_view
    }

    pub fn is_rvm(&self) -> bool {
        self.rvm_ratio.is_some()
    }

    pub fn rvm_ratio(&self) -> Option<f32> {
        self.rvm_ratio
    }

    /// Reset RVM recurrent memories back to zeros.
    pub fn reset_state(&mut self) -> Result<()> {
        if let Some(ratio) = self.rvm_ratio {
            let shapes = rvm_state_shapes(self.model_w, self.model_h, ratio);
            self.recurrent = zero_recurrent_tensors(&shapes, self.recurrent_f16)?;
        }
        Ok(())
    }

    /// Run segmentation directly on an RGBA8 GPU texture of size `(model_w, model_h)`
    /// on the shared `wgpu::Device`, keeping inputs, recurrent states, and the output
    /// mask resident on GPU with zero CPU readback.
    pub fn infer_texture_to_mask(
        &mut self,
        texture: &wgpu::Texture,
        view: &wgpu::TextureView,
        width: u32,
        height: u32,
    ) -> Result<()> {
        anyhow::ensure!(
            width == self.model_w && height == self.model_h,
            "input texture {width}x{height} != model {}x{}",
            self.model_w,
            self.model_h
        );
        let norm = Normalization { mean: self.model_def.mean, std: self.model_def.std };
        let src = if self.input_f16 {
            let dev = tensor_from_texture(texture, view, width, height, norm)?;
            dev.into_tensor()
                .cast_to::<tract_data::half::f16>()?
                .into_owned()
                .into_tvalue()
        } else {
            tensor_from_texture(texture, view, width, height, norm)?
                .into_tensor()
                .into_tvalue()
        };
        self.run_with_src_tensor(src)
    }

    /// Run segmentation directly on an RGBA8 CPU image resized to `(model_w, model_h)`
    /// using `tract_wgpu::tensor_from_rgba8_normalized`, write the mask into `self.mask_texture`
    /// on the GPU, and flush `tract-wgpu`'s queue so subsequent compositor passes see it.
    pub fn infer_rgba_to_mask(&mut self, rgba: &[u8], width: u32, height: u32) -> Result<()> {
        anyhow::ensure!(
            width > 0 && height > 0,
            "invalid RGBA dimensions: {width}x{height}"
        );
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|px| px.checked_mul(4))
            .ok_or_else(|| anyhow::anyhow!("RGBA dimensions overflow: {width}x{height}"))?;
        anyhow::ensure!(
            rgba.len() == expected,
            "RGBA buffer length mismatch for {width}x{height}: expected {expected} bytes, got {}",
            rgba.len()
        );
        let src_tensor = if width == self.model_w && height == self.model_h && !self.input_f16 {
            let norm = Normalization { mean: self.model_def.mean, std: self.model_def.std };
            tensor_from_rgba8_normalized(width, height, rgba, norm)?
                .into_tensor()
                .into_tvalue()
        } else {
            self.pack_rgba_normalized(rgba, width, height)?
        };
        self.run_with_src_tensor(src_tensor)
    }

    fn run_with_src_tensor(&mut self, mut src_tensor: TValue) -> Result<()> {
        // Ensure recurrent models match input order [src, r1i, r2i, r3i, r4i].
        let mut inputs: TVec<TValue> = TVec::new();
        inputs.push(std::mem::replace(&mut src_tensor, Tensor::default().into_tvalue()));
        inputs.extend(self.recurrent.iter().cloned());

        let outputs = self.state.run(inputs).context("tract-wgpu inference run")?;

        if self.rvm_ratio.is_some() && outputs.len() >= 6 {
            self.recurrent.clear();
            for i in 2..6 {
                self.recurrent.push(outputs[i].clone());
            }
        }

        let alpha = &outputs[self.alpha_index];
        if let Some(dev) = alpha.as_device_tensor() {
            tensor_to_texture(dev, &self.mask_texture, self.model_w, self.model_h)?;
            tract_wgpu::with_wgpu_queue(|q| q.flush())?;
        } else {
            // If tract-wgpu returned a host tensor (e.g. CPU fallback), upload into mask_texture.
            let cast = alpha.cast_to::<f32>()?;
            let sl = cast.try_as_plain_ram()?.as_slice::<f32>()?;
            let mut rgba_mask = vec![0u8; (self.model_w * self.model_h * 4) as usize];
            for (i, &v) in sl.iter().take((self.model_w * self.model_h) as usize).enumerate() {
                let b = (v.clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba_mask[i * 4] = b;
                rgba_mask[i * 4 + 1] = b;
                rgba_mask[i * 4 + 2] = b;
                rgba_mask[i * 4 + 3] = 255;
            }
            self.ctx.queue().write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &self.mask_texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                &rgba_mask,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(self.model_w * 4),
                    rows_per_image: Some(self.model_h),
                },
                wgpu::Extent3d {
                    width: self.model_w,
                    height: self.model_h,
                    depth_or_array_layers: 1,
                },
            );
        }

        let _ = &self.runnable;
        Ok(())
    }

    fn pack_rgba_normalized(&mut self, rgba: &[u8], src_w: u32, src_h: u32) -> Result<TValue> {
        let mw = self.model_w as usize;
        let mh = self.model_h as usize;
        let plane = mw * mh;
        let mean = self.model_def.mean;
        let inv_std = [
            1.0 / self.model_def.std[0].max(1e-6),
            1.0 / self.model_def.std[1].max(1e-6),
            1.0 / self.model_def.std[2].max(1e-6),
        ];

        for dy in 0..mh {
            let sy = ((dy as f32 + 0.5) * src_h as f32 / mh as f32) as usize;
            let sy = sy.min(src_h.saturating_sub(1) as usize);
            for dx in 0..mw {
                let sx = ((dx as f32 + 0.5) * src_w as f32 / mw as f32) as usize;
                let sx = sx.min(src_w.saturating_sub(1) as usize);
                let si = (sy * src_w as usize + sx) * 4;
                let di = dy * mw + dx;
                self.nchw_buf[di] = (rgba[si] as f32 / 255.0 - mean[0]) * inv_std[0];
                self.nchw_buf[plane + di] = (rgba[si + 1] as f32 / 255.0 - mean[1]) * inv_std[1];
                self.nchw_buf[2 * plane + di] =
                    (rgba[si + 2] as f32 / 255.0 - mean[2]) * inv_std[2];
            }
        }

        let t = Tensor::from_shape(&[1, 3, mh, mw], &self.nchw_buf)?;
        if self.input_f16 {
            Ok(t.cast_to::<tract_data::half::f16>()?.into_owned().into_tvalue())
        } else {
            Ok(t.into_tvalue())
        }
    }
}

fn detect_backend_label() -> String {
    if cfg!(target_os = "macos") || cfg!(target_os = "ios") {
        "wgpu/Metal".to_string()
    } else if cfg!(target_os = "windows") {
        "wgpu/DX12".to_string()
    } else {
        "wgpu/Vulkan".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rvm_ratio_and_format_match_web() {
        assert!((auto_rvm_ratio(320, 180) - 1.0).abs() < 1e-6);
        assert!((auto_rvm_ratio(640, 360) - 0.8).abs() < 1e-6);
        assert!((auto_rvm_ratio(1280, 720) - 0.4).abs() < 1e-6);
        assert_eq!(format_r(auto_rvm_ratio(320, 180)), "1.0");
        assert_eq!(format_r(auto_rvm_ratio(640, 360)), "0.8");
        assert_eq!(format_r(auto_rvm_ratio(1280, 720)), "0.4");
        assert_eq!(format_r(auto_rvm_ratio(960, 540)), "0.533");
        assert_eq!(format_r(auto_rvm_ratio(1920, 1080)), "0.267");
        assert_eq!(format_r(0.25), "0.25");
        assert_eq!(format_r(0.3125), "0.313");

        assert!((rvm_scale(1280, 720, None).unwrap() - 0.4).abs() < 1e-6);
        assert!((rvm_scale(1280, 720, Some(0.25)).unwrap() - 0.25).abs() < 1e-6);
        assert!((rvm_scale(1920, 1080, Some(1.0)).unwrap() - 1.0).abs() < 1e-6);
        assert!(rvm_scale(1280, 720, Some(0.0)).is_err());
        assert!(rvm_scale(1280, 720, Some(1.5)).is_err());
        assert!(rvm_scale(1280, 720, Some(f32::NAN)).is_err());
    }
}
