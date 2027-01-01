//! Zero-copy Apple `IOSurface` / `CVPixelBuffer` ↔ `wgpu` Metal texture interop.
//!
//! Uses `CVMetalTextureCache` to bind NV12 Y/UV planes and Apple Vision output masks
//! directly as `wgpu::Texture`s on the shared Metal device — zero staging buffers,
//! zero `map_async`, zero CPU pixel copies.

use std::ffi::c_void;

use anyhow::{Result, bail};
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2_metal::{MTLTexture, MTLTextureType};

unsafe extern "C" {
    fn pfx_metal_cache_create(mtl_device: *mut c_void) -> *mut c_void;
    fn pfx_metal_cache_destroy(cache: *mut c_void);
    fn pfx_metal_cache_flush(cache: *mut c_void);
    fn pfx_metal_wrap_plane(
        cache: *mut c_void,
        cv_pixel_buffer: *mut c_void,
        plane_index: usize,
        is_rg8: i32,
        width: u32,
        height: u32,
        out_cv_tex: *mut *mut c_void,
        out_mtl_tex: *mut *mut c_void,
    ) -> i32;
    fn pfx_cf_release(cf_ref: *mut c_void);
    fn pfx_cv_pool_create(width: u32, height: u32) -> *mut c_void;
    fn pfx_cv_pool_alloc(pool: *mut c_void) -> *mut c_void;
    fn pfx_cv_pool_destroy(pool: *mut c_void);
    fn pfx_cv_pixel_buffer_info(
        pb: *mut c_void,
        out_w: *mut u32,
        out_h: *mut u32,
        out_is_nv12: *mut u32,
    ) -> i32;
    fn pfx_cv_retain(pb: *mut c_void) -> *mut c_void;
    fn pfx_cv_release(pb: *mut c_void);
    fn pfx_cv_lock_nv12_ro(
        pb: *mut c_void,
        y: *mut *const u8,
        y_stride: *mut u32,
        uv: *mut *const u8,
        uv_stride: *mut u32,
        w: *mut u32,
        h: *mut u32,
    ) -> i32;
    fn pfx_cv_unlock_ro(pb: *mut c_void);
}

/// Inspect a `CVPixelBufferRef`: returns `(width, height, is_nv12)`.
#[allow(clippy::not_unsafe_ptr_arg_deref)]
/// # Safety
/// The pointer must reference a live CVPixelBuffer for this call. Retain/release
/// callers must also balance ownership; release consumes one owned reference.
pub unsafe fn cv_pixel_buffer_info(pb: *mut c_void) -> Result<(u32, u32, bool)> {
    let (mut w, mut h, mut is_nv12) = (0u32, 0u32, 0u32);
    let rc = unsafe { pfx_cv_pixel_buffer_info(pb, &mut w, &mut h, &mut is_nv12) };
    if rc != 0 {
        bail!("invalid CVPixelBuffer (code {rc})");
    }
    Ok((w, h, is_nv12 != 0))
}

/// Retain a `CVPixelBufferRef` (+1).
#[allow(clippy::not_unsafe_ptr_arg_deref)]
/// # Safety
/// The pointer must reference a live CVPixelBuffer for this call. Retain/release
/// callers must also balance ownership; release consumes one owned reference.
pub unsafe fn cv_retain(pb: *mut c_void) -> *mut c_void {
    unsafe { pfx_cv_retain(pb) }
}

/// Release a `CVPixelBufferRef` (-1).
#[allow(clippy::not_unsafe_ptr_arg_deref)]
/// # Safety
/// The pointer must reference a live CVPixelBuffer for this call. Retain/release
/// callers must also balance ownership; release consumes one owned reference.
pub unsafe fn cv_release(pb: *mut c_void) {
    unsafe { pfx_cv_release(pb) }
}

