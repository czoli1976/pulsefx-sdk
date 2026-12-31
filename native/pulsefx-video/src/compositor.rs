//! Native `wgpu` compositor sharing `tract-wgpu`'s `Device` and `Queue`.
//!
//! Uses the canonical WGSL shaders from `shared/shaders/`.

use std::sync::Arc;

use anyhow::{Result, bail};
use bytemuck::{Pod, Zeroable};

const SHADER_YUV_TO_RGBA: &str = include_str!("../../../shared/shaders/yuv_to_rgba.wgsl");
const SHADER_NV12_TO_RGBA: &str = include_str!("../../../shared/shaders/nv12_to_rgba.wgsl");
const SHADER_DOWNSAMPLE: &str = include_str!("../../../shared/shaders/downsample.wgsl");
const SHADER_MASKED_BLUR: &str = include_str!("../../../shared/shaders/masked_blur.wgsl");
const SHADER_COMPOSITE: &str = include_str!("../../../shared/shaders/composite.wgsl");
const SHADER_RGBA_TO_YUV: &str = include_str!("../../../shared/shaders/rgba_to_yuv.wgsl");
const SHADER_RGBA_TO_NV12: &str = include_str!("../../../shared/shaders/rgba_to_nv12.wgsl");
const SHADER_RGBA_TO_NV12_Y: &str = include_str!("../../../shared/shaders/rgba_to_nv12_y.wgsl");
const SHADER_RGBA_TO_NV12_UV: &str = include_str!("../../../shared/shaders/rgba_to_nv12_uv.wgsl");

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct DownUniform {
    window: [f32; 2],
    pad: [f32; 2],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct BlurUniform {
    step: [f32; 2],
    sigma: f32,
    radius: f32,
    divide: f32,
    pad: [f32; 3],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct CompositeUniform {
    colour: [f32; 4],
    mask_texel: [f32; 2],
    mode: u32,
    refine: u32,
    harmon: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct YuvPackDims {
    width: u32,
    height: u32,
    y_bytes: u32,
    uv_bytes: u32,
}

#[derive(Clone, Copy, Debug)]
pub struct BlurPlan {
    pub scale: f32,
    pub sigma: f32,
    pub radius: f32,
}

/// Matches `web/sdk/pulsefx-compositor/blur-plan.mjs`.
pub fn blur_plan(strength_px: f32) -> BlurPlan {
    let output_sigma = strength_px.clamp(20.0, 48.0);
    let t = (output_sigma - 20.0) / (48.0 - 20.0);
    let sigma = 5.0 + t * (6.0 - 5.0);
    let scale = output_sigma / sigma;
    let radius = (sigma * 2.0).round().min(12.0);
    BlurPlan { scale, sigma, radius }
}

fn create_rgba_tex(
    device: &wgpu::Device,
    label: &str,
    width: u32,
    height: u32,
    extra_usage: wgpu::TextureUsages,
) -> (wgpu::Texture, wgpu::TextureView) {
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d {
            width: width.max(1),
            height: height.max(1),
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING
            | wgpu::TextureUsages::RENDER_ATTACHMENT
            | wgpu::TextureUsages::COPY_DST
            | wgpu::TextureUsages::COPY_SRC
            | extra_usage,
        view_formats: &[],
        texture_binding_view_dimension: None,
    });
    let view = tex.create_view(&wgpu::TextureViewDescriptor::default());
    (tex, view)
}

fn create_r8_tex(
    device: &wgpu::Device,
    label: &str,
    width: u32,
    height: u32,
) -> (wgpu::Texture, wgpu::TextureView) {
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d {
            width: width.max(1),
            height: height.max(1),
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
    (tex, view)
}

fn create_rg8_tex(
    device: &wgpu::Device,
    label: &str,
    width: u32,
    height: u32,
) -> (wgpu::Texture, wgpu::TextureView) {
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d {
            width: width.max(1),
            height: height.max(1),
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rg8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
        texture_binding_view_dimension: None,
    });
    let view = tex.create_view(&wgpu::TextureViewDescriptor::default());
    (tex, view)
}

struct FrameTargets {
    width: u32,
    height: u32,
    y_tex: wgpu::Texture,
    y_view: wgpu::TextureView,
    u_tex: wgpu::Texture,
    u_view: wgpu::TextureView,
    v_tex: wgpu::Texture,
    v_view: wgpu::TextureView,
    uv_tex: wgpu::Texture,
    uv_view: wgpu::TextureView,
    cam_tex: wgpu::Texture,
    cam_view: wgpu::TextureView,
    out_tex: wgpu::Texture,
    out_view: wgpu::TextureView,
    blur_w: u32,
    blur_h: u32,
    blur_a_tex: wgpu::Texture,
    blur_a_view: wgpu::TextureView,
    blur_b_tex: wgpu::Texture,
    blur_b_view: wgpu::TextureView,
    i420_gpu_buf: wgpu::Buffer,
    i420_read_buf: wgpu::Buffer,
    i420_bytes: u64,
    packed_bytes: u64,
}

pub struct GpuCompositor {
    device: wgpu::Device,
    queue: wgpu::Queue,
    sampler: wgpu::Sampler,
    yuv_bgl: wgpu::BindGroupLayout,
    yuv_pipe: wgpu::RenderPipeline,
    nv12_bgl: wgpu::BindGroupLayout,
    nv12_pipe: wgpu::RenderPipeline,
    down_bgl: wgpu::BindGroupLayout,
    down_pipe: wgpu::RenderPipeline,
    blur_bgl: wgpu::BindGroupLayout,
    blur_pipe: wgpu::RenderPipeline,
    comp_bgl: wgpu::BindGroupLayout,
    comp_pipe: wgpu::RenderPipeline,
    pack_bgl: wgpu::BindGroupLayout,
    pack_pipe: wgpu::ComputePipeline,
    pack_nv12_pipe: wgpu::ComputePipeline,
    out_nv12_bgl: wgpu::BindGroupLayout,
    out_y_pipe: wgpu::RenderPipeline,
    out_uv_pipe: wgpu::RenderPipeline,
    down_ubo: wgpu::Buffer,
    blur_h_ubo: wgpu::Buffer,
    blur_v_ubo: wgpu::Buffer,
    comp_ubo: wgpu::Buffer,
    pack_ubo: wgpu::Buffer,
    fallback_bg_view: wgpu::TextureView,
    image_bg: Option<(wgpu::Texture, wgpu::TextureView, [f32; 3])>,
    model_in: Option<(u32, u32, wgpu::Texture, wgpu::TextureView)>,
    targets: Option<FrameTargets>,
}

unsafe impl Send for GpuCompositor {}

impl GpuCompositor {
    pub fn new(device: wgpu::Device, queue: wgpu::Queue) -> Self {
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("pulsefx-linear"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            ..Default::default()
        });

        let tex_entry = |binding| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };
        let samp_entry = wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
            count: None,
        };
        let ubo_entry = |binding| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        };

        let make_render_pipe_fmt = |label: &str,
                                    wgsl: &str,
                                    bgl: &wgpu::BindGroupLayout,
                                    format: wgpu::TextureFormat|
         -> wgpu::RenderPipeline {
            let sm = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some(label),
                source: wgpu::ShaderSource::Wgsl(wgsl.into()),
            });
            let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some(label),
                bind_group_layouts: &[Some(bgl)],
                immediate_size: 0,
            });
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: &sm,
                    entry_point: Some("vs"),
                    buffers: &[],
                    compilation_options: Default::default(),
                },
                fragment: Some(wgpu::FragmentState {
                    module: &sm,
                    entry_point: Some("fs"),
                    targets: &[Some(wgpu::ColorTargetState {
                        format,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                    compilation_options: Default::default(),
                }),
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        let make_render_pipe =
            |label: &str, wgsl: &str, bgl: &wgpu::BindGroupLayout| -> wgpu::RenderPipeline {
                make_render_pipe_fmt(label, wgsl, bgl, wgpu::TextureFormat::Rgba8Unorm)
            };

        let yuv_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("pulsefx-yuv-bgl"),
            entries: &[samp_entry, tex_entry(1), tex_entry(2), tex_entry(3)],
        });
        let yuv_pipe = make_render_pipe("pulsefx-yuv", SHADER_YUV_TO_RGBA, &yuv_bgl);

        let nv12_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("pulsefx-nv12-bgl"),
            entries: &[samp_entry, tex_entry(1), tex_entry(2)],
        });
        let nv12_pipe = make_render_pipe("pulsefx-nv12", SHADER_NV12_TO_RGBA, &nv12_bgl);

        let down_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("pulsefx-down-bgl"),
            entries: &[samp_entry, tex_entry(1), tex_entry(2), ubo_entry(3)],
        });
        let down_pipe = make_render_pipe("pulsefx-down", SHADER_DOWNSAMPLE, &down_bgl);

        let blur_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("pulsefx-blur-bgl"),
            entries: &[samp_entry, tex_entry(1), ubo_entry(2)],
        });
        let blur_pipe = make_render_pipe("pulsefx-blur", SHADER_MASKED_BLUR, &blur_bgl);

        let comp_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("pulsefx-comp-bgl"),
            entries: &[samp_entry, tex_entry(1), tex_entry(2), tex_entry(3), ubo_entry(4)],
        });
        let comp_pipe = make_render_pipe("pulsefx-comp", SHADER_COMPOSITE, &comp_bgl);

        let pack_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("pulsefx-pack-bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: false },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let pack_sm = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("pulsefx-pack"),
            source: wgpu::ShaderSource::Wgsl(SHADER_RGBA_TO_YUV.into()),
        });
        let pack_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("pulsefx-pack"),
            bind_group_layouts: &[Some(&pack_bgl)],
            immediate_size: 0,
        });
        let pack_pipe = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("pulsefx-pack"),
            layout: Some(&pack_layout),
            module: &pack_sm,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        let pack_nv12_sm = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("pulsefx-pack-nv12"),
            source: wgpu::ShaderSource::Wgsl(SHADER_RGBA_TO_NV12.into()),
        });
        let pack_nv12_pipe = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("pulsefx-pack-nv12"),
            layout: Some(&pack_layout),
            module: &pack_nv12_sm,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        let out_nv12_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("pulsefx-out-nv12-bgl"),
            entries: &[samp_entry, tex_entry(1)],
        });
        let out_y_pipe = make_render_pipe_fmt(
            "pulsefx-out-nv12-y",
            SHADER_RGBA_TO_NV12_Y,
            &out_nv12_bgl,
            wgpu::TextureFormat::R8Unorm,
        );
        let out_uv_pipe = make_render_pipe_fmt(
            "pulsefx-out-nv12-uv",
            SHADER_RGBA_TO_NV12_UV,
            &out_nv12_bgl,
            wgpu::TextureFormat::Rg8Unorm,
        );

        let make_ubo = |label: &str, size: u64| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        };
        let down_ubo = make_ubo("pulsefx-down-ubo", std::mem::size_of::<DownUniform>() as u64);
        let blur_h_ubo = make_ubo("pulsefx-blur-h-ubo", std::mem::size_of::<BlurUniform>() as u64);
        let blur_v_ubo = make_ubo("pulsefx-blur-v-ubo", std::mem::size_of::<BlurUniform>() as u64);
        let comp_ubo = make_ubo("pulsefx-comp-ubo", std::mem::size_of::<CompositeUniform>() as u64);
        let pack_ubo = make_ubo("pulsefx-pack-ubo", std::mem::size_of::<YuvPackDims>() as u64);

        let (fb_tex, fallback_bg_view) =
            create_rgba_tex(&device, "pulsefx-fallback-bg", 1, 1, wgpu::TextureUsages::empty());
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &fb_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &[32, 48, 72, 255],
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(4),
                rows_per_image: Some(1),
            },
            wgpu::Extent3d { width: 1, height: 1, depth_or_array_layers: 1 },
        );

        Self {
            device,
            queue,
            sampler,
            yuv_bgl,
            yuv_pipe,
            nv12_bgl,
            nv12_pipe,
            down_bgl,
            down_pipe,
            blur_bgl,
            blur_pipe,
            comp_bgl,
            comp_pipe,
            pack_bgl,
            pack_pipe,
            pack_nv12_pipe,
            out_nv12_bgl,
            out_y_pipe,
            out_uv_pipe,
            down_ubo,
            blur_h_ubo,
            blur_v_ubo,
            comp_ubo,
            pack_ubo,
            fallback_bg_view,
            image_bg: None,
            model_in: None,
            targets: None,
        }
    }

    pub fn set_background_image(&mut self, rgba: &[u8], width: u32, height: u32) {
        let (tex, view) =
            create_rgba_tex(&self.device, "pulsefx-bg-image", width, height, wgpu::TextureUsages::empty());
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            rgba,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(width * 4),
                rows_per_image: Some(height),
            },
            wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
        );
        // Compute average ambient RGB for optional foreground color harmonization.
        let mut sum = [0f64; 3];
        let step = ((width * height) as usize / 256).max(1);
        let mut count = 0f64;
        for px in rgba.chunks_exact(4).step_by(step) {
            sum[0] += px[0] as f64 / 255.0;
            sum[1] += px[1] as f64 / 255.0;
            sum[2] += px[2] as f64 / 255.0;
            count += 1.0;
        }
        let ambient = if count > 0.0 {
            [(sum[0] / count) as f32, (sum[1] / count) as f32, (sum[2] / count) as f32]
        } else {
            [0.5, 0.5, 0.5]
        };
        self.image_bg = Some((tex, view, ambient));
    }

    pub fn device(&self) -> &wgpu::Device {
        &self.device
    }

    pub fn clear_background_image(&mut self) {
        self.image_bg = None;
    }

    fn ensure_targets(&mut self, width: u32, height: u32, blur_scale: f32) -> &FrameTargets {
        let bw = ((width as f32 / blur_scale).round() as u32).max(1);
        let bh = ((height as f32 / blur_scale).round() as u32).max(1);
        let needs_rebuild = match &self.targets {
            Some(t) => t.width != width || t.height != height || t.blur_w != bw || t.blur_h != bh,
            None => true,
        };
        if needs_rebuild {
            let (y_tex, y_view) = create_r8_tex(&self.device, "pulsefx-y", width, height);
            let (u_tex, u_view) = create_r8_tex(&self.device, "pulsefx-u", width / 2, height / 2);
            let (v_tex, v_view) = create_r8_tex(&self.device, "pulsefx-v", width / 2, height / 2);
            let (uv_tex, uv_view) = create_rg8_tex(&self.device, "pulsefx-uv", width / 2, height / 2);
            let (cam_tex, cam_view) =
                create_rgba_tex(&self.device, "pulsefx-cam", width, height, wgpu::TextureUsages::empty());
            let (out_tex, out_view) =
                create_rgba_tex(&self.device, "pulsefx-out", width, height, wgpu::TextureUsages::empty());
            let (blur_a_tex, blur_a_view) =
                create_rgba_tex(&self.device, "pulsefx-blur-a", bw, bh, wgpu::TextureUsages::empty());
            let (blur_b_tex, blur_b_view) =
                create_rgba_tex(&self.device, "pulsefx-blur-b", bw, bh, wgpu::TextureUsages::empty());

            let y_bytes = (width * height) as u64;
            let uv_bytes = ((width / 2) * (height / 2)) as u64;
            let packed_bytes = y_bytes + uv_bytes * 2;
            let i420_bytes = packed_bytes.next_multiple_of(4);
            let i420_gpu_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("pulsefx-i420-gpu"),
                size: i420_bytes,
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            });
            let i420_read_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("pulsefx-i420-read"),
                size: i420_bytes,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            self.targets = Some(FrameTargets {
                width,
                height,
                y_tex,
                y_view,
                u_tex,
                u_view,
                v_tex,
                v_view,
                uv_tex,
                uv_view,
                cam_tex,
                cam_view,
                out_tex,
                out_view,
                blur_w: bw,
                blur_h: bh,
                blur_a_tex,
                blur_a_view,
                blur_b_tex,
                blur_b_view,
                i420_gpu_buf,
                i420_read_buf,
                i420_bytes,
                packed_bytes,
            });
        }
        self.targets.as_ref().unwrap()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upload_i420(
        &mut self,
        y: &[u8],
        y_stride: u32,
        u: &[u8],
        u_stride: u32,
        v: &[u8],
        v_stride: u32,
        width: u32,
        height: u32,
        blur_scale: f32,
    ) {
        self.ensure_targets(width, height, blur_scale);
        let t = self.targets.as_ref().unwrap();
        let queue = &self.queue;
        let cw = width / 2;
        let ch = height / 2;
        let write_plane = |tex: &wgpu::Texture, data: &[u8], stride: u32, w: u32, h: u32| {
            queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                data,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(stride),
                    rows_per_image: Some(h),
                },
                wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            );
        };
        write_plane(&t.y_tex, y, y_stride, width, height);
        write_plane(&t.u_tex, u, u_stride, cw, ch);
        write_plane(&t.v_tex, v, v_stride, cw, ch);
    }

    /// Upload I420 planes and convert to RGBA on the GPU (`cam_view`), optionally also
    /// rendering a bilinearly resized copy into `model_in` when `model_dims != (width, height)`.
    /// Returns the `(texture, view)` matching `model_dims` (or full-res `cam_tex`).
    #[allow(clippy::too_many_arguments)]
    pub fn upload_i420_to_rgba(
        &mut self,
        y: &[u8],
        y_stride: u32,
        u: &[u8],
        u_stride: u32,
        v: &[u8],
        v_stride: u32,
        width: u32,
        height: u32,
        blur_scale: f32,
        model_dims: Option<(u32, u32)>,
    ) -> (&wgpu::Texture, &wgpu::TextureView) {
        self.upload_i420(y, y_stride, u, u_stride, v, v_stride, width, height, blur_scale);

        let scaled_dims = model_dims.filter(|&(mw, mh)| mw != width || mh != height);
        if let Some((mw, mh)) = scaled_dims {
            let need_alloc = self
                .model_in
                .as_ref()
                .is_none_or(|(tw, th, _, _)| *tw != mw || *th != mh);
            if need_alloc {
                let (tex, view) = create_rgba_tex(
                    &self.device,
                    "pulsefx-model-in",
                    mw,
                    mh,
                    wgpu::TextureUsages::empty(),
                );
                self.model_in = Some((mw, mh, tex, view));
            }
        }

        let t = self.targets.as_ref().unwrap();
        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("pulsefx-yuv-ingest"),
        });
        let yuv_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("pulsefx-yuv-bg"),
            layout: &self.yuv_bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.y_view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&t.u_view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&t.v_view) },
            ],
        });
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-yuv-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &t.cam_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.yuv_pipe);
            pass.set_bind_group(0, &yuv_bg, &[]);
            pass.draw(0..3, 0..1);
        }
        if scaled_dims.is_some() {
            let (_, _, _, mview) = self.model_in.as_ref().unwrap();
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-yuv-model-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: mview,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.yuv_pipe);
            pass.set_bind_group(0, &yuv_bg, &[]);
            pass.draw(0..3, 0..1);
        }
        self.queue.submit([enc.finish()]);

        if scaled_dims.is_some() {
            let (_, _, tex, view) = self.model_in.as_ref().unwrap();
            (tex, view)
        } else {
            (&t.cam_tex, &t.cam_view)
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upload_nv12(
        &mut self,
        y: &[u8],
        y_stride: u32,
        uv: &[u8],
        uv_stride: u32,
        width: u32,
        height: u32,
        blur_scale: f32,
    ) {
        self.ensure_targets(width, height, blur_scale);
        let t = self.targets.as_ref().unwrap();
        let queue = &self.queue;
        let cw = width / 2;
        let ch = height / 2;
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &t.y_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            y,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(y_stride),
                rows_per_image: Some(height),
            },
            wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
        );
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &t.uv_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            uv,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(uv_stride),
                rows_per_image: Some(ch),
            },
            wgpu::Extent3d { width: cw, height: ch, depth_or_array_layers: 1 },
        );
    }

    /// Upload NV12 planes and convert to RGBA on the GPU (`cam_view`), optionally also
    /// rendering a bilinearly resized copy into `model_in` when `model_dims != (width, height)`.
    #[allow(clippy::too_many_arguments)]
    pub fn upload_nv12_to_rgba(
        &mut self,
        y: &[u8],
        y_stride: u32,
        uv: &[u8],
        uv_stride: u32,
        width: u32,
        height: u32,
        blur_scale: f32,
        model_dims: Option<(u32, u32)>,
    ) -> (&wgpu::Texture, &wgpu::TextureView) {
        self.upload_nv12(y, y_stride, uv, uv_stride, width, height, blur_scale);

        let scaled_dims = model_dims.filter(|&(mw, mh)| mw != width || mh != height);
        if let Some((mw, mh)) = scaled_dims {
            let need_alloc = self
                .model_in
                .as_ref()
                .is_none_or(|(tw, th, _, _)| *tw != mw || *th != mh);
            if need_alloc {
                let (tex, view) = create_rgba_tex(
                    &self.device,
                    "pulsefx-model-in",
                    mw,
                    mh,
                    wgpu::TextureUsages::empty(),
                );
                self.model_in = Some((mw, mh, tex, view));
            }
        }

        let t = self.targets.as_ref().unwrap();
        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("pulsefx-nv12-ingest"),
        });
        let nv12_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("pulsefx-nv12-bg"),
            layout: &self.nv12_bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.y_view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&t.uv_view) },
            ],
        });
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-nv12-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &t.cam_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.nv12_pipe);
            pass.set_bind_group(0, &nv12_bg, &[]);
            pass.draw(0..3, 0..1);
        }
        if scaled_dims.is_some() {
            let (_, _, _, mview) = self.model_in.as_ref().unwrap();
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-nv12-model-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: mview,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.nv12_pipe);
            pass.set_bind_group(0, &nv12_bg, &[]);
            pass.draw(0..3, 0..1);
        }
        self.queue.submit([enc.finish()]);

        if scaled_dims.is_some() {
            let (_, _, tex, view) = self.model_in.as_ref().unwrap();
            (tex, view)
        } else {
            (&t.cam_tex, &t.cam_view)
        }
    }

    /// Zero-copy NV12 GPU ingest directly from externally wrapped `R8Unorm` Y and `Rg8Unorm` UV
    /// `TextureView`s (e.g. `CVMetalTextureCache`). Renders `cam_view` and optional resized `model_in`.
    pub fn prepare_nv12_views_to_rgba(
        &mut self,
        y_view: &wgpu::TextureView,
        uv_view: &wgpu::TextureView,
        width: u32,
        height: u32,
        blur_scale: f32,
        model_dims: Option<(u32, u32)>,
    ) -> (&wgpu::Texture, &wgpu::TextureView) {
        self.ensure_targets(width, height, blur_scale);

        let scaled_dims = model_dims.filter(|&(mw, mh)| mw != width || mh != height);
        if let Some((mw, mh)) = scaled_dims {
            let need_alloc = self
                .model_in
                .as_ref()
                .is_none_or(|(tw, th, _, _)| *tw != mw || *th != mh);
            if need_alloc {
                let (tex, view) = create_rgba_tex(
                    &self.device,
                    "pulsefx-model-in",
                    mw,
                    mh,
                    wgpu::TextureUsages::empty(),
                );
                self.model_in = Some((mw, mh, tex, view));
            }
        }

        let t = self.targets.as_ref().unwrap();
        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("pulsefx-nv12-ext-ingest"),
        });
        let nv12_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("pulsefx-nv12-ext-bg"),
            layout: &self.nv12_bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(y_view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(uv_view) },
            ],
        });
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-nv12-ext-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &t.cam_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.nv12_pipe);
            pass.set_bind_group(0, &nv12_bg, &[]);
            pass.draw(0..3, 0..1);
        }
        if scaled_dims.is_some() {
            let (_, _, _, mview) = self.model_in.as_ref().unwrap();
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-nv12-ext-model-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: mview,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.nv12_pipe);
            pass.set_bind_group(0, &nv12_bg, &[]);
            pass.draw(0..3, 0..1);
        }
        self.queue.submit([enc.finish()]);

        if scaled_dims.is_some() {
            let (_, _, tex, view) = self.model_in.as_ref().unwrap();
            (tex, view)
        } else {
            (&t.cam_tex, &t.cam_view)
        }
    }

    /// Zero-copy composite directly from external NV12 input plane views into external
    /// NV12 output plane views (`R8Unorm` Y + `Rg8Unorm` UV). No staging buffer or CPU copy.
    #[allow(clippy::too_many_arguments)]
    pub fn composite_to_nv12_views(
        &mut self,
        width: u32,
        height: u32,
        in_y_view: &wgpu::TextureView,
        in_uv_view: &wgpu::TextureView,
        mask_view: &wgpu::TextureView,
        mask_dims: (u32, u32),
        mode: u32,
        colour: [f32; 3],
        blur_strength: f32,
        refine: bool,
        harmonize: f32,
        cam_ready: bool,
        out_y_view: &wgpu::TextureView,
        out_uv_view: &wgpu::TextureView,
    ) -> Result<(f32, f32)> {
        let t0 = std::time::Instant::now();
        let plan = blur_plan(blur_strength);
        self.ensure_targets(width, height, plan.scale);
        let t = self.targets.as_ref().unwrap();

        let down_ubo = DownUniform { window: [plan.scale, plan.scale], pad: [0.0; 2] };
        self.queue.write_buffer(&self.down_ubo, 0, bytemuck::bytes_of(&down_ubo));

        let blur_h = BlurUniform {
            step: [1.0 / t.blur_w as f32, 0.0],
            sigma: plan.sigma,
            radius: plan.radius,
            divide: 0.0,
            pad: [0.0; 3],
        };
        let blur_v = BlurUniform {
            step: [0.0, 1.0 / t.blur_h as f32],
            sigma: plan.sigma,
            radius: plan.radius,
            divide: 1.0,
            pad: [0.0; 3],
        };
        self.queue.write_buffer(&self.blur_h_ubo, 0, bytemuck::bytes_of(&blur_h));
        self.queue.write_buffer(&self.blur_v_ubo, 0, bytemuck::bytes_of(&blur_v));

        let ambient = match (mode, &self.image_bg) {
            (0, _) => colour,
            (3, Some((_, _, amb))) => *amb,
            _ => [0.5, 0.5, 0.5],
        };
        let comp_ubo = CompositeUniform {
            colour: [colour[0], colour[1], colour[2], 1.0],
            mask_texel: [1.0 / mask_dims.0.max(1) as f32, 1.0 / mask_dims.1.max(1) as f32],
            mode,
            refine: u32::from(refine),
            harmon: [ambient[0], ambient[1], ambient[2], harmonize.clamp(0.0, 1.0)],
        };
        self.queue.write_buffer(&self.comp_ubo, 0, bytemuck::bytes_of(&comp_ubo));

        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("pulsefx-zc-composite"),
        });

        if !cam_ready {
            let nv12_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-zc-nv12-bg"),
                layout: &self.nv12_bgl,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(in_y_view) },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(in_uv_view) },
                ],
            });
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-zc-nv12-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &t.cam_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.nv12_pipe);
            pass.set_bind_group(0, &nv12_bg, &[]);
            pass.draw(0..3, 0..1);
        }

        if mode == 1 {
            let down_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-zc-down-bg"),
                layout: &self.down_bgl,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.cam_view) },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(mask_view) },
                    wgpu::BindGroupEntry { binding: 3, resource: self.down_ubo.as_entire_binding() },
                ],
            });
            {
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("pulsefx-zc-down-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &t.blur_a_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.down_pipe);
                pass.set_bind_group(0, &down_bg, &[]);
                pass.draw(0..3, 0..1);
            }
            let blur_h_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-zc-blur-h-bg"),
                layout: &self.blur_bgl,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.blur_a_view) },
                    wgpu::BindGroupEntry { binding: 2, resource: self.blur_h_ubo.as_entire_binding() },
                ],
            });
            {
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("pulsefx-zc-blur-h-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &t.blur_b_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.blur_pipe);
                pass.set_bind_group(0, &blur_h_bg, &[]);
                pass.draw(0..3, 0..1);
            }
            let blur_v_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-zc-blur-v-bg"),
                layout: &self.blur_bgl,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.blur_b_view) },
                    wgpu::BindGroupEntry { binding: 2, resource: self.blur_v_ubo.as_entire_binding() },
                ],
            });
            {
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("pulsefx-zc-blur-v-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &t.blur_a_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.blur_pipe);
                pass.set_bind_group(0, &blur_v_bg, &[]);
                pass.draw(0..3, 0..1);
            }
        }

        let bg_view = if mode == 1 {
            &t.blur_a_view
        } else if mode == 3 {
            self.image_bg
                .as_ref()
                .map(|(_, v, _)| v)
                .unwrap_or(&self.fallback_bg_view)
        } else {
            &self.fallback_bg_view
        };
        let comp_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("pulsefx-zc-comp-bg"),
            layout: &self.comp_bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.cam_view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(mask_view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(bg_view) },
                wgpu::BindGroupEntry { binding: 4, resource: self.comp_ubo.as_entire_binding() },
            ],
        });
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-zc-comp-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &t.out_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.comp_pipe);
            pass.set_bind_group(0, &comp_bg, &[]);
            pass.draw(0..3, 0..1);
        }

        // Render directly into the CVPixelBuffer's IOSurface Y (R8Unorm) and UV (Rg8Unorm) planes.
        let out_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("pulsefx-zc-out-bg"),
            layout: &self.out_nv12_bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.out_view) },
            ],
        });
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-zc-out-y"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: out_y_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.out_y_pipe);
            pass.set_bind_group(0, &out_bg, &[]);
            pass.draw(0..3, 0..1);
        }
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-zc-out-uv"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: out_uv_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.out_uv_pipe);
            pass.set_bind_group(0, &out_bg, &[]);
            pass.draw(0..3, 0..1);
        }

        self.queue.submit(Some(enc.finish()));
        let composite_ms = t0.elapsed().as_secs_f32() * 1000.0;

        let t_wait = std::time::Instant::now();
        self.device.poll(wgpu::PollType::Wait { submission_index: None, timeout: None })?;
        let wait_ms = t_wait.elapsed().as_secs_f32() * 1000.0;
        Ok((composite_ms, wait_ms))
    }
    #[allow(clippy::too_many_arguments)]
    pub fn composite_and_readback_i420(
        &mut self,
        width: u32,
        height: u32,
        mask_view: &wgpu::TextureView,
        mask_dims: (u32, u32),
        mode: u32,
        colour: [f32; 3],
        blur_strength: f32,
        refine: bool,
        harmonize: f32,
        cam_ready: bool,
        out_y: &mut [u8],
        out_u: &mut [u8],
        out_v: &mut [u8],
    ) -> Result<(f32, f32)> {
        self.composite_and_readback_inner(
            width,
            height,
            mask_view,
            mask_dims,
            mode,
            colour,
            blur_strength,
            refine,
            harmonize,
            cam_ready,
            false,
            out_y,
            out_u,
            Some(out_v),
        )
    }

    /// Run composite passes on the GPU and read back tightly-packed NV12 bytes into `out_y/uv`.
    #[allow(clippy::too_many_arguments)]
    pub fn composite_and_readback_nv12(
        &mut self,
        width: u32,
        height: u32,
        mask_view: &wgpu::TextureView,
        mask_dims: (u32, u32),
        mode: u32,
        colour: [f32; 3],
        blur_strength: f32,
        refine: bool,
        harmonize: f32,
        cam_ready: bool,
        out_y: &mut [u8],
        out_uv: &mut [u8],
    ) -> Result<(f32, f32)> {
        self.composite_and_readback_inner(
            width,
            height,
            mask_view,
            mask_dims,
            mode,
            colour,
            blur_strength,
            refine,
            harmonize,
            cam_ready,
            true,
            out_y,
            out_uv,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn composite_and_readback_inner(
        &mut self,
        width: u32,
        height: u32,
        mask_view: &wgpu::TextureView,
        mask_dims: (u32, u32),
        mode: u32,
        colour: [f32; 3],
        blur_strength: f32,
        refine: bool,
        harmonize: f32,
        cam_ready: bool,
        use_nv12: bool,
        out_y: &mut [u8],
        out_c0: &mut [u8],
        out_c1: Option<&mut [u8]>,
    ) -> Result<(f32, f32)> {
        let t0 = std::time::Instant::now();
        let plan = blur_plan(blur_strength);
        self.ensure_targets(width, height, plan.scale);
        let t = self.targets.as_ref().unwrap();
        let _ = (&t.cam_tex, &t.out_tex, &t.blur_a_tex, &t.blur_b_tex);

        let down_ubo = DownUniform { window: [plan.scale, plan.scale], pad: [0.0; 2] };
        self.queue.write_buffer(&self.down_ubo, 0, bytemuck::bytes_of(&down_ubo));

        let blur_h = BlurUniform {
            step: [1.0 / t.blur_w as f32, 0.0],
            sigma: plan.sigma,
            radius: plan.radius,
            divide: 0.0,
            pad: [0.0; 3],
        };
        let blur_v = BlurUniform {
            step: [0.0, 1.0 / t.blur_h as f32],
            sigma: plan.sigma,
            radius: plan.radius,
            divide: 1.0,
            pad: [0.0; 3],
        };
        self.queue.write_buffer(&self.blur_h_ubo, 0, bytemuck::bytes_of(&blur_h));
        self.queue.write_buffer(&self.blur_v_ubo, 0, bytemuck::bytes_of(&blur_v));

        let ambient = match (mode, &self.image_bg) {
            (0, _) => colour,
            (3, Some((_, _, amb))) => *amb,
            _ => [0.5, 0.5, 0.5],
        };
        let comp_ubo = CompositeUniform {
            colour: [colour[0], colour[1], colour[2], 1.0],
            mask_texel: [1.0 / mask_dims.0.max(1) as f32, 1.0 / mask_dims.1.max(1) as f32],
            mode,
            refine: u32::from(refine),
            harmon: [ambient[0], ambient[1], ambient[2], harmonize.clamp(0.0, 1.0)],
        };
        self.queue.write_buffer(&self.comp_ubo, 0, bytemuck::bytes_of(&comp_ubo));

        let y_bytes = width * height;
        let uv_bytes = (width / 2) * (height / 2);
        let dims_ubo = YuvPackDims { width, height, y_bytes, uv_bytes };
        self.queue.write_buffer(&self.pack_ubo, 0, bytemuck::bytes_of(&dims_ubo));

        let mut enc = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("pulsefx-composite"),
        });

        // 1. Planar YUV/NV12 -> RGBA camera texture (skipped when already rendered during ingest)
        if !cam_ready {
            if use_nv12 {
                let nv12_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("pulsefx-nv12-bg"),
                    layout: &self.nv12_bgl,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.y_view) },
                        wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&t.uv_view) },
                    ],
                });
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("pulsefx-nv12-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &t.cam_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.nv12_pipe);
                pass.set_bind_group(0, &nv12_bg, &[]);
                pass.draw(0..3, 0..1);
            } else {
                let yuv_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("pulsefx-yuv-bg"),
                    layout: &self.yuv_bgl,
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                        wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.y_view) },
                        wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&t.u_view) },
                        wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&t.v_view) },
                    ],
                });
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("pulsefx-yuv-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &t.cam_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.yuv_pipe);
                pass.set_bind_group(0, &yuv_bg, &[]);
                pass.draw(0..3, 0..1);
            }
        }

        // 2. Masked separable blur (when mode == 1)
        if mode == 1 {
            let down_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-down-bg"),
                layout: &self.down_bgl,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.cam_view) },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(mask_view) },
                    wgpu::BindGroupEntry { binding: 3, resource: self.down_ubo.as_entire_binding() },
                ],
            });
            {
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("pulsefx-down-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &t.blur_a_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.down_pipe);
                pass.set_bind_group(0, &down_bg, &[]);
                pass.draw(0..3, 0..1);
            }

            let blur_h_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-blur-h-bg"),
                layout: &self.blur_bgl,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.blur_a_view) },
                    wgpu::BindGroupEntry { binding: 2, resource: self.blur_h_ubo.as_entire_binding() },
                ],
            });
            {
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("pulsefx-blur-h-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &t.blur_b_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.blur_pipe);
                pass.set_bind_group(0, &blur_h_bg, &[]);
                pass.draw(0..3, 0..1);
            }

            let blur_v_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-blur-v-bg"),
                layout: &self.blur_bgl,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.blur_b_view) },
                    wgpu::BindGroupEntry { binding: 2, resource: self.blur_v_ubo.as_entire_binding() },
                ],
            });
            {
                let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("pulsefx-blur-v-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &t.blur_a_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&self.blur_pipe);
                pass.set_bind_group(0, &blur_v_bg, &[]);
                pass.draw(0..3, 0..1);
            }
        }

        // 3. Final composite pass
        let bg_view = if mode == 1 {
            &t.blur_a_view
        } else if mode == 3 {
            self.image_bg
                .as_ref()
                .map(|(_, v, _)| v)
                .unwrap_or(&self.fallback_bg_view)
        } else {
            &self.fallback_bg_view
        };

        let comp_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("pulsefx-comp-bg"),
            layout: &self.comp_bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Sampler(&self.sampler) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&t.cam_view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(mask_view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(bg_view) },
                wgpu::BindGroupEntry { binding: 4, resource: self.comp_ubo.as_entire_binding() },
            ],
        });
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("pulsefx-comp-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &t.out_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.comp_pipe);
            pass.set_bind_group(0, &comp_bg, &[]);
            pass.draw(0..3, 0..1);
        }

        // 4. Pack RGBA -> tightly packed I420 compute pass
        let pack_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("pulsefx-pack-bg"),
            layout: &self.pack_bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&t.out_view) },
                wgpu::BindGroupEntry { binding: 1, resource: t.i420_gpu_buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: self.pack_ubo.as_entire_binding() },
            ],
        });
        {
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pulsefx-pack-pass"),
                timestamp_writes: None,
            });
            pass.set_pipeline(if use_nv12 { &self.pack_nv12_pipe } else { &self.pack_pipe });
            pass.set_bind_group(0, &pack_bg, &[]);
            let num_words = (t.packed_bytes as u32).div_ceil(4);
            pass.dispatch_workgroups(num_words.div_ceil(64), 1, 1);
        }

        enc.copy_buffer_to_buffer(&t.i420_gpu_buf, 0, &t.i420_read_buf, 0, t.i420_bytes);
        self.queue.submit(Some(enc.finish()));
        let composite_ms = t0.elapsed().as_secs_f32() * 1000.0;

        // 5. Readback staging buffer
        let t_read = std::time::Instant::now();
        let slice = t.i420_read_buf.slice(..t.i420_bytes);
        let ready = Arc::new(parking_lot::Mutex::new(None));
        let ready_cb = Arc::clone(&ready);
        slice.map_async(wgpu::MapMode::Read, move |res| {
            *ready_cb.lock() = Some(res);
        });
        self.device.poll(wgpu::PollType::Wait { submission_index: None, timeout: None })?;
        let map_res = ready.lock().take().unwrap_or(Ok(()));
        if let Err(e) = map_res {
            bail!("staging buffer map failed: {e}");
        }
        {
            let data = slice.get_mapped_range()?;
            let yb = y_bytes as usize;
            let uvb = uv_bytes as usize;
            out_y[..yb].copy_from_slice(&data[..yb]);
            if use_nv12 {
                out_c0[..2 * uvb].copy_from_slice(&data[yb..yb + 2 * uvb]);
            } else {
                out_c0[..uvb].copy_from_slice(&data[yb..yb + uvb]);
                if let Some(out_v) = out_c1 {
                    out_v[..uvb].copy_from_slice(&data[yb + uvb..yb + 2 * uvb]);
                }
            }
        }
        t.i420_read_buf.unmap();
        let readback_ms = t_read.elapsed().as_secs_f32() * 1000.0;
        Ok((composite_ms, readback_ms))
    }
}
