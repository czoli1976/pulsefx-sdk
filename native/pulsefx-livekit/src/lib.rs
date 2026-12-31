//! LiveKit Rust SDK track processor adapters for PulseFX Native.

use std::path::Path;
use std::sync::{Arc, Mutex};

use anyhow::Result;
use livekit::webrtc::video_frame::{I420Buffer, NV12Buffer, VideoBuffer, VideoFrame};
use livekit::{AudioTrackProcessor, VideoTrackProcessor};
use pulsefx_audio::PulseFxAudio;

pub use pulsefx_audio::{PulseFxAudioHandle, audio_backends, default_audio_backend};
pub use pulsefx_core::{
    AudioFxStats, Backend, BackendChoice, BackendInfo, Dfn3Params, Dfn3Stage, VideoFxStats,
};
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub use pulsefx_video::apple_metal;
pub use pulsefx_video::{
    AppleVisionQuality, BackgroundMode, PulseFxVideo, PulseFxVideoHandle, SegmentationEngine,
    VideoFxSettings, apple_vision_supported, auto_rvm_ratio, default_video_backend, format_r,
    rvm_scale, video_backends,
};

/// Borrowed processed video frame handed to [`PreviewCallback`] without copying.
pub enum PreviewFrame<'a> {
    I420(&'a I420Buffer),
    Nv12(&'a NV12Buffer),
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    CvPixelBuffer(*mut std::ffi::c_void),
}

/// Optional callback receiving processed frames (e.g. for local preview).
pub type PreviewCallback = Arc<dyn Fn(PreviewFrame<'_>) + Send + Sync + 'static>;

pub struct PulseFxVideoProcessor {
    fx: Mutex<PulseFxVideo>,
    handle: PulseFxVideoHandle,
    on_frame: Option<PreviewCallback>,
}

impl PulseFxVideoProcessor {
    pub fn new(
        weights_dir: impl AsRef<Path>,
        initial: VideoFxSettings,
        verify_sha256: bool,
        on_frame: Option<PreviewCallback>,
    ) -> Self {
        let fx = PulseFxVideo::new(weights_dir.as_ref(), initial, verify_sha256);
        let handle = fx.handle();
        Self {
            fx: Mutex::new(fx),
            handle,
            on_frame,
        }
    }

    pub fn handle(&self) -> PulseFxVideoHandle {
        self.handle.clone()
    }
}

impl VideoTrackProcessor for PulseFxVideoProcessor {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    fn supports_cv_pixel_buffer(&self) -> bool {
        true
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    fn process_cv_pixel_buffer(
        &mut self,
        frame: VideoFrame<&livekit::webrtc::video_frame::native::NativeBuffer>,
    ) -> Result<Option<VideoFrame<livekit::webrtc::video_frame::native::NativeBuffer>>, String> {
        let in_pb = frame.buffer.get_cv_pixel_buffer();
        let settings = self.handle.settings();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            if let Some(cb) = &self.on_frame {
                cb(PreviewFrame::CvPixelBuffer(in_pb));
            }
            return Ok(None);
        }

        let fx = self.fx.get_mut().map_err(|_| "video processor mutex poisoned".to_string())?;
        match fx.process_cv_pixel_buffer(in_pb) {
            Ok(Some(out_pb)) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::CvPixelBuffer(out_pb));
                }
                let out_buf = unsafe {
                    livekit::webrtc::video_frame::native::NativeBuffer::from_cv_pixel_buffer(out_pb)
                };
                Ok(Some(VideoFrame {
                    rotation: frame.rotation,
                    timestamp_us: frame.timestamp_us,
                    buffer: out_buf,
                    frame_metadata: frame.frame_metadata,
                }))
            }
            Ok(None) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::CvPixelBuffer(in_pb));
                }
                Ok(None)
            }
            Err(e) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::CvPixelBuffer(in_pb));
                }
                Err(format!("{e:#}"))
            }
        }
    }

    fn supports_nv12(&self) -> bool {
        true
    }

    fn process_nv12(
        &mut self,
        frame: VideoFrame<&NV12Buffer>,
    ) -> Result<Option<VideoFrame<NV12Buffer>>, String> {
        let settings = self.handle.settings();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            if let Some(cb) = &self.on_frame {
                cb(PreviewFrame::Nv12(frame.buffer));
            }
            return Ok(None);
        }

        let w = frame.buffer.width();
        let h = frame.buffer.height();
        let (sy, suv) = frame.buffer.strides();
        let (y, uv) = frame.buffer.data();
        let mut out_buf = NV12Buffer::new(w, h);
        let (oy, ouv) = out_buf.data_mut();

        let fx = self.fx.get_mut().map_err(|_| "video processor mutex poisoned".to_string())?;
        match fx.process_nv12(y, sy, uv, suv, w, h, oy, ouv) {
            Ok(true) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::Nv12(&out_buf));
                }
                Ok(Some(VideoFrame {
                    rotation: frame.rotation,
                    timestamp_us: frame.timestamp_us,
                    buffer: out_buf,
                    frame_metadata: frame.frame_metadata,
                }))
            }
            Ok(false) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::Nv12(frame.buffer));
                }
                Ok(None)
            }
            Err(e) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::Nv12(frame.buffer));
                }
                Err(format!("{e:#}"))
            }
        }
    }

    fn process(&mut self, frame: VideoFrame<I420Buffer>) -> Result<VideoFrame<I420Buffer>, String> {
        let settings = self.handle.settings();
        if !settings.enabled || matches!(settings.background, BackgroundMode::None) {
            if let Some(cb) = &self.on_frame {
                cb(PreviewFrame::I420(&frame.buffer));
            }
            return Ok(frame);
        }

        let w = frame.buffer.width();
        let h = frame.buffer.height();
        let (sy, su, sv) = frame.buffer.strides();
        let (y, u, v) = frame.buffer.data();
        let mut out_buf = I420Buffer::new(w, h);
        let (oy, ou, ov) = out_buf.data_mut();

        let fx = self.fx.get_mut().map_err(|_| "video processor mutex poisoned".to_string())?;
        match fx.process_i420(y, sy, u, su, v, sv, w, h, oy, ou, ov) {
            Ok(true) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::I420(&out_buf));
                }
                Ok(VideoFrame {
                    rotation: frame.rotation,
                    timestamp_us: frame.timestamp_us,
                    buffer: out_buf,
                    frame_metadata: frame.frame_metadata,
                })
            }
            Ok(false) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::I420(&frame.buffer));
                }
                Ok(frame)
            }
            Err(e) => {
                if let Some(cb) = &self.on_frame {
                    cb(PreviewFrame::I420(&frame.buffer));
                }
                Err(format!("{e:#}"))
            }
        }
    }
}

