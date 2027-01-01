//! Optional Apple Vision (`VNGeneratePersonSegmentationRequest`) engine for iOS 15+ / macOS 12+.
//!
//! Portable enums live here unconditionally; the Objective-C/CoreVideo runner is compiled
//! only when targeting iOS or macOS with Cargo feature `apple-vision`.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AppleVisionQuality {
    Fast,
    #[default]
    Balanced,
    Accurate,
}

impl AppleVisionQuality {
    pub fn as_i32(self) -> i32 {
        match self {
            Self::Fast => 0,
            Self::Balanced => 1,
            Self::Accurate => 2,
        }
    }

    pub fn backend_name(self) -> &'static str {
        match self {
            Self::Fast => "apple-vision-fast",
            Self::Balanced => "apple-vision-balanced",
            Self::Accurate => "apple-vision-accurate",
        }
    }

    pub fn model_id(self) -> &'static str {
        self.backend_name()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SegmentationEngine {
    #[default]
    TractWgpu,
    AppleVision {
        quality: AppleVisionQuality,
    },
}

/// Returns `true` when this build includes the Apple Vision segmentation backend.
pub fn apple_vision_supported() -> bool {
    cfg!(all(
        any(target_os = "ios", target_os = "macos"),
        feature = "apple-vision"
    ))
}

#[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
mod native {
    use std::ffi::c_void;
    use std::slice;

    use anyhow::{Result, bail};

    use super::AppleVisionQuality;

    unsafe extern "C" {
        fn pfx_vision_create(quality_level: i32) -> *mut c_void;
        fn pfx_vision_destroy(handle: *mut c_void);
        fn pfx_vision_segment_i420(
            handle: *mut c_void,
            y: *const u8,
            y_stride: u32,
            u: *const u8,
            u_stride: u32,
            v: *const u8,
            v_stride: u32,
            width: u32,
            height: u32,
            cg_orientation: u32,
            out_mask: *mut *const u8,
            out_w: *mut u32,
            out_h: *mut u32,
        ) -> i32;
        fn pfx_vision_segment_nv12(
            handle: *mut c_void,
            y: *const u8,
            y_stride: u32,
            uv: *const u8,
            uv_stride: u32,
            width: u32,
            height: u32,
            cg_orientation: u32,
            out_mask: *mut *const u8,
            out_w: *mut u32,
            out_h: *mut u32,
        ) -> i32;
        fn pfx_vision_segment_cvpb(
            handle: *mut c_void,
            in_cvpb: *mut c_void,
            cg_orientation: u32,
            out_mask_cvpb: *mut *mut c_void,
            out_w: *mut u32,
            out_h: *mut u32,
        ) -> i32;
    }

    pub(crate) struct AppleVisionSegmenter {
        raw: *mut c_void,
        quality: AppleVisionQuality,
        device: wgpu::Device,
        queue: wgpu::Queue,
        mask_tex: Option<(u32, u32, wgpu::Texture, wgpu::TextureView)>,
    }

    // The underlying handle owns no thread-local state and is only accessed via `&mut self`.
    unsafe impl Send for AppleVisionSegmenter {}

    impl Drop for AppleVisionSegmenter {
        fn drop(&mut self) {
            if !self.raw.is_null() {
                unsafe { pfx_vision_destroy(self.raw) };
                self.raw = std::ptr::null_mut();
            }
        }
    }

    impl AppleVisionSegmenter {
        pub fn new(
            quality: AppleVisionQuality,
            device: wgpu::Device,
            queue: wgpu::Queue,
        ) -> Result<Self> {
            let raw = unsafe { pfx_vision_create(quality.as_i32()) };
            if raw.is_null() {
                bail!(
                    "Apple Vision VNGeneratePersonSegmentationRequest requires iOS 15+ or macOS 12+"
                );
            }
            Ok(Self {
                raw,
                quality,
                device,
                queue,
                mask_tex: None,
            })
        }

        pub fn quality(&self) -> AppleVisionQuality {
            self.quality
        }

        pub fn backend_name(&self) -> &'static str {
            self.quality.backend_name()
        }

