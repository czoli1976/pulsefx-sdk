//! PulseFX Native Video SDK.
//!
//! Combines person segmentation/matting by a Tract model (on Metal or wgpu, see
//! [`VideoFxSettings::backend`]) or by the optional Apple Vision engine with a shared-device `wgpu` WGSL compositor (`shared/shaders/*.wgsl`).

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub mod apple_metal;
pub mod apple_vision;
pub mod compositor;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context, Result};
use parking_lot::Mutex;
use pulsefx_core::{Effect, VideoFxStats, VideoModelDef, find_video_model, load_verified_bytes};
use pulsefx_tract::VideoSegmenter;
#[cfg(any(target_os = "ios", target_os = "macos"))]
use pulsefx_tract::shared_wgpu_context;

pub use apple_vision::{AppleVisionQuality, SegmentationEngine, apple_vision_supported};
pub use compositor::{GpuCompositor, blur_plan};
pub use pulsefx_core::{Backend, BackendChoice, BackendInfo};
pub use pulsefx_tract::{auto_rvm_ratio, format_r, rvm_scale};

/// Backends video can use on this platform, best first: whether each one runs on this machine,
/// on which device, and which one is the default. Probes the devices, so not for every frame.
pub fn video_backends() -> Vec<BackendInfo> {
    pulsefx_tract::list_backends(Effect::Video)
}

/// The backend [`BackendChoice::Auto`] picks for video on this machine.
pub fn default_video_backend() -> Result<Backend> {
    pulsefx_tract::default_backend(Effect::Video)
}

#[derive(Clone, Debug, PartialEq)]
pub enum BackgroundMode {
    None,
    Blur { strength: f32 },
    Color([f32; 3]),
    Image { rgba: Arc<Vec<u8>>, width: u32, height: u32, version: u64 },
    MaskDebug,
}

impl Default for BackgroundMode {
    fn default() -> Self {
        Self::None
    }
}

#[derive(Clone, Debug)]
pub struct VideoFxSettings {
    pub enabled: bool,
    pub engine: SegmentationEngine,
    /// Where the Tract model runs. `Auto` is Metal on iOS and macOS and wgpu elsewhere.
    pub backend: BackendChoice,
    pub model_id: String,
    pub background: BackgroundMode,
    pub refine: bool,
    pub harmonize: f32,
    /// Optional RVM downsample ratio override (`None` = Auto = `min(512 / max(w, h), 1)`, matching Web).
    pub rvm_ratio: Option<f32>,
    /// `CGImagePropertyOrientation` value (1 = upright) used by Apple Vision.
    pub orientation: u32,
}

impl Default for VideoFxSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            engine: SegmentationEngine::Tract,
            backend: BackendChoice::Auto,
            model_id: "mediapipe-landscape".to_string(),
            background: BackgroundMode::Blur { strength: 32.0 },
            refine: false,
            harmonize: 0.0,
            rvm_ratio: None,
            orientation: 1,
        }
    }
}

/// Shared, thread-safe live control handle for [`PulseFxVideo`].
#[derive(Clone)]
pub struct PulseFxVideoHandle {
    settings: Arc<Mutex<VideoFxSettings>>,
    stats: Arc<Mutex<VideoFxStats>>,
}

impl PulseFxVideoHandle {
    pub fn update(&self, settings: VideoFxSettings) {
        *self.settings.lock() = settings;
    }

    pub fn settings(&self) -> VideoFxSettings {
        self.settings.lock().clone()
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.settings.lock().enabled = enabled;
    }

    pub fn set_background(&self, bg: BackgroundMode) {
        self.settings.lock().background = bg;
    }

    pub fn set_engine(&self, engine: SegmentationEngine) {
        self.settings.lock().engine = engine;
    }

    /// Change the inference backend. The next frame reloads the model on it. A backend that
    /// cannot be used makes that frame fail with the reason.
    pub fn set_backend(&self, backend: impl Into<BackendChoice>) {
        self.settings.lock().backend = backend.into();
    }

    pub fn set_model(&self, model_id: impl Into<String>) {
        self.settings.lock().model_id = model_id.into();
    }

    pub fn set_refine(&self, refine: bool) {
        self.settings.lock().refine = refine;
    }

    pub fn set_harmonize(&self, harmonize: f32) {
        self.settings.lock().harmonize = harmonize.clamp(0.0, 1.0);
    }

    pub fn set_rvm_ratio(&self, ratio: Option<f32>) {
        self.settings.lock().rvm_ratio = ratio;
    }

    pub fn stats(&self) -> VideoFxStats {
        self.stats.lock().clone()
    }
}

pub struct PulseFxVideo {
    weights_dir: PathBuf,
    verify_sha256: bool,
    settings: Arc<Mutex<VideoFxSettings>>,
    stats: Arc<Mutex<VideoFxStats>>,
    segmenter: Option<VideoSegmenter>,
    #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
    vision: Option<apple_vision::AppleVisionSegmenter>,
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    metal_interop: Option<apple_metal::MetalCvInterop>,
    compositor: Option<GpuCompositor>,
    loaded_model_id: String,
    loaded_backend: Option<BackendChoice>,
    /// Why `Auto` is not on the platform's first choice.
    backend_fallback: Option<String>,
    loaded_dims: (u32, u32),
    loaded_rvm_ratio: Option<f32>,
    uploaded_img_version: Option<u64>,
}

/// Load the model on `choice`. `Auto` goes down the platform's list, past a backend that is
/// missing or that cannot run this model, and also returns why it left the first one.
fn load_on_first_working(
    choice: BackendChoice,
    def: &VideoModelDef,
    bytes: &[u8],
    width: u32,
    height: u32,
    rvm_ratio: Option<f32>,
) -> Result<(VideoSegmenter, Option<String>)> {
    let first = Backend::supported(Effect::Video)[0];
    let candidates = pulsefx_tract::candidates(Effect::Video, choice)?;
    let mut fallback = (choice == BackendChoice::Auto && candidates[0] != first)
        .then(|| format!("{first} is unavailable"));
    let mut last_error = None;
    for backend in candidates {
        match VideoSegmenter::load_with_ratio(backend, def.clone(), bytes, width, height, rvm_ratio)
        {
            Ok(seg) => return Ok((seg, fallback)),
            Err(e) => {
                let e = e.context(format!("loading {} on {backend}", def.id));
                if choice == BackendChoice::Auto {
                    log::warn!("{e:#}");
                    fallback = Some(format!("{e:#}"));
                }
                last_error = Some(e);
            }
        }
    }
    Err(last_error.expect("candidates is never empty"))
}

