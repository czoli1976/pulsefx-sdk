//! PulseFX Native Video SDK.
//!
//! Combines `tract-wgpu` (default) or optional Apple Vision person segmentation/matting
//! with a shared-device `wgpu` WGSL compositor (`shared/shaders/*.wgsl`).

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub mod apple_metal;
pub mod apple_vision;
pub mod compositor;
mod frame;
mod motion;
pub mod overlay;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::Instant;

use anyhow::{Context, Result};
use parking_lot::Mutex;
use pulsefx_core::Effect;
use pulsefx_core::{VideoFxStats, VideoModelDef, find_video_model, load_verified_bytes};
use pulsefx_tract::VideoSegmenter;

pub use apple_vision::{AppleVisionQuality, SegmentationEngine, apple_vision_supported};
pub use compositor::{GpuCompositor, blur_plan};
pub use overlay::{OverlayAnchor, OverlayBlend, OverlayOptions, OverlayRelative, OverlaySize};
pub use pulsefx_core::{Backend, BackendChoice, BackendInfo};
pub use pulsefx_tract::{auto_rvm_ratio, format_r, rvm_scale};

pub fn video_backends() -> Vec<BackendInfo> {
    pulsefx_tract::list_backends(Effect::Video)
}

/// The backend [`BackendChoice::Auto`] picks for video on this machine.
pub fn default_video_backend() -> Result<Backend> {
    pulsefx_tract::default_backend(Effect::Video)
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum BackgroundMode {
    #[default]
    None,
    Blur {
        strength: f32,
    },
    Color([f32; 3]),
    Image {
        rgba: Arc<Vec<u8>>,
        width: u32,
        height: u32,
        version: u64,
    },
    MaskDebug,
    Video,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum VideoView {
    #[default]
    Final,
    Mask,
}

impl BackgroundMode {
    fn composite_params(&self) -> (u32, [f32; 3], f32) {
        match self {
            BackgroundMode::None => (4u32, [0.0; 3], 24.0),
            BackgroundMode::Color(c) => (0u32, *c, 24.0),
            BackgroundMode::Blur { strength } => (1u32, [0.0; 3], *strength),
            BackgroundMode::MaskDebug => (2u32, [0.0; 3], 24.0),
            BackgroundMode::Image { .. } | BackgroundMode::Video => (3u32, [0.0; 3], 24.0),
        }
    }
}

#[derive(Clone, Debug)]
pub struct VideoFxSettings {
    pub enabled: bool,
    pub engine: SegmentationEngine,
    pub backend: BackendChoice,
    pub model_id: String,
    pub background: BackgroundMode,
    pub refine: bool,
    pub harmonize: f32,
    /// Optional RVM downsample ratio override (`None` = Auto = `min(512 / max(w, h), 1)`, matching Web).
    pub rvm_ratio: Option<f32>,
    /// `CGImagePropertyOrientation` value (1 = upright) used by Apple Vision.
    pub orientation: u32,
    /// Steady uncertain masks. Ignored for RVM, matching the web SDK.
    pub hold: bool,
    /// Warp the mask toward the current camera frame.
    pub motion: bool,
    pub view: VideoView,
}

impl Default for VideoFxSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            engine: SegmentationEngine::TractWgpu,
            backend: BackendChoice::Auto,
            model_id: "rvm".to_string(),
            background: BackgroundMode::Blur { strength: 32.0 },
            refine: false,
            harmonize: 0.0,
            rvm_ratio: None,
            orientation: 1,
            hold: true,
            motion: false,
            view: VideoView::Final,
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
    pub fn set_backend(&self, backend: impl Into<BackendChoice>) {
        self.settings.lock().backend = backend.into();
    }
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

    pub fn set_hold(&self, hold: bool) {
        self.settings.lock().hold = hold;
    }

    pub fn set_motion(&self, motion: bool) {
        self.settings.lock().motion = motion;
    }

    pub fn set_view(&self, view: VideoView) {
        self.settings.lock().view = view;
    }

    pub fn stats(&self) -> VideoFxStats {
        self.stats.lock().clone()
    }
}

#[derive(Clone, Debug)]
struct TractTarget {
    backend: BackendChoice,
    model_id: String,
    /// Present for camera-sized models (RVM); `None` for fixed-size models.
    rvm_dims: Option<(u32, u32)>,
    /// Resolved RVM downsample ratio; `None` for fixed-size models.
    rvm_ratio: Option<f32>,
    /// Human-readable label (e.g. `"rvm (R=0.4)"` or `"mediapipe-landscape"`).
    label: String,
}

impl TractTarget {
    fn from_request(
        model_id: &str,
        width: u32,
        height: u32,
        rvm_ratio: Option<f32>,
    ) -> Result<(VideoModelDef, Self)> {
        let def = find_video_model(model_id)?;
        let (rvm_dims, resolved_ratio, label) = if def.is_rvm() {
            let r = pulsefx_tract::rvm_scale(width, height, rvm_ratio)?;
            (
                Some((width, height)),
                Some(r),
                format!("{model_id} (R={})", format_r(r)),
            )
        } else {
            (None, None, model_id.to_string())
        };
        Ok((
            def,
            Self {
                backend: BackendChoice::Auto,
                model_id: model_id.to_string(),
                rvm_dims,
                rvm_ratio: resolved_ratio,
                label,
            },
        ))
    }

    fn matches(&self, other: &Self) -> bool {
        if self.backend != other.backend
            || self.model_id != other.model_id
            || self.rvm_dims != other.rvm_dims
        {
            return false;
        }
        match (self.rvm_ratio, other.rvm_ratio) {
            (Some(a), Some(b)) => (a - b).abs() <= 1e-6,
            (None, None) => true,
            _ => false,
        }
    }

    /// True if a loaded segmenter for `self` can safely keep processing frames of `(width, height)`
    /// while another target loads in the background.
    fn compatible_with_frame(&self, width: u32, height: u32) -> bool {
        match self.rvm_dims {
            Some((w, h)) => w == width && h == height,
            None => true,
        }
    }
}

struct LoadedTract {
    fallback: Option<String>,
    target: TractTarget,
    segmenter: VideoSegmenter,
}

struct PendingLoad {
    generation: u64,
    target: TractTarget,
    rx: Receiver<Result<LoadedTract, String>>,
}

enum TractReadiness {
    /// A compatible `VideoSegmenter` is loaded and ready to run.
    /// When `loading_label` is `Some`, a newer model/ratio is loading in the background
    /// while the previous segmenter keeps producing frames (matching Web's `setModel`).
    Ready { loading_label: Option<String> },
    /// The requested model is loading in the background and no compatible segmenter is ready yet.
    /// Callers should pass raw frames through until ready.
    Loading { label: String },
    /// A previous load for this exact target failed; pass frames through without re-spawning
    /// until settings or dimensions change.
    FailedPassthrough,
}

#[derive(Clone, Copy)]
enum Chroma<'a> {
    I420 {
        u: &'a [u8],
        u_stride: u32,
        v: &'a [u8],
        v_stride: u32,
    },
    Nv12 {
        uv: &'a [u8],
        uv_stride: u32,
    },
}