        #[allow(clippy::too_many_arguments)]
        pub fn infer_i420_to_mask(
            &mut self,
            y: &[u8],
            y_stride: u32,
            u: &[u8],
            u_stride: u32,
            v: &[u8],
            v_stride: u32,
            width: u32,
            height: u32,
            cg_orientation: u32,
        ) -> Result<(u32, u32)> {
            crate::frame::dimensions(width, height)?;
            crate::frame::plane(y.len(), y_stride, width, height)?;
            crate::frame::plane(u.len(), u_stride, width / 2, height / 2)?;
            crate::frame::plane(v.len(), v_stride, width / 2, height / 2)?;
            let mut out_ptr: *const u8 = std::ptr::null();
            let mut mw: u32 = 0;
            let mut mh: u32 = 0;

            let rc = unsafe {
                pfx_vision_segment_i420(
                    self.raw,
                    y.as_ptr(),
                    y_stride,
                    u.as_ptr(),
                    u_stride,
                    v.as_ptr(),
                    v_stride,
                    width,
                    height,
                    cg_orientation,
                    &mut out_ptr,
                    &mut mw,
                    &mut mh,
                )
            };
            if rc != 0 || out_ptr.is_null() || mw == 0 || mh == 0 {
                bail!("Apple Vision segmentation failed (code {rc})");
            }
            self.upload_mask(out_ptr, mw, mh);
            Ok((mw, mh))
        }

        #[allow(clippy::too_many_arguments)]
        pub fn infer_nv12_to_mask(
            &mut self,
            y: &[u8],
            y_stride: u32,
            uv: &[u8],
            uv_stride: u32,
            width: u32,
            height: u32,
            cg_orientation: u32,
        ) -> Result<(u32, u32)> {
            crate::frame::dimensions(width, height)?;
            crate::frame::plane(y.len(), y_stride, width, height)?;
            crate::frame::plane(uv.len(), uv_stride, width, height / 2)?;
            let mut out_ptr: *const u8 = std::ptr::null();
            let mut mw: u32 = 0;
            let mut mh: u32 = 0;

            let rc = unsafe {
                pfx_vision_segment_nv12(
                    self.raw,
                    y.as_ptr(),
                    y_stride,
                    uv.as_ptr(),
                    uv_stride,
                    width,
                    height,
                    cg_orientation,
                    &mut out_ptr,
                    &mut mw,
                    &mut mh,
                )
            };
            if rc != 0 || out_ptr.is_null() || mw == 0 || mh == 0 {
                bail!("Apple Vision NV12 segmentation failed (code {rc})");
            }
            self.upload_mask(out_ptr, mw, mh);
            Ok((mw, mh))
        }

        /// Zero-copy Vision run on an `IOSurface` `CVPixelBufferRef`.
        /// Returns a retained (`+1`) `OneComponent8` mask `CVPixelBufferRef` and `(mw, mh)`.
        /// # Safety
        /// `in_cvpb` must remain a live CVPixelBuffer throughout this call.
        /// The returned buffer transfers one owned retain to the caller.
        pub unsafe fn infer_cvpb_to_mask_cvpb(
            &mut self,
            in_cvpb: *mut c_void,
            cg_orientation: u32,
        ) -> Result<(*mut c_void, u32, u32)> {
            let mut out_pb: *mut c_void = std::ptr::null_mut();
            let mut mw: u32 = 0;
            let mut mh: u32 = 0;
            let rc = unsafe {
                pfx_vision_segment_cvpb(
                    self.raw,
                    in_cvpb,
                    cg_orientation,
                    &mut out_pb,
                    &mut mw,
                    &mut mh,
                )
            };
            if rc != 0 || out_pb.is_null() || mw == 0 || mh == 0 {
                bail!("Apple Vision CVPixelBuffer segmentation failed (code {rc})");
            }
            Ok((out_pb, mw, mh))
        }

        fn upload_mask(&mut self, out_ptr: *const u8, mw: u32, mh: u32) {
            let mask_bytes = unsafe { slice::from_raw_parts(out_ptr, (mw * mh) as usize) };
            let need_recreate = self
                .mask_tex
                .as_ref()
                .is_none_or(|(tw, th, _, _)| *tw != mw || *th != mh);
            if need_recreate {
                let tex = self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("pulsefx-vision-mask"),
                    size: wgpu::Extent3d {
                        width: mw,
                        height: mh,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::R8Unorm,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                    view_formats: &[],
                    texture_binding_view_dimension: None,
                });
                let view = tex.create_view(&wgpu::TextureViewDescriptor::default());
                self.mask_tex = Some((mw, mh, tex, view));
            }

            let (_, _, tex, _) = self.mask_tex.as_ref().unwrap();
            self.queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                mask_bytes,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(mw),
                    rows_per_image: Some(mh),
                },
                wgpu::Extent3d {
                    width: mw,
                    height: mh,
                    depth_or_array_layers: 1,
                },
            );
        }

        pub fn mask_view(&self) -> &wgpu::TextureView {
            &self.mask_tex.as_ref().expect("mask not yet inferred").3
        }
    }
}

#[cfg(all(any(target_os = "ios", target_os = "macos"), feature = "apple-vision"))]
pub(crate) use native::AppleVisionSegmenter;

impl SegmentationEngine {
    #[allow(non_upper_case_globals)]
    pub const Tract: Self = Self::TractWgpu;
}