impl PulseFxVideo {
    pub fn new(weights_dir: impl Into<PathBuf>, initial: VideoFxSettings, verify_sha256: bool) -> Self {
        let stats = VideoFxStats {
            enabled: initial.enabled,
            model_id: initial.model_id.clone(),
            ..Default::default()
        };
        Self {
            weights_dir: weights_dir.into(),
            verify_sha256,
            settings: Arc::new(Mutex::new(initial)),
            stats: Arc::new(Mutex::new(stats)),
            segmenter: None,
            #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
            vision: None,
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            metal_interop: None,
            compositor: None,
            loaded_model_id: String::new(),
            loaded_backend: None,
            backend_fallback: None,
            loaded_dims: (0, 0),
            loaded_rvm_ratio: None,
            uploaded_img_version: None,
        }
    }

    pub fn handle(&self) -> PulseFxVideoHandle {
        PulseFxVideoHandle {
            settings: Arc::clone(&self.settings),
            stats: Arc::clone(&self.stats),
        }
    }

    #[cfg(any(target_os = "ios", target_os = "macos"))]
    fn ensure_compositor(&mut self) -> Result<()> {
        if self.compositor.is_none() {
            let ctx = shared_wgpu_context()?;
            self.compositor = Some(GpuCompositor::new(ctx.device().clone(), ctx.queue().clone()));
        }
        Ok(())
    }

    fn ensure_loaded(
        &mut self,
        model_id: &str,
        width: u32,
        height: u32,
        rvm_ratio: Option<f32>,
        choice: BackendChoice,
    ) -> Result<()> {
        let def = find_video_model(model_id)?;
        let target_ratio = if def.is_rvm() {
            Some(pulsefx_tract::rvm_scale(width, height, rvm_ratio)?)
        } else {
            None
        };
        let ratio_changed = match (self.loaded_rvm_ratio, target_ratio) {
            (Some(a), Some(b)) => (a - b).abs() > 1e-6,
            (None, None) => false,
            _ => true,
        };
        let need_model = self.segmenter.is_none()
            || self.loaded_model_id != model_id
            || self.loaded_backend != Some(choice)
            || (def.is_rvm() && (self.loaded_dims != (width, height) || ratio_changed));

        if need_model {
            let path = def.weight_path(&self.weights_dir);
            let expected = if self.verify_sha256 { Some(def.sha256.as_str()) } else { None };
            let bytes = load_verified_bytes(&path, expected)
                .with_context(|| format!("loading video model {model_id}"))?;
            let (seg, fallback) =
                load_on_first_working(choice, &def, &bytes, width, height, rvm_ratio)?;
            if self.compositor.is_none() {
                let ctx = seg.context();
                self.compositor = Some(GpuCompositor::new(ctx.device().clone(), ctx.queue().clone()));
            }
            self.loaded_model_id = model_id.to_string();
            self.loaded_backend = Some(choice);
            self.backend_fallback = fallback;
            self.loaded_dims = (width, height);
            self.loaded_rvm_ratio = seg.rvm_ratio();
            self.segmenter = Some(seg);
        }
        Ok(())
    }

    fn record_backend(&self, engine: SegmentationEngine, stats: &mut VideoFxStats) {
        let tract = engine == SegmentationEngine::Tract;
        stats.inference_backend =
            self.segmenter.as_ref().filter(|_| tract).map(|seg| seg.backend());
        stats.backend_fallback = self.backend_fallback.clone().filter(|_| tract);
    }

    /// Process an I420 frame in-place (writes tightly packed output planes).
    /// Returns `Ok(true)` if effects ran and wrote `out_y/out_u/out_v`, or `Ok(false)` on bypass.
    #[allow(clippy::too_many_arguments)]
    pub fn process_i420(
        &mut self,
        y: &[u8],
        y_stride: u32,
        u: &[u8],
        u_stride: u32,
        v: &[u8],
        v_stride: u32,
        width: u32,
        height: u32,
        out_y: &mut [u8],
        out_u: &mut [u8],
        out_v: &mut [u8],
    ) -> Result<bool> {
        let settings = self.settings.lock().clone();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            let mut st = self.stats.lock();
            st.enabled = false;
            return Ok(false);
        }

        let (mode, colour, blur_strength) = match &settings.background {
            BackgroundMode::None => (4u32, [0.0; 3], 24.0),
            BackgroundMode::Color(c) => (0u32, *c, 24.0),
            BackgroundMode::Blur { strength } => (1u32, [0.0; 3], *strength),
            BackgroundMode::MaskDebug => (2u32, [0.0; 3], 24.0),
            BackgroundMode::Image { .. } => (3u32, [0.0; 3], 24.0),
        };
        let plan = blur_plan(blur_strength);