/// Borrow NV12 planes of a `CVPixelBufferRef` read-only for the duration of `f` (e.g. UI preview).
#[allow(clippy::not_unsafe_ptr_arg_deref)]
/// # Safety
/// The pointer must reference a live CVPixelBuffer for this call. Retain/release
/// callers must also balance ownership; release consumes one owned reference.
pub unsafe fn with_locked_nv12_ro<R>(
    pb: *mut c_void,
    f: impl FnOnce(&[u8], u32, &[u8], u32, u32, u32) -> R,
) -> Result<R> {
    struct UnlockGuard(*mut c_void);
    impl Drop for UnlockGuard {
        fn drop(&mut self) {
            unsafe { pfx_cv_unlock_ro(self.0) };
        }
    }

    let mut y_ptr: *const u8 = std::ptr::null();
    let mut uv_ptr: *const u8 = std::ptr::null();
    let (mut y_stride, mut uv_stride, mut w, mut h) = (0u32, 0u32, 0u32, 0u32);
    let rc = unsafe {
        pfx_cv_lock_nv12_ro(
            pb,
            &mut y_ptr,
            &mut y_stride,
            &mut uv_ptr,
            &mut uv_stride,
            &mut w,
            &mut h,
        )
    };
    if rc != 0 {
        bail!("failed to lock NV12 CVPixelBuffer read-only (code {rc})");
    }
    let _unlock = UnlockGuard(pb);
    if y_ptr.is_null() || uv_ptr.is_null() {
        bail!("NV12 CVPixelBuffer plane base address is null");
    }
    let y_len = (y_stride as usize) * (h as usize);
    let uv_len = (uv_stride as usize) * (h.div_ceil(2) as usize);
    let res = unsafe {
        let y = std::slice::from_raw_parts(y_ptr, y_len);
        let uv = std::slice::from_raw_parts(uv_ptr, uv_len);
        f(y, y_stride, uv, uv_stride, w, h)
    };
    Ok(res)
}

pub(crate) struct MetalCvInterop {
    cache: *mut c_void,
    pool: Option<(u32, u32, *mut c_void)>,
}

unsafe impl Send for MetalCvInterop {}

impl Drop for MetalCvInterop {
    fn drop(&mut self) {
        if let Some((_, _, pool)) = self.pool.take() {
            unsafe { pfx_cv_pool_destroy(pool) };
        }
        if !self.cache.is_null() {
            unsafe { pfx_metal_cache_destroy(self.cache) };
            self.cache = std::ptr::null_mut();
        }
    }
}

impl MetalCvInterop {
    pub fn new(device: &wgpu::Device) -> Result<Self> {
        let cache = unsafe {
            let Some(hal_dev) = device.as_hal::<wgpu::hal::api::Metal>() else {
                bail!("wgpu device is not backed by Metal");
            };
            let raw_mtl = Retained::as_ptr(hal_dev.raw_device()) as *mut c_void;
            pfx_metal_cache_create(raw_mtl)
        };
        if cache.is_null() {
            bail!("CVMetalTextureCacheCreate failed");
        }
        Ok(Self { cache, pool: None })
    }