pub struct PulseFxAudioProcessor {
    fx: Mutex<PulseFxAudio>,
    handle: PulseFxAudioHandle,
}

impl PulseFxAudioProcessor {
    pub fn from_weights_dir(
        weights_dir: impl AsRef<Path>,
        model_id: &str,
        verify_sha256: bool,
    ) -> Result<Self> {
        Self::from_weights_dir_on(weights_dir, model_id, verify_sha256, BackendChoice::Auto)
    }

    /// Same, on a backend from [`audio_backends`].
    pub fn from_weights_dir_on(
        weights_dir: impl AsRef<Path>,
        model_id: &str,
        verify_sha256: bool,
        backend: impl Into<BackendChoice>,
    ) -> Result<Self> {
        let fx = PulseFxAudio::from_weights_dir_on(
            weights_dir.as_ref(),
            model_id,
            verify_sha256,
            backend,
        )?;
        let handle = fx.handle();
        Ok(Self {
            fx: Mutex::new(fx),
            handle,
        })
    }

    pub fn handle(&self) -> PulseFxAudioHandle {
        self.handle.clone()
    }
}

impl AudioTrackProcessor for PulseFxAudioProcessor {
    fn process_f32(&mut self, samples: &mut [f32]) -> Result<(), String> {
        let fx = self.fx.get_mut().map_err(|_| "audio processor mutex poisoned".to_string())?;
        fx.process_frame_in_place(samples)
            .map_err(|e| format!("{e:#}"))
    }
}