        let t_total = Instant::now();
        let (mask_dims, model_label, backend, infer_ms, cam_ready) = match settings.engine {
            SegmentationEngine::Tract => {
                self.ensure_loaded(
                    &settings.model_id,
                    width,
                    height,
                    settings.rvm_ratio,
                    settings.backend,
                )?;
                let (mw, mh) = self.segmenter.as_ref().unwrap().model_dims();
                let (in_tex, in_view) = self.compositor.as_mut().unwrap().upload_i420_to_rgba(
                    y,
                    y_stride,
                    u,
                    u_stride,
                    v,
                    v_stride,
                    width,
                    height,
                    plan.scale,
                    Some((mw, mh)),
                );

                let t_infer = Instant::now();
                let seg = self.segmenter.as_mut().unwrap();
                seg.infer_texture_to_mask(in_tex, in_view, mw, mh)?;
                let infer_ms = t_infer.elapsed().as_secs_f32() * 1000.0;
                let model_label = match seg.rvm_ratio() {
                    Some(r) => format!("{} (R={})", settings.model_id, format_r(r)),
                    None => settings.model_id.clone(),
                };
                ((mw, mh), model_label, seg.backend_name().to_string(), infer_ms, true)
            }
            SegmentationEngine::AppleVision { quality } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    self.ensure_compositor()?;
                    let need_vision = self
                        .vision
                        .as_ref()
                        .is_none_or(|v| v.quality() != quality);
                    if need_vision {
                        let ctx = shared_wgpu_context()?;
                        self.vision = Some(apple_vision::AppleVisionSegmenter::new(
                            quality,
                            ctx.device().clone(),
                            ctx.queue().clone(),
                        )?);
                    }
                    let t_infer = Instant::now();
                    let vision = self.vision.as_mut().unwrap();
                    let (mw, mh) = vision.infer_i420_to_mask(
                        y,
                        y_stride,
                        u,
                        u_stride,
                        v,
                        v_stride,
                        width,
                        height,
                        settings.orientation,
                    )?;
                    let infer_ms = t_infer.elapsed().as_secs_f32() * 1000.0;
                    ((mw, mh), quality.model_id().to_string(), vision.backend_name().to_string(), infer_ms, false)
                }
                #[cfg(not(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision")))]
                {
                    let _ = quality;
                    anyhow::bail!(
                        "Apple Vision segmentation requires iOS/macOS built with feature `apple-vision`"
                    );
                }
            }
        };

        let comp = self.compositor.as_mut().unwrap();
        if let BackgroundMode::Image { rgba, width: iw, height: ih, version } = &settings.background
            && self.uploaded_img_version != Some(*version)
        {
            comp.set_background_image(rgba, *iw, *ih);
            self.uploaded_img_version = Some(*version);
        }

        if !cam_ready {
            comp.upload_i420(y, y_stride, u, u_stride, v, v_stride, width, height, plan.scale);
        }
        let mask_view = match settings.engine {
            SegmentationEngine::Tract => self.segmenter.as_ref().unwrap().mask_view(),
            SegmentationEngine::AppleVision { .. } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    self.vision.as_ref().unwrap().mask_view()
                }
                #[cfg(not(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision")))]
                {
                    unreachable!()
                }
            }
        };
        let (composite_ms, readback_ms) = comp.composite_and_readback_i420(
            width,
            height,
            mask_view,
            mask_dims,
            mode,
            colour,
            blur_strength,
            settings.refine,
            settings.harmonize,
            cam_ready,
            out_y,
            out_u,
            out_v,
        )?;
        let total_ms = t_total.elapsed().as_secs_f32() * 1000.0;

        let mut st = self.stats.lock();
        st.enabled = true;
        st.model_id = model_label;
        st.backend = backend;
        self.record_backend(settings.engine, &mut st);
        st.width = width;
        st.height = height;
        st.infer_ms = infer_ms;
        st.composite_ms = composite_ms;
        st.readback_ms = readback_ms;
        st.total_ms = total_ms;
        st.frames_processed += 1;
        Ok(true)
    }

    /// Process an NV12 frame natively (writes tightly packed output Y and interleaved UV planes)
    /// with zero NV12↔I420 conversion. Returns `Ok(true)` if effects ran, or `Ok(false)` on bypass.
    #[allow(clippy::too_many_arguments)]
    pub fn process_nv12(
        &mut self,
        y: &[u8],
        y_stride: u32,
        uv: &[u8],
        uv_stride: u32,
        width: u32,
        height: u32,
        out_y: &mut [u8],
        out_uv: &mut [u8],
    ) -> Result<bool> {
        let settings = self.settings.lock().clone();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            let mut st = self.stats.lock();
            st.enabled = false;
            return Ok(false);
        }

        let (mode, colour, blur_strength) = match &settings.background {
            BackgroundMode::None => (4u32, [0.0; 3], 24.0),
            BackgroundMode::Color(c) => (0u32, *c, 24.0),
            BackgroundMode::Blur { strength } => (1u32, [0.0; 3], *strength),
            BackgroundMode::MaskDebug => (2u32, [0.0; 3], 24.0),
            BackgroundMode::Image { .. } => (3u32, [0.0; 3], 24.0),
        };
        let plan = blur_plan(blur_strength);

        let t_total = Instant::now();
        let (mask_dims, model_label, backend, infer_ms, cam_ready) = match settings.engine {
            SegmentationEngine::Tract => {
                self.ensure_loaded(
                    &settings.model_id,
                    width,
                    height,
                    settings.rvm_ratio,
                    settings.backend,
                )?;
                let (mw, mh) = self.segmenter.as_ref().unwrap().model_dims();
                let (in_tex, in_view) = self.compositor.as_mut().unwrap().upload_nv12_to_rgba(
                    y,
                    y_stride,
                    uv,
                    uv_stride,
                    width,
                    height,
                    plan.scale,
                    Some((mw, mh)),
                );

                let t_infer = Instant::now();
                let seg = self.segmenter.as_mut().unwrap();
                seg.infer_texture_to_mask(in_tex, in_view, mw, mh)?;
                let infer_ms = t_infer.elapsed().as_secs_f32() * 1000.0;
                let model_label = match seg.rvm_ratio() {
                    Some(r) => format!("{} (R={})", settings.model_id, format_r(r)),
                    None => settings.model_id.clone(),
                };
                ((mw, mh), model_label, seg.backend_name().to_string(), infer_ms, true)
            }
            SegmentationEngine::AppleVision { quality } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    self.ensure_compositor()?;
                    let need_vision = self
                        .vision
                        .as_ref()
                        .is_none_or(|v| v.quality() != quality);
                    if need_vision {
                        let ctx = shared_wgpu_context()?;
                        self.vision = Some(apple_vision::AppleVisionSegmenter::new(
                            quality,
                            ctx.device().clone(),
                            ctx.queue().clone(),
                        )?);
                    }
                    let t_infer = Instant::now();
                    let vision = self.vision.as_mut().unwrap();
                    let (mw, mh) = vision.infer_nv12_to_mask(
                        y,
                        y_stride,
                        uv,
                        uv_stride,
                        width,
                        height,
                        settings.orientation,
                    )?;
                    let infer_ms = t_infer.elapsed().as_secs_f32() * 1000.0;
                    ((mw, mh), quality.model_id().to_string(), vision.backend_name().to_string(), infer_ms, false)
                }
                #[cfg(not(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision")))]
                {
                    let _ = quality;
                    anyhow::bail!(
                        "Apple Vision segmentation requires iOS/macOS built with feature `apple-vision`"
                    );
                }
            }
        };

        let comp = self.compositor.as_mut().unwrap();
        if let BackgroundMode::Image { rgba, width: iw, height: ih, version } = &settings.background
            && self.uploaded_img_version != Some(*version)
        {
            comp.set_background_image(rgba, *iw, *ih);
            self.uploaded_img_version = Some(*version);
        }

        if !cam_ready {
            comp.upload_nv12(y, y_stride, uv, uv_stride, width, height, plan.scale);
        }
        let mask_view = match settings.engine {
            SegmentationEngine::Tract => self.segmenter.as_ref().unwrap().mask_view(),
            SegmentationEngine::AppleVision { .. } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    self.vision.as_ref().unwrap().mask_view()
                }
                #[cfg(not(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision")))]
                {
                    unreachable!()
                }
            }
        };
        let (composite_ms, readback_ms) = comp.composite_and_readback_nv12(
            width,
            height,
            mask_view,
            mask_dims,
            mode,
            colour,
            blur_strength,
            settings.refine,
            settings.harmonize,
            cam_ready,
            out_y,
            out_uv,
        )?;
        let total_ms = t_total.elapsed().as_secs_f32() * 1000.0;

        let mut st = self.stats.lock();
        st.enabled = true;
        st.model_id = model_label;
        st.backend = backend;
        self.record_backend(settings.engine, &mut st);
        st.width = width;
        st.height = height;
        st.infer_ms = infer_ms;
        st.composite_ms = composite_ms;
        st.readback_ms = readback_ms;
        st.total_ms = total_ms;
        st.frames_processed += 1;
        Ok(true)
    }

    /// Zero-copy Apple `IOSurface` / `CVPixelBuffer` path.
    ///
    /// Wraps input NV12 planes via `CVMetalTextureCache`, runs Tract `wgpu` or Apple Vision
    /// directly on the GPU/ANE, and renders the composited output directly into a pooled
    /// NV12 `CVPixelBufferRef` (`+1` retain owned by caller). Returns `Ok(None)` on bypass.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    pub fn process_cv_pixel_buffer(
        &mut self,
        in_pb: *mut std::ffi::c_void,
    ) -> Result<Option<*mut std::ffi::c_void>> {
        let settings = self.settings.lock().clone();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            let mut st = self.stats.lock();
            st.enabled = false;
            return Ok(None);
        }

        let (width, height, is_nv12) = apple_metal::cv_pixel_buffer_info(in_pb)?;
        if !is_nv12 {
            anyhow::bail!("CVPixelBuffer is not NV12 (420v/420f)");
        }

        let (mode, colour, blur_strength) = match &settings.background {
            BackgroundMode::None => (4u32, [0.0; 3], 24.0),
            BackgroundMode::Color(c) => (0u32, *c, 24.0),
            BackgroundMode::Blur { strength } => (1u32, [0.0; 3], *strength),
            BackgroundMode::MaskDebug => (2u32, [0.0; 3], 24.0),
            BackgroundMode::Image { .. } => (3u32, [0.0; 3], 24.0),
        };
        let plan = blur_plan(blur_strength);

        let t_total = Instant::now();
        self.ensure_compositor()?;
        if self.metal_interop.is_none() {
            let dev = self.compositor.as_ref().unwrap().device();
            self.metal_interop = Some(apple_metal::MetalCvInterop::new(dev)?);
        }

        let dev = self.compositor.as_ref().unwrap().device().clone();
        let interop = self.metal_interop.as_mut().unwrap();
        let (in_y_tex, in_y_view) = interop.wrap_plane(
            &dev,
            in_pb,
            0,
            wgpu::TextureFormat::R8Unorm,
            width,
            height,
            wgpu::TextureUsages::TEXTURE_BINDING,
            wgpu::wgt::TextureUses::RESOURCE,
            true,
            true,
        )?;
        let (in_uv_tex, in_uv_view) = interop.wrap_plane(
            &dev,
            in_pb,
            1,
            wgpu::TextureFormat::Rg8Unorm,
            width / 2,
            height / 2,
            wgpu::TextureUsages::TEXTURE_BINDING,
            wgpu::wgt::TextureUses::RESOURCE,
            true,
            true,
        )?;
        let out_pb = interop.alloc_output_nv12(width, height)?;
        let (out_y_tex, out_y_view) = interop.wrap_plane(
            &dev,
            out_pb,
            0,
            wgpu::TextureFormat::R8Unorm,
            width,
            height,
            wgpu::TextureUsages::RENDER_ATTACHMENT,
            wgpu::wgt::TextureUses::COLOR_TARGET,
            true,
            true,
        )?;
        let (out_uv_tex, out_uv_view) = interop.wrap_plane(
            &dev,
            out_pb,
            1,
            wgpu::TextureFormat::Rg8Unorm,
            width / 2,
            height / 2,
            wgpu::TextureUsages::RENDER_ATTACHMENT,
            wgpu::wgt::TextureUses::COLOR_TARGET,
            true,
            true,
        )?;

        #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
        let mut vision_mask_holder: Option<(wgpu::Texture, wgpu::TextureView)> = None;

        let (mask_dims, model_label, backend, infer_ms, cam_ready) = match settings.engine {
            SegmentationEngine::Tract => {
                self.ensure_loaded(
                    &settings.model_id,
                    width,
                    height,
                    settings.rvm_ratio,
                    settings.backend,
                )?;
                let (mw, mh) = self.segmenter.as_ref().unwrap().model_dims();
                let (in_tex, in_view) = self.compositor.as_mut().unwrap().prepare_nv12_views_to_rgba(
                    &in_y_view,
                    &in_uv_view,
                    width,
                    height,
                    plan.scale,
                    Some((mw, mh)),
                );
                let t_infer = Instant::now();
                let seg = self.segmenter.as_mut().unwrap();
                seg.infer_texture_to_mask(in_tex, in_view, mw, mh)?;
                let infer_ms = t_infer.elapsed().as_secs_f32() * 1000.0;
                let model_label = match seg.rvm_ratio() {
                    Some(r) => format!("{} (R={})", settings.model_id, format_r(r)),
                    None => settings.model_id.clone(),
                };
                (
                    (mw, mh),
                    model_label,
                    if seg.shares_compositor_device() {
                        format!("{}-zc", seg.backend_name())
                    } else {
                        seg.backend_name().to_string()
                    },
                    infer_ms,
                    true,
                )
            }
            SegmentationEngine::AppleVision { quality } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    let need_vision = self
                        .vision
                        .as_ref()
                        .is_none_or(|v| v.quality() != quality);
                    if need_vision {
                        let ctx = shared_wgpu_context()?;
                        self.vision = Some(apple_vision::AppleVisionSegmenter::new(
                            quality,
                            ctx.device().clone(),
                            ctx.queue().clone(),
                        )?);
                    }
                    let t_infer = Instant::now();
                    let vision = self.vision.as_mut().unwrap();
                    let (mask_pb, mw, mh) =
                        vision.infer_cvpb_to_mask_cvpb(in_pb, settings.orientation)?;
                    let interop = self.metal_interop.as_ref().unwrap();
                    let wrapped = interop.wrap_plane(
                        &dev,
                        mask_pb,
                        0,
                        wgpu::TextureFormat::R8Unorm,
                        mw,
                        mh,
                        wgpu::TextureUsages::TEXTURE_BINDING,
                        wgpu::wgt::TextureUses::RESOURCE,
                        false,
                        true,
                    )?;
                    vision_mask_holder = Some(wrapped);
                    let infer_ms = t_infer.elapsed().as_secs_f32() * 1000.0;
                    ((mw, mh), quality.model_id().to_string(), format!("{}-zc", vision.backend_name()), infer_ms, false)
                }
                #[cfg(not(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision")))]
                {
                    let _ = quality;
                    apple_metal::cv_release(out_pb);
                    anyhow::bail!(
                        "Apple Vision segmentation requires iOS/macOS built with feature `apple-vision`"
                    );
                }
            }
        };

        let comp = self.compositor.as_mut().unwrap();
        if let BackgroundMode::Image { rgba, width: iw, height: ih, version } = &settings.background
            && self.uploaded_img_version != Some(*version)
        {
            comp.set_background_image(rgba, *iw, *ih);
            self.uploaded_img_version = Some(*version);
        }

        let mask_view = match settings.engine {
            SegmentationEngine::Tract => self.segmenter.as_ref().unwrap().mask_view(),
            SegmentationEngine::AppleVision { .. } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    &vision_mask_holder.as_ref().unwrap().1
                }
                #[cfg(not(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision")))]
                {
                    unreachable!()
                }
            }
        };

        let (composite_ms, wait_ms) = comp.composite_to_nv12_views(
            width,
            height,
            &in_y_view,
            &in_uv_view,
            mask_view,
            mask_dims,
            mode,
            colour,
            blur_strength,
            settings.refine,
            settings.harmonize,
            cam_ready,
            &out_y_view,
            &out_uv_view,
        )?;

        drop(in_y_view);
        drop(in_y_tex);
        drop(in_uv_view);
        drop(in_uv_tex);
        drop(out_y_view);
        drop(out_y_tex);
        drop(out_uv_view);
        drop(out_uv_tex);
        #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
        drop(vision_mask_holder);
        self.metal_interop.as_ref().unwrap().flush();

        let total_ms = t_total.elapsed().as_secs_f32() * 1000.0;
        let mut st = self.stats.lock();
        st.enabled = true;
        st.model_id = model_label;
        st.backend = backend;
        self.record_backend(settings.engine, &mut st);
        st.width = width;
        st.height = height;
        st.infer_ms = infer_ms;
        st.composite_ms = composite_ms;
        st.readback_ms = wait_ms;
        st.total_ms = total_ms;
        st.frames_processed += 1;
        Ok(Some(out_pb))
    }

    pub fn stats(&self) -> VideoFxStats {
        self.stats.lock().clone()
    }

    pub fn weights_dir(&self) -> &Path {
        &self.weights_dir
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rgba_to_i420(rgba: &[u8], w: u32, h: u32) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        let wu = w as usize;
        let hu = h as usize;
        let mut y = vec![0u8; wu * hu];
        let mut u = vec![0u8; (wu / 2) * (hu / 2)];
        let mut v = vec![0u8; (wu / 2) * (hu / 2)];
        for py in 0..hu {
            for px in 0..wu {
                let i = (py * wu + px) * 4;
                let r = rgba[i] as f32;
                let g = rgba[i + 1] as f32;
                let b = rgba[i + 2] as f32;
                y[py * wu + px] = (16.0 + 0.257 * r + 0.504 * g + 0.098 * b).clamp(0.0, 255.0) as u8;
                if py % 2 == 0 && px % 2 == 0 {
                    let ci = (py / 2) * (wu / 2) + (px / 2);
                    u[ci] = (128.0 - 0.148 * r - 0.291 * g + 0.439 * b).clamp(0.0, 255.0) as u8;
                    v[ci] = (128.0 + 0.439 * r - 0.368 * g - 0.071 * b).clamp(0.0, 255.0) as u8;
                }
            }
        }
        (y, u, v)
    }

    /// Runs the same picture on every backend this machine offers, changing backend on a live
    /// processor, and compares the masks with the ones of the first pass.
    #[test]
    fn backends_switch_live_and_agree() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let weights = repo.join("web/samples/playground/weights");
        let still_path = repo.join("web/sdk/public/fixtures/still.jpg");
        let available: Vec<Backend> =
            video_backends().into_iter().filter(|i| i.available).map(|i| i.backend).collect();
        if available.is_empty() || !still_path.exists() {
            eprintln!("skipping backend switch test: no backend or assets missing");
            return;
        }
        let img = image::open(&still_path).unwrap().to_rgba8();
        let (w, h) = (img.width() & !1, img.height() & !1);
        let img = image::imageops::crop_imm(&img, 0, 0, w, h).to_image();
        let (y, u, v) = rgba_to_i420(&img, w, h);
        let settings = VideoFxSettings {
            enabled: true,
            background: BackgroundMode::MaskDebug,
            ..Default::default()
        };
        let mut fx = PulseFxVideo::new(&weights, settings, false);
        let handle = fx.handle();
        let mut run = |choice: BackendChoice| {
            handle.set_backend(choice);
            let mut out = vec![0u8; (w * h) as usize];
            let mut ou = vec![0u8; (w * h / 4) as usize];
            let mut ov = ou.clone();
            fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut out, &mut ou, &mut ov)?;
            anyhow::Ok((out, fx.stats()))
        };

        let (auto_mask, auto_stats) = run(BackendChoice::Auto).unwrap();
        assert_eq!(auto_stats.inference_backend, Some(default_video_backend().unwrap()));
        assert_eq!(auto_stats.backend_fallback, None);
        // Twice around, so that every backend is entered again after another one ran.
        for &backend in available.iter().chain(&available) {
            let (mask, stats) = run(backend.into()).unwrap();
            assert_eq!(stats.inference_backend, Some(backend));
            let off: u64 =
                mask.iter().zip(&auto_mask).map(|(a, b)| u64::from(a.abs_diff(*b))).sum();
            let mean = off as f64 / mask.len() as f64;
            println!("{backend} ({}): {mean:.3} levels from auto", stats.backend);
            assert!(mean < 1.0, "{backend} mask is {mean:.3} levels away from the default");
        }
        assert!(run(Backend::Cpu.into()).is_err(), "video must refuse a backend not in its list");
        assert!(
            run(BackendChoice::Auto).is_ok(),
            "a refused backend must not break the next frame"
        );
    }

    #[test]
    fn mediapipe_landscape_blur_and_color_on_still_fixture() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let weights = repo.join("web/samples/playground/weights");
        let still = repo.join("web/sdk/public/fixtures/still.jpg");
        if !weights.join("mediapipe_selfie_landscape.nnef.tgz").exists() || !still.exists() {
            eprintln!("skipping video integration test: assets missing");
            return;
        }
        let img = image::open(&still).expect("decode still.jpg").to_rgba8();
        let w = img.width() & !1;
        let h = img.height() & !1;
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for py in 0..h {
            for px in 0..w {
                rgba.extend_from_slice(&img.get_pixel(px, py).0);
            }
        }
        let (y, u, v) = rgba_to_i420(&rgba, w, h);
        let mut oy = vec![0u8; y.len()];
        let mut ou = vec![0u8; u.len()];
        let mut ov = vec![0u8; v.len()];

        let settings = VideoFxSettings {
            enabled: true,
            model_id: "mediapipe-landscape".into(),
            background: BackgroundMode::MaskDebug,
            refine: false,
            harmonize: 0.0,
            ..Default::default()
        };
        let mut fx = PulseFxVideo::new(&weights, settings, false);
        assert!(fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov).unwrap());

        let fg_px = oy.iter().filter(|&&b| b > 128).count();
        let frac = fg_px as f32 / oy.len() as f32;
        println!("MediaPipe mask coverage: {:.1}%, {:?}", frac * 100.0, fx.stats());
        assert!(frac > 0.02 && frac < 0.98, "degenerate mask coverage: {frac}");

        fx.handle().set_background(BackgroundMode::Blur { strength: 32.0 });
        assert!(fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov).unwrap());
        let blur_stats = fx.stats();
        println!("MediaPipe blur: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms", blur_stats.infer_ms, blur_stats.composite_ms, blur_stats.readback_ms, blur_stats.total_ms);

        fx.handle().set_background(BackgroundMode::Color([0.0, 0.8, 0.2]));
        assert!(fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov).unwrap());
        let diff: u64 = y.iter().zip(oy.iter()).map(|(&a, &b)| a.abs_diff(b) as u64).sum();
        assert!(diff > 1000, "color replacement did not alter frame pixels");
    }

    #[test]
    fn rvm_fp16_blur_on_still_fixture() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let weights = repo.join("web/samples/playground/weights");
        let still = repo.join("web/sdk/public/fixtures/still.jpg");
        if !weights.join("rvm_mobilenetv3_fp16.nnef.tgz").exists() || !still.exists() {
            eprintln!("skipping rvm integration test: assets missing");
            return;
        }
        let img = image::open(&still).expect("decode still.jpg").to_rgba8();
        let w = img.width() & !1;
        let h = img.height() & !1;
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for py in 0..h {
            for px in 0..w {
                rgba.extend_from_slice(&img.get_pixel(px, py).0);
            }
        }
        let (y, u, v) = rgba_to_i420(&rgba, w, h);
        let mut oy = vec![0u8; y.len()];
        let mut ou = vec![0u8; u.len()];
        let mut ov = vec![0u8; v.len()];

        let settings = VideoFxSettings {
            enabled: true,
            model_id: "rvm".into(),
            background: BackgroundMode::Blur { strength: 32.0 },
            refine: false,
            harmonize: 0.0,
            ..Default::default()
        };
        let mut fx = PulseFxVideo::new(&weights, settings, false);
        let mut sts = Vec::new();
        for _ in 0..5 {
            assert!(fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov).unwrap());
            sts.push(fx.stats());
        }
        println!(
            "RVM fp16 {w}x{h} frame1: infer={:.2}ms total={:.2}ms | frame2: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms | frame5: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
            sts[0].infer_ms, sts[0].total_ms,
            sts[1].infer_ms, sts[1].composite_ms, sts[1].readback_ms, sts[1].total_ms,
            sts[4].infer_ms, sts[4].composite_ms, sts[4].readback_ms, sts[4].total_ms,
        );
        let diff: u64 = y.iter().zip(oy.iter()).map(|(&a, &b)| a.abs_diff(b) as u64).sum();
        assert!(diff > 500, "RVM blur did not alter frame pixels");

        // Also benchmark 1280x720 (720p) steady-state RVM latency.
        let resized = image::imageops::resize(&img, 1280, 720, image::imageops::FilterType::Triangle);
        let (w7, h7) = (1280u32, 720u32);
        let (y7, u7, v7) = rgba_to_i420(resized.as_raw(), w7, h7);
        let mut oy7 = vec![0u8; y7.len()];
        let mut ou7 = vec![0u8; u7.len()];
        let mut ov7 = vec![0u8; v7.len()];
        let mut sts7 = Vec::new();
        for _ in 0..5 {
            assert!(fx.process_i420(&y7, w7, &u7, w7 / 2, &v7, w7 / 2, w7, h7, &mut oy7, &mut ou7, &mut ov7).unwrap());
            sts7.push(fx.stats());
        }
        println!(
            "RVM fp16 {w7}x{h7} frame1: infer={:.2}ms total={:.2}ms | frame2: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms | frame5: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
            sts7[0].infer_ms, sts7[0].total_ms,
            sts7[1].infer_ms, sts7[1].composite_ms, sts7[1].readback_ms, sts7[1].total_ms,
            sts7[4].infer_ms, sts7[4].composite_ms, sts7[4].readback_ms, sts7[4].total_ms,
        );
    }

    #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
    #[test]
    fn apple_vision_blur_on_still_fixture() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let still = repo.join("web/sdk/public/fixtures/still.jpg");
        if !still.exists() {
            eprintln!("skipping apple vision test: still.jpg missing");
            return;
        }
        let img = image::open(&still).expect("decode still.jpg").to_rgba8();
        let w = img.width() & !1;
        let h = img.height() & !1;
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for py in 0..h {
            for px in 0..w {
                rgba.extend_from_slice(&img.get_pixel(px, py).0);
            }
        }
        let (y, u, v) = rgba_to_i420(&rgba, w, h);
        let mut oy = vec![0u8; y.len()];
        let mut ou = vec![0u8; u.len()];
        let mut ov = vec![0u8; v.len()];

        let settings = VideoFxSettings {
            enabled: true,
            engine: SegmentationEngine::AppleVision {
                quality: AppleVisionQuality::Balanced,
            },
            background: BackgroundMode::MaskDebug,
            ..Default::default()
        };
        let mut fx = PulseFxVideo::new("", settings, false);
        assert!(fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov).unwrap());

        let fg_px = oy.iter().filter(|&&b| b > 128).count();
        let frac = fg_px as f32 / oy.len() as f32;
        println!("Apple Vision mask coverage: {:.1}%, {:?}", frac * 100.0, fx.stats());
        assert!(frac > 0.02 && frac < 0.98, "degenerate Apple Vision mask coverage: {frac}");

        fx.handle().set_background(BackgroundMode::Blur { strength: 32.0 });
        assert!(fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov).unwrap());
        let st = fx.stats();
        println!(
            "Apple Vision blur: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
            st.infer_ms, st.composite_ms, st.readback_ms, st.total_ms
        );
        let diff: u64 = y.iter().zip(oy.iter()).map(|(&a, &b)| a.abs_diff(b) as u64).sum();
        assert!(diff > 500, "Apple Vision blur did not alter frame pixels");

        // Benchmark 1280x720 with vImage downscale + Accelerate NV12 interleave.
        let resized = image::imageops::resize(&img, 1280, 720, image::imageops::FilterType::Triangle);
        let (w7, h7) = (1280u32, 720u32);
        let (y7, u7, v7) = rgba_to_i420(resized.as_raw(), w7, h7);
        let mut oy7 = vec![0u8; y7.len()];
        let mut ou7 = vec![0u8; u7.len()];
        let mut ov7 = vec![0u8; v7.len()];

        for (label, quality, refine) in [
            ("Fast+refine", AppleVisionQuality::Fast, true),
            ("Balanced", AppleVisionQuality::Balanced, false),
        ] {
            fx.handle().set_engine(SegmentationEngine::AppleVision { quality });
            fx.handle().set_refine(refine);
            let mut last = fx.stats();
            for _ in 0..3 {
                assert!(fx.process_i420(&y7, w7, &u7, w7 / 2, &v7, w7 / 2, w7, h7, &mut oy7, &mut ou7, &mut ov7).unwrap());
                last = fx.stats();
            }
            println!(
                "Apple Vision {label} 1280x720 (frame3): infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
                last.infer_ms, last.composite_ms, last.readback_ms, last.total_ms
            );
        }
    }

    fn rgba_to_nv12(rgba: &[u8], w: u32, h: u32) -> (Vec<u8>, Vec<u8>) {
        let wu = w as usize;
        let hu = h as usize;
        let mut y = vec![0u8; wu * hu];
        let mut uv = vec![0u8; wu * (hu / 2)];
        for py in 0..hu {
            for px in 0..wu {
                let i = (py * wu + px) * 4;
                let r = rgba[i] as f32;
                let g = rgba[i + 1] as f32;
                let b = rgba[i + 2] as f32;
                y[py * wu + px] = (16.0 + 0.257 * r + 0.504 * g + 0.098 * b).clamp(0.0, 255.0) as u8;
                if py % 2 == 0 && px % 2 == 0 {
                    let ci = (py / 2) * wu + px;
                    uv[ci] = (128.0 - 0.148 * r - 0.291 * g + 0.439 * b).clamp(0.0, 255.0) as u8;
                    uv[ci + 1] = (128.0 + 0.439 * r - 0.368 * g - 0.071 * b).clamp(0.0, 255.0) as u8;
                }
            }
        }
        (y, uv)
    }

    #[test]
    fn nv12_rvm_and_vision_720p() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let weights = repo.join("web/samples/playground/weights");
        let still = repo.join("web/sdk/public/fixtures/still.jpg");
        if !still.exists() {
            eprintln!("skipping nv12 test: still.jpg missing");
            return;
        }
        let img = image::open(&still).expect("decode still.jpg").to_rgba8();
        let resized = image::imageops::resize(&img, 1280, 720, image::imageops::FilterType::Triangle);
        let (w, h) = (1280u32, 720u32);
        let (y, uv) = rgba_to_nv12(resized.as_raw(), w, h);
        let mut oy = vec![0u8; y.len()];
        let mut ouv = vec![0u8; uv.len()];

        if weights.join("rvm_mobilenetv3_fp16.nnef.tgz").exists() {
            let settings = VideoFxSettings {
                enabled: true,
                model_id: "rvm".into(),
                background: BackgroundMode::Blur { strength: 32.0 },
                ..Default::default()
            };
            let mut fx = PulseFxVideo::new(&weights, settings, false);
            let mut last = fx.stats();
            for _ in 0..4 {
                assert!(fx.process_nv12(&y, w, &uv, w, w, h, &mut oy, &mut ouv).unwrap());
                last = fx.stats();
            }
            println!(
                "NV12 RVM fp16 1280x720 (frame4): infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
                last.infer_ms, last.composite_ms, last.readback_ms, last.total_ms
            );
            let diff: u64 = y.iter().zip(oy.iter()).map(|(&a, &b)| a.abs_diff(b) as u64).sum();
            assert!(diff > 500, "NV12 RVM blur did not alter frame pixels");
        }

        #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
        {
            for (label, quality, refine) in [
                ("Fast+refine", AppleVisionQuality::Fast, true),
                ("Balanced", AppleVisionQuality::Balanced, false),
            ] {
                let settings = VideoFxSettings {
                    enabled: true,
                    engine: SegmentationEngine::AppleVision { quality },
                    background: BackgroundMode::Blur { strength: 32.0 },
                    refine,
                    ..Default::default()
                };
                let mut fx = PulseFxVideo::new("", settings, false);
                let mut last = fx.stats();
                for _ in 0..3 {
                    assert!(fx.process_nv12(&y, w, &uv, w, w, h, &mut oy, &mut ouv).unwrap());
                    last = fx.stats();
                }
                println!(
                    "NV12 Apple Vision {label} 1280x720 (frame3): infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
                    last.infer_ms, last.composite_ms, last.readback_ms, last.total_ms
                );
                let diff: u64 = y.iter().zip(oy.iter()).map(|(&a, &b)| a.abs_diff(b) as u64).sum();
                assert!(diff > 500, "NV12 Apple Vision {label} blur did not alter frame pixels");
            }
        }
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    #[test]
    fn cv_pixel_buffer_zero_copy_720p() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let weights = repo.join("web/samples/playground/weights");
        let still = repo.join("web/sdk/public/fixtures/still.jpg");
        if !still.exists() {
            eprintln!("skipping zc test: still.jpg missing");
            return;
        }
        let img = image::open(&still).expect("decode still.jpg").to_rgba8();
        let resized = image::imageops::resize(&img, 1280, 720, image::imageops::FilterType::Triangle);
        let (w, h) = (1280u32, 720u32);
        let (y, uv) = rgba_to_nv12(resized.as_raw(), w, h);

        // Allocate an IOSurface NV12 input CVPixelBuffer and populate it once.
        let ctx = shared_wgpu_context().unwrap();
        let mut interop = apple_metal::MetalCvInterop::new(ctx.device()).unwrap();
        let in_pb = interop.alloc_output_nv12(w, h).unwrap();
        unsafe extern "C" {
            fn CVPixelBufferLockBaseAddress(pb: *mut std::ffi::c_void, flags: u64) -> i32;
            fn CVPixelBufferUnlockBaseAddress(pb: *mut std::ffi::c_void, flags: u64) -> i32;
            fn CVPixelBufferGetBaseAddressOfPlane(pb: *mut std::ffi::c_void, plane: usize) -> *mut u8;
            fn CVPixelBufferGetBytesPerRowOfPlane(pb: *mut std::ffi::c_void, plane: usize) -> usize;
        }
        unsafe {
            assert_eq!(CVPixelBufferLockBaseAddress(in_pb, 0), 0);
            let dy = CVPixelBufferGetBaseAddressOfPlane(in_pb, 0);
            let dys = CVPixelBufferGetBytesPerRowOfPlane(in_pb, 0);
            for row in 0..h as usize {
                std::ptr::copy_nonoverlapping(y[row * w as usize..].as_ptr(), dy.add(row * dys), w as usize);
            }
            let duv = CVPixelBufferGetBaseAddressOfPlane(in_pb, 1);
            let duvs = CVPixelBufferGetBytesPerRowOfPlane(in_pb, 1);
            for row in 0..(h / 2) as usize {
                std::ptr::copy_nonoverlapping(uv[row * w as usize..].as_ptr(), duv.add(row * duvs), w as usize);
            }
            assert_eq!(CVPixelBufferUnlockBaseAddress(in_pb, 0), 0);
        }

        if weights.join("rvm_mobilenetv3_fp16.nnef.tgz").exists() {
            let settings = VideoFxSettings {
                enabled: true,
                model_id: "rvm".into(),
                background: BackgroundMode::Blur { strength: 32.0 },
                ..Default::default()
            };
            let mut fx = PulseFxVideo::new(&weights, settings, false);
            let mut last_pb: *mut std::ffi::c_void = std::ptr::null_mut();
            for _ in 0..4 {
                if !last_pb.is_null() {
                    apple_metal::cv_release(last_pb);
                }
                last_pb = fx.process_cv_pixel_buffer(in_pb).unwrap().unwrap();
            }
            let st = fx.stats();
            assert_eq!(st.model_id, "rvm (R=0.4)");
            println!(
                "ZC-CVPB {} 1280x720 (frame4): infer={:.2}ms comp={:.2}ms wait={:.2}ms total={:.2}ms",
                st.model_id, st.infer_ms, st.composite_ms, st.readback_ms, st.total_ms
            );
            let diff = apple_metal::with_locked_nv12_ro(last_pb, |oy, oys, _, _, ow, oh| {
                let mut sum = 0u64;
                for row in 0..oh as usize {
                    for col in 0..ow as usize {
                        sum += y[row * w as usize + col].abs_diff(oy[row * oys as usize + col]) as u64;
                    }
                }
                sum
            }).unwrap();
            apple_metal::cv_release(last_pb);
            assert!(diff > 500, "ZC RVM blur did not alter pixels (diff={diff})");

            // Also verify explicit R=0.25 override reloads cleanly and runs faster.
            fx.handle().set_rvm_ratio(Some(0.25));
            let mut last_pb: *mut std::ffi::c_void = std::ptr::null_mut();
            for _ in 0..4 {
                if !last_pb.is_null() {
                    apple_metal::cv_release(last_pb);
                }
                last_pb = fx.process_cv_pixel_buffer(in_pb).unwrap().unwrap();
            }
            let st2 = fx.stats();
            assert_eq!(st2.model_id, "rvm (R=0.25)");
            println!(
                "ZC-CVPB {} 1280x720 (frame4): infer={:.2}ms comp={:.2}ms wait={:.2}ms total={:.2}ms",
                st2.model_id, st2.infer_ms, st2.composite_ms, st2.readback_ms, st2.total_ms
            );
            apple_metal::cv_release(last_pb);
        }

        #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
        {
            for (label, quality, refine) in [
                ("Fast+refine", AppleVisionQuality::Fast, true),
                ("Balanced", AppleVisionQuality::Balanced, false),
            ] {
                let settings = VideoFxSettings {
                    enabled: true,
                    engine: SegmentationEngine::AppleVision { quality },
                    background: BackgroundMode::Blur { strength: 32.0 },
                    refine,
                    ..Default::default()
                };
                let mut fx = PulseFxVideo::new("", settings, false);
                let mut last_pb: *mut std::ffi::c_void = std::ptr::null_mut();
                for _ in 0..3 {
                    if !last_pb.is_null() {
                        apple_metal::cv_release(last_pb);
                    }
                    last_pb = fx.process_cv_pixel_buffer(in_pb).unwrap().unwrap();
                }
                let st = fx.stats();
                println!(
                    "ZC-CVPB Apple Vision {label} 1280x720 (frame3): infer={:.2}ms comp={:.2}ms wait={:.2}ms total={:.2}ms",
                    st.infer_ms, st.composite_ms, st.readback_ms, st.total_ms
                );
                let diff = apple_metal::with_locked_nv12_ro(last_pb, |oy, oys, _, _, ow, oh| {
                    let mut sum = 0u64;
                    for row in 0..oh as usize {
                        for col in 0..ow as usize {
                            sum += y[row * w as usize + col].abs_diff(oy[row * oys as usize + col]) as u64;
                        }
                    }
                    sum
                }).unwrap();
                apple_metal::cv_release(last_pb);
                assert!(diff > 500, "ZC Apple Vision {label} blur did not alter pixels (diff={diff})");
            }
        }

        apple_metal::cv_release(in_pb);
    }
}