    /// Wrap one plane of an `IOSurface`-backed `CVPixelBuffer` as a `wgpu::Texture` without copying.
    ///
    /// When `retain_pb_first` is `true`, retains `pb` and releases it when the texture drops.
    /// When `release_pb_on_drop` is `true` and `retain_pb_first` is `false`, takes ownership
    /// of the caller's `+1` retain count on `pb`.
    #[allow(clippy::too_many_arguments)]
    pub fn wrap_plane(
        &self,
        device: &wgpu::Device,
        pb: *mut c_void,
        plane: usize,
        format: wgpu::TextureFormat,
        width: u32,
        height: u32,
        usage: wgpu::TextureUsages,
        initial_state: wgpu::wgt::TextureUses,
        retain_pb_first: bool,
        release_pb_on_drop: bool,
    ) -> Result<(wgpu::Texture, wgpu::TextureView)> {
        let is_rg8 = match format {
            wgpu::TextureFormat::R8Unorm => 0,
            wgpu::TextureFormat::Rg8Unorm => 1,
            other => bail!("unsupported CVMetalTexture plane format {other:?}"),
        };
        if retain_pb_first {
            unsafe { pfx_cv_retain(pb) };
        }
        let mut cv_tex_ptr: *mut c_void = std::ptr::null_mut();
        let mut mtl_ptr: *mut c_void = std::ptr::null_mut();
        let rc = unsafe {
            pfx_metal_wrap_plane(
                self.cache,
                pb,
                plane,
                is_rg8,
                width,
                height,
                &mut cv_tex_ptr,
                &mut mtl_ptr,
            )
        };
        if rc != 0 || cv_tex_ptr.is_null() || mtl_ptr.is_null() {
            if retain_pb_first || release_pb_on_drop {
                unsafe { pfx_cv_release(pb) };
            }
            bail!("CVMetalTextureCacheCreateTextureFromImage failed (code {rc})");
        }

        let cv_tex_addr = cv_tex_ptr as usize;
        let pb_addr = pb as usize;
        let do_release_pb = retain_pb_first || release_pb_on_drop;
        let drop_cb = Box::new(move || unsafe {
            pfx_cf_release(cv_tex_addr as *mut c_void);
            if do_release_pb {
                pfx_cv_release(pb_addr as *mut c_void);
            }
        });

        let tex = unsafe {
            let mtl_tex: Retained<ProtocolObject<dyn MTLTexture>> =
                Retained::from_raw(mtl_ptr as *mut ProtocolObject<dyn MTLTexture>)
                    .expect("CVMetalTextureGetTexture returned null");
            let hal_tex = wgpu::hal::metal::Device::texture_from_raw(
                mtl_tex,
                format,
                MTLTextureType::Type2D,
                1,
                1,
                wgpu::hal::CopyExtent {
                    width,
                    height,
                    depth: 1,
                },
                Some(drop_cb),
            );
            device.create_texture_from_hal::<wgpu::hal::api::Metal>(
                hal_tex,
                &wgpu::TextureDescriptor {
                    label: Some("pulsefx-cv-plane"),
                    size: wgpu::Extent3d {
                        width,
                        height,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format,
                    usage,
                    view_formats: &[],
                    texture_binding_view_dimension: None,
                },
                initial_state,
                true,
            )
        };
        let view = tex.create_view(&wgpu::TextureViewDescriptor::default());
        Ok((tex, view))
    }

    /// Allocate a pooled `IOSurface` NV12 `CVPixelBufferRef` (`+1` retain owned by caller).
    pub fn alloc_output_nv12(&mut self, width: u32, height: u32) -> Result<*mut c_void> {
        let need_new = self
            .pool
            .is_none_or(|(pw, ph, _)| pw != width || ph != height);
        if need_new {
            if let Some((_, _, old)) = self.pool.take() {
                unsafe { pfx_cv_pool_destroy(old) };
            }
            let p = unsafe { pfx_cv_pool_create(width, height) };
            if p.is_null() {
                bail!("CVPixelBufferPoolCreate({width}x{height}) failed");
            }
            self.pool = Some((width, height, p));
        }
        let (_, _, pool) = self.pool.unwrap();
        let pb = unsafe { pfx_cv_pool_alloc(pool) };
        if pb.is_null() {
            bail!("CVPixelBufferPoolCreatePixelBuffer({width}x{height}) failed");
        }
        Ok(pb)
    }

    pub fn flush(&self) {
        unsafe { pfx_metal_cache_flush(self.cache) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    unsafe extern "C" {
        fn CVPixelBufferCreate(
            allocator: *const c_void,
            width: usize,
            height: usize,
            format: u32,
            attributes: *const c_void,
            output: *mut *mut c_void,
        ) -> i32;
    }
    #[test]
    fn nv12_range_is_preserved_at_the_ffi_boundary() {
        for (format, supported) in [
            (u32::from_be_bytes(*b"420v"), true),
            (u32::from_be_bytes(*b"420f"), false),
        ] {
            let mut pb = std::ptr::null_mut();
            unsafe {
                assert_eq!(
                    CVPixelBufferCreate(std::ptr::null(), 4, 4, format, std::ptr::null(), &mut pb),
                    0
                );
                let info = cv_pixel_buffer_info(pb);
                cv_release(pb);
                assert_eq!(info.unwrap(), (4, 4, supported));
            }
        }
    }
}