pub struct PulseFxVideo {
    weights_dir: PathBuf,
    verify_sha256: bool,
    settings: Arc<Mutex<VideoFxSettings>>,
    stats: Arc<Mutex<VideoFxStats>>,
    segmenter: Option<VideoSegmenter>,
    backend_fallback: Option<String>,
    loaded_target: Option<TractTarget>,
    pending_load: Option<PendingLoad>,
    failed_target: Option<TractTarget>,
    load_generation: u64,
    #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
    vision: Option<apple_vision::AppleVisionSegmenter>,
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    metal_interop: Option<apple_metal::MetalCvInterop>,
    compositor: Option<GpuCompositor>,
    uploaded_img_version: Option<u64>,
    video_frames: Vec<(Vec<u8>, u32, u32)>,
    video_index: usize,
    overlay_logo: Option<(Vec<u8>, u32, u32)>,
    overlay: Option<OverlayOptions>,
    /// True when the CPU logo changed or the compositor was created and the GPU
    /// texture still needs an upload. Cleared after `set_overlay` receives the bytes.
    overlay_dirty: bool,
}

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
    pub fn new(
        weights_dir: impl Into<PathBuf>,
        initial: VideoFxSettings,
        verify_sha256: bool,
    ) -> Self {
        let stats = VideoFxStats {
            enabled: false,
            model_id: initial.model_id.clone(),
            ..Default::default()
        };
        Self {
            weights_dir: weights_dir.into(),
            verify_sha256,
            settings: Arc::new(Mutex::new(initial)),
            stats: Arc::new(Mutex::new(stats)),
            segmenter: None,
            backend_fallback: None,
            loaded_target: None,
            pending_load: None,
            failed_target: None,
            load_generation: 0,
            #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
            vision: None,
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            metal_interop: None,
            compositor: None,
            uploaded_img_version: None,
            video_frames: Vec::new(),
            video_index: 0,
            overlay_logo: None,
            overlay: None,
            overlay_dirty: true,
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
            let ctx =
                pulsefx_tract::shared_wgpu_context().context("initializing tract-wgpu context")?;
            self.compositor = Some(GpuCompositor::new(
                ctx.device().clone(),
                ctx.queue().clone(),
            ));
        }
        Ok(())
    }

    fn cancel_pending_load(&mut self) {
        if self.pending_load.is_some() {
            // Retain the receiver until its worker finishes, bounding concurrency to one.
            self.load_generation = self.load_generation.wrapping_add(1);
        }
    }

    fn install_loaded_tract(&mut self, loaded: LoadedTract) {
        if self.compositor.is_none() {
            let ctx = loaded.segmenter.context();
            self.compositor = Some(GpuCompositor::new(
                ctx.device().clone(),
                ctx.queue().clone(),
            ));
        }
        self.backend_fallback = loaded.fallback;
        self.loaded_target = Some(loaded.target);
        self.segmenter = Some(loaded.segmenter);
        self.failed_target = None;
    }

    fn spawn_tract_load(
        &mut self,
        def: VideoModelDef,
        target: TractTarget,
        width: u32,
        height: u32,
        rvm_ratio: Option<f32>,
    ) {
        self.load_generation = self.load_generation.wrapping_add(1);
        let generation = self.load_generation;
        let weights_dir = self.weights_dir.clone();
        let verify_sha256 = self.verify_sha256;
        let target_for_thread = target.clone();
        let (tx, rx) = mpsc::channel();
        let tx_thread = tx.clone();

        let spawned = std::thread::Builder::new()
            .name(format!("pulsefx-load-{}", def.id))
            .spawn(move || {
                let res = (|| -> Result<LoadedTract> {
                    let path = def.weight_path(&weights_dir);
                    let expected = if verify_sha256 {
                        Some(def.sha256.as_str())
                    } else {
                        None
                    };
                    let bytes = load_verified_bytes(&path, expected)
                        .with_context(|| format!("loading video model {}", def.id))?;
                    let (segmenter, fallback) = load_on_first_working(
                        target_for_thread.backend,
                        &def,
                        &bytes,
                        width,
                        height,
                        rvm_ratio,
                    )?;
                    Ok(LoadedTract {
                        target: target_for_thread,
                        segmenter,
                        fallback,
                    })
                })()
                .map_err(|e| format!("{e:#}"));
                let _ = tx_thread.send(res);
            });

        match spawned {
            Ok(_) => {
                self.pending_load = Some(PendingLoad {
                    generation,
                    target,
                    rx,
                });
            }
            Err(e) => {
                let _ = tx.send(Err(format!("spawning video model loader thread: {e}")));
                self.pending_load = Some(PendingLoad {
                    generation,
                    target,
                    rx,
                });
            }
        }
    }

    /// Non-blocking poll/kickoff for the requested Tract model.
    ///
    /// - If the requested model is already loaded, returns `Ready { loading_label: None }`.
    /// - If a background load finished, installs it immediately.
    /// - Otherwise kicks off a background load thread and either keeps the previous compatible
    ///   segmenter running (`Ready { loading_label: Some(..) }`) or signals passthrough (`Loading`).
    fn poll_tract_ready(
        &mut self,
        model_id: &str,
        width: u32,
        height: u32,
        rvm_ratio: Option<f32>,
    ) -> Result<TractReadiness> {
        let (def, mut target) = TractTarget::from_request(model_id, width, height, rvm_ratio)?;
        target.backend = self.settings.lock().backend;

        // 1. Poll any in-flight background load.
        if let Some(pending) = self.pending_load.as_ref() {
            match pending.rx.try_recv() {
                Ok(Ok(loaded)) => {
                    let pending_gen = pending.generation;
                    self.pending_load = None;
                    if pending_gen == self.load_generation && loaded.target.matches(&target) {
                        self.install_loaded_tract(loaded);
                    }
                }
                Ok(Err(err_msg)) => {
                    let pending_gen = pending.generation;
                    let failed = pending.target.clone();
                    self.pending_load = None;
                    if pending_gen == self.load_generation && failed.matches(&target) {
                        self.failed_target = Some(failed);
                        anyhow::bail!("{err_msg}");
                    }
                }
                Err(TryRecvError::Empty) => {}
                Err(TryRecvError::Disconnected) => {
                    let pending_gen = pending.generation;
                    let failed = pending.target.clone();
                    self.pending_load = None;
                    if pending_gen == self.load_generation && failed.matches(&target) {
                        self.failed_target = Some(failed);
                        anyhow::bail!("video model loader thread terminated unexpectedly");
                    }
                }
            }
        }

        // 2. If the currently loaded segmenter already matches the target, we're ready.
        if self.segmenter.is_some()
            && self
                .loaded_target
                .as_ref()
                .is_some_and(|t| t.matches(&target))
        {
            self.cancel_pending_load();
            return Ok(TractReadiness::Ready {
                loading_label: None,
            });
        }

        // 3. Avoid spin-retrying the exact same failed target every frame.
        if self
            .failed_target
            .as_ref()
            .is_some_and(|t| t.matches(&target))
        {
            if self.segmenter.is_some()
                && self.loaded_target.as_ref().is_some_and(|t| {
                    t.backend == target.backend && t.compatible_with_frame(width, height)
                })
            {
                return Ok(TractReadiness::Ready {
                    loading_label: None,
                });
            }
            return Ok(TractReadiness::FailedPassthrough);
        }

        // 4. Ensure a background load is running for `target`.
        let already_loading = self
            .pending_load
            .as_ref()
            .is_some_and(|p| p.target.matches(&target));
        if !already_loading && self.pending_load.is_none() {
            self.spawn_tract_load(def, target.clone(), width, height, rvm_ratio);
        }

        // 5. While loading, keep the previous segmenter running if compatible with `(width, height)`,
        //    otherwise pass raw camera frames through.
        if self.segmenter.is_some()
            && self.loaded_target.as_ref().is_some_and(|t| {
                t.backend == target.backend && t.compatible_with_frame(width, height)
            })
        {
            Ok(TractReadiness::Ready {
                loading_label: Some(target.label),
            })
        } else {
            Ok(TractReadiness::Loading {
                label: target.label,
            })
        }
    }

    fn record_bypass_stats(&self, loading: Option<&str>) {
        let mut st = self.stats.lock();
        st.enabled = false;
        match loading {
            Some(label) => {
                st.loading = true;
                st.loading_model_id = label.to_string();
                st.model_id = label.to_string();
            }
            None => {
                st.loading = false;
                st.loading_model_id.clear();
            }
        }
    }

    /// Block until the model required for the current settings and `(width, height)` is loaded.
    ///
    /// Live camera pipelines should not call this: `process_*` loads models asynchronously
    /// in the background while passing raw frames through (or keeping the previous model active).
    /// This helper is useful for offline processing, benchmarks, and tests.
    pub fn wait_ready(&mut self, width: u32, height: u32) -> Result<()> {
        let settings = self.settings.lock().clone();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            return Ok(());
        }
        match settings.engine {
            SegmentationEngine::TractWgpu => {
                // Allow retrying if a prior failure occurred and caller explicitly waits.
                self.failed_target = None;
                let (_, mut wanted) = TractTarget::from_request(
                    &settings.model_id,
                    width,
                    height,
                    settings.rvm_ratio,
                )?;
                wanted.backend = settings.backend;
                loop {
                    self.poll_tract_ready(&settings.model_id, width, height, settings.rvm_ratio)?;
                    if self
                        .loaded_target
                        .as_ref()
                        .is_some_and(|target| target.matches(&wanted))
                    {
                        return Ok(());
                    }
                    let pending = self
                        .pending_load
                        .take()
                        .ok_or_else(|| anyhow::anyhow!("requested video model is not loading"))?;
                    let current = pending.generation == self.load_generation
                        && pending.target.matches(&wanted);
                    let result = pending.rx.recv();
                    // A superseded worker must finish before starting another. Its result,
                    // including failure or disconnection, has no bearing on this request.
                    if !current {
                        continue;
                    }
                    match result {
                        Ok(Ok(loaded)) if loaded.target.matches(&wanted) => {
                            self.install_loaded_tract(loaded)
                        }
                        Ok(Ok(_)) => continue,
                        Ok(Err(message)) => {
                            self.failed_target = Some(pending.target);
                            anyhow::bail!("{message}");
                        }
                        Err(_) => {
                            self.failed_target = Some(pending.target);
                            anyhow::bail!("video model loader thread terminated");
                        }
                    }
                }
            }
            SegmentationEngine::AppleVision { quality } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    self.ensure_compositor()?;
                    if self.vision.as_ref().is_none_or(|v| v.quality() != quality) {
                        let ctx = pulsefx_tract::shared_wgpu_context()
                            .context("initializing tract-wgpu context")?;
                        self.vision = Some(apple_vision::AppleVisionSegmenter::new(
                            quality,
                            ctx.device().clone(),
                            ctx.queue().clone(),
                        )?);
                    }
                    Ok(())
                }
                #[cfg(not(all(
                    any(target_os = "ios", target_os = "macos"),
                    feature = "apple-vision"
                )))]
                {
                    let _ = quality;
                    anyhow::bail!(
                        "Apple Vision segmentation requires iOS/macOS built with feature `apple-vision`"
                    );
                }
            }
        }
    }

    fn upload_background(&mut self, background: &BackgroundMode) -> Result<()> {
        if matches!(background, BackgroundMode::Video) {
            anyhow::ensure!(
                !self.video_frames.is_empty(),
                "video background needs at least one RGBA frame"
            );
            let (rgba, width, height) =
                self.video_frames[self.video_index % self.video_frames.len()].clone();
            self.video_index = self.video_index.wrapping_add(1);
            self.uploaded_img_version = None;
            self.compositor
                .as_mut()
                .unwrap()
                .set_background_image(&rgba, width, height)?;
            return Ok(());
        }
        let comp = self.compositor.as_mut().unwrap();
        if let BackgroundMode::Image {
            rgba,
            width: iw,
            height: ih,
            version,
        } = background
            && self.uploaded_img_version != Some(*version)
        {
            comp.set_background_image(rgba, *iw, *ih)?;
            self.uploaded_img_version = Some(*version);
        }
        Ok(())
    }

    fn hold_for(settings: &VideoFxSettings) -> bool {
        settings.hold && !settings.model_id.starts_with("rvm")
    }

    fn composite_mode(settings: &VideoFxSettings) -> u32 {
        if settings.view == VideoView::Mask {
            2
        } else {
            settings.background.composite_params().0
        }
    }

    fn apply_pass_state(&mut self, settings: &VideoFxSettings) -> Result<()> {
        let comp = self.compositor.as_mut().unwrap();
        comp.set_hold_motion(Self::hold_for(settings), settings.motion);
        if let (Some((rgba, w, h)), Some(options)) = (&self.overlay_logo, self.overlay) {
            let upload = self.overlay_dirty.then_some(rgba.as_slice());
            comp.set_overlay(upload, *w, *h, options)?;
            self.overlay_dirty = false;
        } else {
            comp.clear_overlay();
            self.overlay_dirty = true;
        }
        Ok(())
    }

    /// Replace the looping video background with RGBA frames. Each processed camera
    /// frame advances to the next image and wraps at the end.
    pub fn set_background_video(&mut self, frames: Vec<(Vec<u8>, u32, u32)>) -> Result<()> {
        anyhow::ensure!(
            !frames.is_empty(),
            "video background needs at least one frame"
        );
        for (rgba, width, height) in &frames {
            anyhow::ensure!(
                *width > 0 && *height > 0,
                "video background frames must be non-empty"
            );
            let expected = (*width as usize)
                .checked_mul(*height as usize)
                .and_then(|n| n.checked_mul(4))
                .ok_or_else(|| anyhow::anyhow!("video background size overflow"))?;
            anyhow::ensure!(
                rgba.len() == expected,
                "video background frame size mismatch"
            );
        }
        self.video_frames = frames;
        self.video_index = 0;
        self.settings.lock().background = BackgroundMode::Video;
        Ok(())
    }

    pub fn set_overlay_rgba(
        &mut self,
        rgba: Vec<u8>,
        width: u32,
        height: u32,
        options: OverlayOptions,
    ) -> Result<()> {
        anyhow::ensure!(
            width > 0 && height > 0 && width.max(height) <= overlay::MAX_SIDE,
            "the logo must be non-empty and its longer side is capped at {} px",
            overlay::MAX_SIDE
        );
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| anyhow::anyhow!("overlay size overflow"))?;
        anyhow::ensure!(rgba.len() == expected, "overlay RGBA size mismatch");
        self.overlay_logo = Some((rgba, width, height));
        self.overlay = Some(options);
        self.overlay_dirty = true;
        Ok(())
    }

    pub fn set_overlay_bytes(&mut self, bytes: &[u8], options: OverlayOptions) -> Result<()> {
        let (rgba, width, height) = overlay::decode_logo(bytes)?;
        self.set_overlay_rgba(rgba, width, height, options)
    }

    pub fn clear_overlay(&mut self) {
        self.overlay_logo = None;
        self.overlay = None;
        self.overlay_dirty = true;
    }

    #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
    fn ensure_vision(&mut self, quality: AppleVisionQuality) -> Result<()> {
        let need_vision = self.vision.as_ref().is_none_or(|v| v.quality() != quality);
        if need_vision {
            let ctx =
                pulsefx_tract::shared_wgpu_context().context("initializing tract-wgpu context")?;
            self.vision = Some(apple_vision::AppleVisionSegmenter::new(
                quality,
                ctx.device().clone(),
                ctx.queue().clone(),
            )?);
        }

        Ok(())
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
        self.process_planes(
            y,
            y_stride,
            Chroma::I420 {
                u,
                u_stride,
                v,
                v_stride,
            },
            width,
            height,
            out_y,
            out_u,
            Some(out_v),
        )
    }

    /// Process NV12 without converting its interleaved chroma to I420.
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
        self.process_planes(
            y,
            y_stride,
            Chroma::Nv12 { uv, uv_stride },
            width,
            height,
            out_y,
            out_uv,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn process_planes(
        &mut self,
        y: &[u8],
        y_stride: u32,
        chroma: Chroma<'_>,
        width: u32,
        height: u32,
        out_y: &mut [u8],
        out_c0: &mut [u8],
        out_c1: Option<&mut [u8]>,
    ) -> Result<bool> {
        let settings = self.settings.lock().clone();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            self.cancel_pending_load();
            self.record_bypass_stats(None);
            return Ok(false);
        }

        let tract_loading_label = match settings.engine {
            SegmentationEngine::TractWgpu => {
                match self.poll_tract_ready(
                    &settings.model_id,
                    width,
                    height,
                    settings.rvm_ratio,
                )? {
                    TractReadiness::Ready { loading_label } => loading_label,
                    TractReadiness::Loading { label } => {
                        self.record_bypass_stats(Some(&label));
                        return Ok(false);
                    }
                    TractReadiness::FailedPassthrough => {
                        self.record_bypass_stats(None);
                        return Ok(false);
                    }
                }
            }
            SegmentationEngine::AppleVision { .. } => {
                self.cancel_pending_load();
                None
            }
        };

        let (_, colour, blur_strength) = settings.background.composite_params();
        let mode = Self::composite_mode(&settings);
        let plan = blur_plan(blur_strength);

        let t_total = Instant::now();
        let (mask_dims, model_label, backend, infer_ms, cam_ready) = match settings.engine {
            SegmentationEngine::TractWgpu => {
                let (mw, mh) = self.segmenter.as_ref().unwrap().model_dims();
                let comp = self.compositor.as_mut().unwrap();
                let (in_tex, in_view) = match chroma {
                    Chroma::I420 {
                        u,
                        u_stride,
                        v,
                        v_stride,
                    } => comp.upload_i420_to_rgba(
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
                    )?,
                    Chroma::Nv12 { uv, uv_stride } => comp.upload_nv12_to_rgba(
                        y,
                        y_stride,
                        uv,
                        uv_stride,
                        width,
                        height,
                        plan.scale,
                        Some((mw, mh)),
                    )?,
                };

                let t_infer = Instant::now();
                let seg = self.segmenter.as_mut().unwrap();
                seg.infer_texture_to_mask(in_tex, in_view, mw, mh)?;
                let infer_ms = t_infer.elapsed().as_secs_f32() * 1000.0;
                let model_label = self.loaded_target.as_ref().unwrap().label.clone();
                (
                    (mw, mh),
                    model_label,
                    seg.backend_name().to_string(),
                    infer_ms,
                    true,
                )
            }
            SegmentationEngine::AppleVision { quality } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    self.ensure_compositor()?;
                    self.ensure_vision(quality)?;
                    let t_infer = Instant::now();
                    let vision = self.vision.as_mut().unwrap();
                    let (mw, mh) = match chroma {
                        Chroma::I420 {
                            u,
                            u_stride,
                            v,
                            v_stride,
                        } => vision.infer_i420_to_mask(
                            y,
                            y_stride,
                            u,
                            u_stride,
                            v,
                            v_stride,
                            width,
                            height,
                            settings.orientation,
                        )?,
                        Chroma::Nv12 { uv, uv_stride } => vision.infer_nv12_to_mask(
                            y,
                            y_stride,
                            uv,
                            uv_stride,
                            width,
                            height,
                            settings.orientation,
                        )?,
                    };
                    let infer_ms = t_infer.elapsed().as_secs_f32() * 1000.0;
                    (
                        (mw, mh),
                        quality.model_id().to_string(),
                        vision.backend_name().to_string(),
                        infer_ms,
                        false,
                    )
                }
                #[cfg(not(all(
                    any(target_os = "ios", target_os = "macos"),
                    feature = "apple-vision"
                )))]
                {
                    let _ = quality;
                    anyhow::bail!(
                        "Apple Vision segmentation requires iOS/macOS built with feature `apple-vision`"
                    );
                }
            }
        };

        self.upload_background(&settings.background)?;
        self.apply_pass_state(&settings)?;
        let comp = self.compositor.as_mut().unwrap();

        if !cam_ready {
            match chroma {
                Chroma::I420 {
                    u,
                    u_stride,
                    v,
                    v_stride,
                } => comp.upload_i420(
                    y, y_stride, u, u_stride, v, v_stride, width, height, plan.scale,
                )?,
                Chroma::Nv12 { uv, uv_stride } => {
                    comp.upload_nv12(y, y_stride, uv, uv_stride, width, height, plan.scale)?
                }
            }
        }
        let mask_view = match settings.engine {
            SegmentationEngine::TractWgpu => self.segmenter.as_ref().unwrap().mask_view(),
            SegmentationEngine::AppleVision { .. } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    self.vision.as_ref().unwrap().mask_view()
                }
                #[cfg(not(all(
                    any(target_os = "ios", target_os = "macos"),
                    feature = "apple-vision"
                )))]
                {
                    unreachable!()
                }
            }
        };
        let (composite_ms, readback_ms) = match chroma {
            Chroma::I420 { .. } => comp.composite_and_readback_i420(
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
                out_c0,
                out_c1.expect("I420 V output"),
            )?,
            Chroma::Nv12 { .. } => comp.composite_and_readback_nv12(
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
                out_c0,
            )?,
        };
        let total_ms = t_total.elapsed().as_secs_f32() * 1000.0;

        let mut st = self.stats.lock();
        st.inference_backend = self
            .segmenter
            .as_ref()
            .filter(|_| settings.engine == SegmentationEngine::TractWgpu)
            .map(|seg| seg.backend());
        st.backend_fallback = self
            .backend_fallback
            .clone()
            .filter(|_| settings.engine == SegmentationEngine::TractWgpu);
        st.enabled = true;
        st.loading = tract_loading_label.is_some();
        st.loading_model_id = tract_loading_label.unwrap_or_default();
        st.model_id = model_label;
        st.backend = backend;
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
    /// # Safety
    /// `in_pb` must be a live CVPixelBuffer retained for the duration of this call.
    pub unsafe fn process_cv_pixel_buffer(
        &mut self,
        in_pb: *mut std::ffi::c_void,
    ) -> Result<Option<*mut std::ffi::c_void>> {
        let settings = self.settings.lock().clone();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            self.cancel_pending_load();
            self.record_bypass_stats(None);
            return Ok(None);
        }

        let (width, height, is_nv12) = unsafe { apple_metal::cv_pixel_buffer_info(in_pb) }?;
        crate::frame::dimensions(width, height)?;
        if !is_nv12 {
            anyhow::bail!(
                "CVPixelBuffer must use video-range NV12 (420v); full-range 420f is unsupported"
            );
        }

        // Check/kick off Tract model loading before wrapping textures or allocating `out_pb`
        // so passthrough frames return immediately with zero GPU overhead.
        let tract_loading_label = match settings.engine {
            SegmentationEngine::TractWgpu => {
                match self.poll_tract_ready(
                    &settings.model_id,
                    width,
                    height,
                    settings.rvm_ratio,
                )? {
                    TractReadiness::Ready { loading_label } => loading_label,
                    TractReadiness::Loading { label } => {
                        self.record_bypass_stats(Some(&label));
                        return Ok(None);
                    }
                    TractReadiness::FailedPassthrough => {
                        self.record_bypass_stats(None);
                        return Ok(None);
                    }
                }
            }
            SegmentationEngine::AppleVision { .. } => {
                self.cancel_pending_load();
                None
            }
        };

        let (_, colour, blur_strength) = settings.background.composite_params();
        let mode = Self::composite_mode(&settings);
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
        struct CvPixelBufferGuard(Option<*mut std::ffi::c_void>);
        impl Drop for CvPixelBufferGuard {
            fn drop(&mut self) {
                if let Some(pb) = self.0.take() {
                    unsafe { apple_metal::cv_release(pb) };
                }
            }
        }
        let mut out_pb_guard = CvPixelBufferGuard(Some(out_pb));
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
            SegmentationEngine::TractWgpu => {
                let (mw, mh) = self.segmenter.as_ref().unwrap().model_dims();
                let (in_tex, in_view) = self
                    .compositor
                    .as_mut()
                    .unwrap()
                    .prepare_nv12_views_to_rgba(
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
                let model_label = self.loaded_target.as_ref().unwrap().label.clone();
                (
                    (mw, mh),
                    model_label,
                    format!("{}-zc", seg.backend_name()),
                    infer_ms,
                    true,
                )
            }
            SegmentationEngine::AppleVision { quality } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    self.ensure_vision(quality)?;
                    let t_infer = Instant::now();
                    let vision = self.vision.as_mut().unwrap();
                    let (mask_pb, mw, mh) =
                        unsafe { vision.infer_cvpb_to_mask_cvpb(in_pb, settings.orientation) }?;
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
                    (
                        (mw, mh),
                        quality.model_id().to_string(),
                        format!("{}-zc", vision.backend_name()),
                        infer_ms,
                        false,
                    )
                }
                #[cfg(not(all(
                    any(target_os = "ios", target_os = "macos"),
                    feature = "apple-vision"
                )))]
                {
                    let _ = quality;
                    anyhow::bail!(
                        "Apple Vision segmentation requires iOS/macOS built with feature `apple-vision`"
                    );
                }
            }
        };

        self.upload_background(&settings.background)?;
        self.apply_pass_state(&settings)?;
        let comp = self.compositor.as_mut().unwrap();

        let mask_view = match settings.engine {
            SegmentationEngine::TractWgpu => self.segmenter.as_ref().unwrap().mask_view(),
            SegmentationEngine::AppleVision { .. } => {
                #[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
                {
                    &vision_mask_holder.as_ref().unwrap().1
                }
                #[cfg(not(all(
                    any(target_os = "ios", target_os = "macos"),
                    feature = "apple-vision"
                )))]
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
        st.inference_backend = self
            .segmenter
            .as_ref()
            .filter(|_| settings.engine == SegmentationEngine::TractWgpu)
            .map(|seg| seg.backend());
        st.backend_fallback = self
            .backend_fallback
            .clone()
            .filter(|_| settings.engine == SegmentationEngine::TractWgpu);
        st.enabled = true;
        st.loading = tract_loading_label.is_some();
        st.loading_model_id = tract_loading_label.unwrap_or_default();
        st.model_id = model_label;
        st.backend = backend;
        st.width = width;
        st.height = height;
        st.infer_ms = infer_ms;
        st.composite_ms = composite_ms;
        st.readback_ms = wait_ms;
        st.total_ms = total_ms;
        st.frames_processed += 1;
        out_pb_guard.0 = None;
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
                y[py * wu + px] =
                    (16.0 + 0.257 * r + 0.504 * g + 0.098 * b).clamp(0.0, 255.0) as u8;
                if py % 2 == 0 && px % 2 == 0 {
                    let ci = (py / 2) * (wu / 2) + (px / 2);
                    u[ci] = (128.0 - 0.148 * r - 0.291 * g + 0.439 * b).clamp(0.0, 255.0) as u8;
                    v[ci] = (128.0 + 0.439 * r - 0.368 * g - 0.071 * b).clamp(0.0, 255.0) as u8;
                }
            }
        }
        (y, u, v)
    }

    #[test]
    fn wait_ready_drains_obsolete_failure_before_loading_requested_model() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let settings = VideoFxSettings {
            enabled: true,
            backend: BackendChoice::Explicit(Backend::Wgpu),
            background: BackgroundMode::Color([0.0; 3]),
            ..Default::default()
        };
        let mut fx =
            PulseFxVideo::new(repo.join("web/samples/playground/weights"), settings, false);
        let (_, target) = TractTarget::from_request("mediapipe-landscape", 256, 144, None).unwrap();
        let (tx, rx) = mpsc::channel();
        fx.pending_load = Some(PendingLoad {
            generation: 0,
            target,
            rx,
        });
        let worker = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            tx.send(Err("obsolete target failed".into())).unwrap();
        });
        fx.wait_ready(256, 144).unwrap();
        worker.join().unwrap();
        assert_eq!(
            fx.loaded_target.as_ref().unwrap().model_id,
            "rvm"
        );
        assert_eq!(fx.segmenter.as_ref().unwrap().backend(), Backend::Wgpu);
        assert!(fx.failed_target.is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn explicit_metal_and_wgpu_switch_on_real_device() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let settings = VideoFxSettings {
            enabled: true,
            backend: BackendChoice::Explicit(Backend::Metal),
            background: BackgroundMode::Color([0.2, 0.3, 0.4]),
            ..Default::default()
        };
        let mut fx =
            PulseFxVideo::new(repo.join("web/samples/playground/weights"), settings, false);
        let y = vec![128; 256 * 144];
        let uv = vec![128; 256 * 144 / 2];
        let mut out_y = vec![0; y.len()];
        let mut out_uv = vec![0; uv.len()];
        for wanted in [Backend::Metal, Backend::Wgpu, Backend::Metal] {
            fx.handle().set_backend(BackendChoice::Explicit(wanted));
            let deadline = Instant::now() + std::time::Duration::from_secs(60);
            loop {
                let processed = fx
                    .process_nv12(&y, 256, &uv, 256, 256, 144, &mut out_y, &mut out_uv)
                    .unwrap();
                if processed && fx.stats().inference_backend == Some(wanted) {
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "backend switch timed out: {wanted}"
                );
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            assert!(fx.stats().backend_fallback.is_none());
        }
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
        fx.wait_ready(w, h).unwrap();
        assert!(
            fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
                .unwrap()
        );

        let fg_px = oy.iter().filter(|&&b| b > 128).count();
        let frac = fg_px as f32 / oy.len() as f32;
        println!(
            "MediaPipe mask coverage: {:.1}%, {:?}",
            frac * 100.0,
            fx.stats()
        );
        assert!(
            frac > 0.02 && frac < 0.98,
            "degenerate mask coverage: {frac}"
        );

        fx.handle()
            .set_background(BackgroundMode::Blur { strength: 32.0 });
        assert!(
            fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
                .unwrap()
        );
        let blur_stats = fx.stats();
        println!(
            "MediaPipe blur: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
            blur_stats.infer_ms,
            blur_stats.composite_ms,
            blur_stats.readback_ms,
            blur_stats.total_ms
        );

        fx.handle()
            .set_background(BackgroundMode::Color([0.0, 0.8, 0.2]));
        assert!(
            fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
                .unwrap()
        );
        let diff: u64 = y
            .iter()
            .zip(oy.iter())
            .map(|(&a, &b)| a.abs_diff(b) as u64)
            .sum();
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
        fx.wait_ready(w, h).unwrap();
        let mut sts = Vec::new();
        for _ in 0..5 {
            assert!(
                fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
                    .unwrap()
            );
            sts.push(fx.stats());
        }
        println!(
            "RVM fp16 {w}x{h} frame1: infer={:.2}ms total={:.2}ms | frame2: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms | frame5: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
            sts[0].infer_ms,
            sts[0].total_ms,
            sts[1].infer_ms,
            sts[1].composite_ms,
            sts[1].readback_ms,
            sts[1].total_ms,
            sts[4].infer_ms,
            sts[4].composite_ms,
            sts[4].readback_ms,
            sts[4].total_ms,
        );
        let diff: u64 = y
            .iter()
            .zip(oy.iter())
            .map(|(&a, &b)| a.abs_diff(b) as u64)
            .sum();
        assert!(diff > 500, "RVM blur did not alter frame pixels");

        // Also benchmark 1280x720 (720p) steady-state RVM latency.
        let resized =
            image::imageops::resize(&img, 1280, 720, image::imageops::FilterType::Triangle);
        let (w7, h7) = (1280u32, 720u32);
        let (y7, u7, v7) = rgba_to_i420(resized.as_raw(), w7, h7);
        let mut oy7 = vec![0u8; y7.len()];
        let mut ou7 = vec![0u8; u7.len()];
        let mut ov7 = vec![0u8; v7.len()];
        fx.wait_ready(w7, h7).unwrap();
        let mut sts7 = Vec::new();
        for _ in 0..5 {
            assert!(
                fx.process_i420(
                    &y7,
                    w7,
                    &u7,
                    w7 / 2,
                    &v7,
                    w7 / 2,
                    w7,
                    h7,
                    &mut oy7,
                    &mut ou7,
                    &mut ov7
                )
                .unwrap()
            );
            sts7.push(fx.stats());
        }
        println!(
            "RVM fp16 {w7}x{h7} frame1: infer={:.2}ms total={:.2}ms | frame2: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms | frame5: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
            sts7[0].infer_ms,
            sts7[0].total_ms,
            sts7[1].infer_ms,
            sts7[1].composite_ms,
            sts7[1].readback_ms,
            sts7[1].total_ms,
            sts7[4].infer_ms,
            sts7[4].composite_ms,
            sts7[4].readback_ms,
            sts7[4].total_ms,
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
        assert!(
            fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
                .unwrap()
        );

        let fg_px = oy.iter().filter(|&&b| b > 128).count();
        let frac = fg_px as f32 / oy.len() as f32;
        println!(
            "Apple Vision mask coverage: {:.1}%, {:?}",
            frac * 100.0,
            fx.stats()
        );
        assert!(
            frac > 0.02 && frac < 0.98,
            "degenerate Apple Vision mask coverage: {frac}"
        );

        fx.handle()
            .set_background(BackgroundMode::Blur { strength: 32.0 });
        assert!(
            fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
                .unwrap()
        );
        let st = fx.stats();
        println!(
            "Apple Vision blur: infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
            st.infer_ms, st.composite_ms, st.readback_ms, st.total_ms
        );
        let diff: u64 = y
            .iter()
            .zip(oy.iter())
            .map(|(&a, &b)| a.abs_diff(b) as u64)
            .sum();
        assert!(diff > 500, "Apple Vision blur did not alter frame pixels");

        // Benchmark 1280x720 with vImage downscale + Accelerate NV12 interleave.
        let resized =
            image::imageops::resize(&img, 1280, 720, image::imageops::FilterType::Triangle);
        let (w7, h7) = (1280u32, 720u32);
        let (y7, u7, v7) = rgba_to_i420(resized.as_raw(), w7, h7);
        let mut oy7 = vec![0u8; y7.len()];
        let mut ou7 = vec![0u8; u7.len()];
        let mut ov7 = vec![0u8; v7.len()];

        for (label, quality, refine) in [
            ("Fast+refine", AppleVisionQuality::Fast, true),
            ("Balanced", AppleVisionQuality::Balanced, false),
        ] {
            fx.handle()
                .set_engine(SegmentationEngine::AppleVision { quality });
            fx.handle().set_refine(refine);
            let mut last = fx.stats();
            for _ in 0..3 {
                assert!(
                    fx.process_i420(
                        &y7,
                        w7,
                        &u7,
                        w7 / 2,
                        &v7,
                        w7 / 2,
                        w7,
                        h7,
                        &mut oy7,
                        &mut ou7,
                        &mut ov7
                    )
                    .unwrap()
                );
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
                y[py * wu + px] =
                    (16.0 + 0.257 * r + 0.504 * g + 0.098 * b).clamp(0.0, 255.0) as u8;
                if py % 2 == 0 && px % 2 == 0 {
                    let ci = (py / 2) * wu + px;
                    uv[ci] = (128.0 - 0.148 * r - 0.291 * g + 0.439 * b).clamp(0.0, 255.0) as u8;
                    uv[ci + 1] =
                        (128.0 + 0.439 * r - 0.368 * g - 0.071 * b).clamp(0.0, 255.0) as u8;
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
        let resized =
            image::imageops::resize(&img, 1280, 720, image::imageops::FilterType::Triangle);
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
            fx.wait_ready(w, h).unwrap();
            let mut last = fx.stats();
            for _ in 0..4 {
                assert!(
                    fx.process_nv12(&y, w, &uv, w, w, h, &mut oy, &mut ouv)
                        .unwrap()
                );
                last = fx.stats();
            }
            println!(
                "NV12 RVM fp16 1280x720 (frame4): infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
                last.infer_ms, last.composite_ms, last.readback_ms, last.total_ms
            );
            let diff: u64 = y
                .iter()
                .zip(oy.iter())
                .map(|(&a, &b)| a.abs_diff(b) as u64)
                .sum();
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
                    assert!(
                        fx.process_nv12(&y, w, &uv, w, w, h, &mut oy, &mut ouv)
                            .unwrap()
                    );
                    last = fx.stats();
                }
                println!(
                    "NV12 Apple Vision {label} 1280x720 (frame3): infer={:.2}ms comp={:.2}ms read={:.2}ms total={:.2}ms",
                    last.infer_ms, last.composite_ms, last.readback_ms, last.total_ms
                );
                let diff: u64 = y
                    .iter()
                    .zip(oy.iter())
                    .map(|(&a, &b)| a.abs_diff(b) as u64)
                    .sum();
                assert!(
                    diff > 500,
                    "NV12 Apple Vision {label} blur did not alter frame pixels"
                );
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
        let resized =
            image::imageops::resize(&img, 1280, 720, image::imageops::FilterType::Triangle);
        let (w, h) = (1280u32, 720u32);
        let (y, uv) = rgba_to_nv12(resized.as_raw(), w, h);

        // Allocate an IOSurface NV12 input CVPixelBuffer and populate it once.
        let ctx = pulsefx_tract::shared_wgpu_context().unwrap();
        let mut interop = apple_metal::MetalCvInterop::new(ctx.device()).unwrap();
        let in_pb = interop.alloc_output_nv12(w, h).unwrap();
        unsafe extern "C" {
            fn CVPixelBufferLockBaseAddress(pb: *mut std::ffi::c_void, flags: u64) -> i32;
            fn CVPixelBufferUnlockBaseAddress(pb: *mut std::ffi::c_void, flags: u64) -> i32;
            fn CVPixelBufferGetBaseAddressOfPlane(
                pb: *mut std::ffi::c_void,
                plane: usize,
            ) -> *mut u8;
            fn CVPixelBufferGetBytesPerRowOfPlane(pb: *mut std::ffi::c_void, plane: usize)
            -> usize;
        }
        unsafe {
            assert_eq!(CVPixelBufferLockBaseAddress(in_pb, 0), 0);
            let dy = CVPixelBufferGetBaseAddressOfPlane(in_pb, 0);
            let dys = CVPixelBufferGetBytesPerRowOfPlane(in_pb, 0);
            for row in 0..h as usize {
                std::ptr::copy_nonoverlapping(
                    y[row * w as usize..].as_ptr(),
                    dy.add(row * dys),
                    w as usize,
                );
            }
            let duv = CVPixelBufferGetBaseAddressOfPlane(in_pb, 1);
            let duvs = CVPixelBufferGetBytesPerRowOfPlane(in_pb, 1);
            for row in 0..(h / 2) as usize {
                std::ptr::copy_nonoverlapping(
                    uv[row * w as usize..].as_ptr(),
                    duv.add(row * duvs),
                    w as usize,
                );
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
            fx.wait_ready(w, h).unwrap();
            let mut last_pb: *mut std::ffi::c_void = std::ptr::null_mut();
            for _ in 0..4 {
                if !last_pb.is_null() {
                    unsafe { apple_metal::cv_release(last_pb) };
                }
                last_pb = unsafe { fx.process_cv_pixel_buffer(in_pb) }
                    .unwrap()
                    .unwrap();
            }
            let st = fx.stats();
            assert_eq!(st.model_id, "rvm (R=0.4)");
            println!(
                "ZC-CVPB {} 1280x720 (frame4): infer={:.2}ms comp={:.2}ms wait={:.2}ms total={:.2}ms",
                st.model_id, st.infer_ms, st.composite_ms, st.readback_ms, st.total_ms
            );
            let diff = unsafe {
                apple_metal::with_locked_nv12_ro(last_pb, |oy, oys, _, _, ow, oh| {
                    let mut sum = 0u64;
                    for row in 0..oh as usize {
                        for col in 0..ow as usize {
                            sum += y[row * w as usize + col].abs_diff(oy[row * oys as usize + col])
                                as u64;
                        }
                    }
                    sum
                })
            }
            .unwrap();
            unsafe { apple_metal::cv_release(last_pb) };
            assert!(diff > 500, "ZC RVM blur did not alter pixels (diff={diff})");

            // Also verify explicit R=0.25 override reloads cleanly and runs faster.
            fx.handle().set_rvm_ratio(Some(0.25));
            fx.wait_ready(w, h).unwrap();
            let mut last_pb: *mut std::ffi::c_void = std::ptr::null_mut();
            for _ in 0..4 {
                if !last_pb.is_null() {
                    unsafe { apple_metal::cv_release(last_pb) };
                }
                last_pb = unsafe { fx.process_cv_pixel_buffer(in_pb) }
                    .unwrap()
                    .unwrap();
            }
            let st2 = fx.stats();
            assert_eq!(st2.model_id, "rvm (R=0.25)");
            println!(
                "ZC-CVPB {} 1280x720 (frame4): infer={:.2}ms comp={:.2}ms wait={:.2}ms total={:.2}ms",
                st2.model_id, st2.infer_ms, st2.composite_ms, st2.readback_ms, st2.total_ms
            );
            unsafe { apple_metal::cv_release(last_pb) };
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
                        unsafe { apple_metal::cv_release(last_pb) };
                    }
                    last_pb = unsafe { fx.process_cv_pixel_buffer(in_pb) }
                        .unwrap()
                        .unwrap();
                }
                let st = fx.stats();
                println!(
                    "ZC-CVPB Apple Vision {label} 1280x720 (frame3): infer={:.2}ms comp={:.2}ms wait={:.2}ms total={:.2}ms",
                    st.infer_ms, st.composite_ms, st.readback_ms, st.total_ms
                );
                let diff = unsafe {
                    apple_metal::with_locked_nv12_ro(last_pb, |oy, oys, _, _, ow, oh| {
                        let mut sum = 0u64;
                        for row in 0..oh as usize {
                            for col in 0..ow as usize {
                                sum += y[row * w as usize + col]
                                    .abs_diff(oy[row * oys as usize + col])
                                    as u64;
                            }
                        }
                        sum
                    })
                }
                .unwrap();
                unsafe { apple_metal::cv_release(last_pb) };
                assert!(
                    diff > 500,
                    "ZC Apple Vision {label} blur did not alter pixels (diff={diff})"
                );
            }
        }

        unsafe { apple_metal::cv_release(in_pb) };
    }

    #[test]
    fn default_video_model_matches_the_catalogue() {
        assert_eq!(VideoFxSettings::default().model_id, "rvm");
    }

    #[test]
    fn set_background_video_rejects_zero_sized_frames() {
        let mut fx = PulseFxVideo::new(PathBuf::new(), VideoFxSettings::default(), false);
        let err = fx
            .set_background_video(vec![(Vec::new(), 0, 0)])
            .unwrap_err();
        assert!(
            err.to_string()
                .contains("video background frames must be non-empty"),
            "{err}"
        );
        let err = fx
            .set_background_video(vec![(Vec::new(), 2, 0)])
            .unwrap_err();
        assert!(
            err.to_string()
                .contains("video background frames must be non-empty"),
            "{err}"
        );
        fx.set_background_video(vec![(vec![0u8; 16], 2, 2)]).unwrap();
    }

    #[test]
    fn changing_target_waits_for_worker_and_discards_stale_errors() {
        let mut fx = PulseFxVideo::new(PathBuf::new(), VideoFxSettings::default(), false);
        let (_, target) = TractTarget::from_request("mediapipe-landscape", 640, 480, None).unwrap();
        let (tx, rx) = mpsc::channel();
        fx.pending_load = Some(PendingLoad {
            generation: 0,
            target,
            rx,
        });
        fx.poll_tract_ready("rvm", 640, 480, None).unwrap();
        assert_eq!(
            fx.pending_load.as_ref().unwrap().target.model_id,
            "mediapipe-landscape"
        );
        tx.send(Err("obsolete load failure".into())).unwrap();
        fx.poll_tract_ready("rvm", 640, 480, None).unwrap();
        assert_eq!(fx.pending_load.as_ref().unwrap().target.model_id, "rvm");
    }

    #[test]
    fn async_load_passes_through_then_swaps_live() {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let weights = repo.join("web/samples/playground/weights");
        let still = repo.join("web/sdk/public/fixtures/still.jpg");
        if !weights.join("mediapipe_selfie_landscape.nnef.tgz").exists()
            || !weights.join("rvm_mobilenetv3_fp16.nnef.tgz").exists()
            || !still.exists()
        {
            eprintln!("skipping async load test: assets missing");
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
            background: BackgroundMode::Blur { strength: 24.0 },
            ..Default::default()
        };
        let mut fx = PulseFxVideo::new(&weights, settings, false);

        // First call must return immediately in passthrough mode while loading in the background.
        let t0 = Instant::now();
        let processed = fx
            .process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
            .unwrap();
        let first_call_ms = t0.elapsed().as_secs_f32() * 1000.0;
        assert!(
            !processed,
            "first call should pass raw frame through while loading"
        );
        assert!(
            first_call_ms < 50.0,
            "first call should not block on model load, took {first_call_ms:.1} ms"
        );
        let st = fx.stats();
        assert!(!st.enabled && st.loading && st.loading_model_id == "mediapipe-landscape");

        // Poll until background load completes.
        let deadline = Instant::now() + std::time::Duration::from_secs(30);
        let mut became_ready = false;
        while Instant::now() < deadline {
            if fx
                .process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
                .unwrap()
            {
                became_ready = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(
            became_ready,
            "mediapipe-landscape never finished background load"
        );
        let st = fx.stats();
        assert!(st.enabled && !st.loading && st.model_id == "mediapipe-landscape");

        // Live switch to RVM: must keep processing with mediapipe-landscape while RVM loads!
        fx.handle().set_model("rvm");
        let kept_running = fx
            .process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
            .unwrap();
        assert!(
            kept_running,
            "live model switch must keep previous model producing frames"
        );
        let st = fx.stats();
        assert!(st.enabled && st.loading && st.model_id == "mediapipe-landscape");
        assert!(st.loading_model_id.starts_with("rvm"));

        // Poll until RVM swaps in atomically.
        let deadline = Instant::now() + std::time::Duration::from_secs(30);
        let mut swapped = false;
        while Instant::now() < deadline {
            assert!(
                fx.process_i420(&y, w, &u, w / 2, &v, w / 2, w, h, &mut oy, &mut ou, &mut ov)
                    .unwrap()
            );
            let st = fx.stats();
            if !st.loading && st.model_id.starts_with("rvm") {
                swapped = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(swapped, "live switch to rvm did not complete");
    }
}
