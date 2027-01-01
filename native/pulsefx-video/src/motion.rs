//! GPU mask motion. Ports `web/sdk/pulsefx-video/motion.js`.

use wgpu::util::DeviceExt;

const WIDTH: u32 = 320;
const HEIGHT: u32 = 180;
const LEVELS: usize = 5;
const ITERATIONS: usize = 4;
const KEY_SLOTS: usize = 3;
const GRID_LEVEL: usize = 2;
const LAMBDA: f32 = 1e-3;
const MAX_STEP: f32 = 2.0;

const SHADER_LUMA: &str = include_str!("../../../shared/shaders/motion_luma.wgsl");
const SHADER_LK: &str = include_str!("../../../shared/shaders/motion_lk.wgsl");
const SHADER_SEED: &str = include_str!("../../../shared/shaders/motion_seed.wgsl");
const SHADER_FIT: &str = include_str!("../../../shared/shaders/motion_fit.wgsl");
const SHADER_FIELD: &str = include_str!("../../../shared/shaders/motion_field.wgsl");
const SHADER_GUESS: &str = include_str!("../../../shared/shaders/motion_guess.wgsl");
const SHADER_JACOBI: &str = include_str!("../../../shared/shaders/motion_jacobi.wgsl");
const SHADER_EXPAND: &str = include_str!("../../../shared/shaders/motion_expand.wgsl");

struct KeySlot {
    frame_id: i64,
    levels: Vec<wgpu::Texture>,
}

pub struct MotionWarp {
    device: wgpu::Device,
    queue: wgpu::Queue,
    sampler: wgpu::Sampler,
    sizes: Vec<(u32, u32)>,
    luma: wgpu::ComputePipeline,
    down: wgpu::ComputePipeline,
    lk: wgpu::ComputePipeline,
    seed: wgpu::ComputePipeline,
    fit: wgpu::ComputePipeline,
    field: wgpu::ComputePipeline,
    guess: wgpu::ComputePipeline,
    jacobi: wgpu::ComputePipeline,
    expand: wgpu::ComputePipeline,
    current: Vec<wgpu::Texture>,
    keys: Vec<KeySlot>,
    flows: Vec<[wgpu::Texture; 2]>,
    field_data: wgpu::Texture,
    field_tex: [wgpu::Texture; 2],
    seed_flow: wgpu::Texture,
    expanded: wgpu::Texture,
    sim: wgpu::Buffer,
    prev_sim: wgpu::Buffer,
    grid_size: wgpu::Buffer,
    step_hold: wgpu::Buffer,
    step_up: wgpu::Buffer,
    mask_frame_id: i64,
}

fn pyramid_texture(device: &wgpu::Device, size: (u32, u32), label: &str) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d {
            width: size.0.max(1),
            height: size.1.max(1),
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba16Float,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::STORAGE_BINDING,
        view_formats: &[],
        texture_binding_view_dimension: None,
    })
}

fn compute_pipe(
    device: &wgpu::Device,
    label: &str,
    wgsl: &str,
    entry: &str,
) -> wgpu::ComputePipeline {
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some(label),
        source: wgpu::ShaderSource::Wgsl(wgsl.into()),
    });
    device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: Some(label),
        layout: None,
        module: &module,
        entry_point: Some(entry),
        compilation_options: Default::default(),
        cache: None,
    })
}

impl MotionWarp {
    pub fn new(device: wgpu::Device, queue: wgpu::Queue) -> Self {
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            ..Default::default()
        });
        let mut sizes = Vec::new();
        let (mut w, mut h) = (WIDTH, HEIGHT);
        for _ in 0..LEVELS {
            sizes.push((w, h));
            w = w.div_ceil(2);
            h = h.div_ceil(2);
        }
        let pyramid = |label: &str| {
            sizes
                .iter()
                .map(|size| pyramid_texture(&device, *size, label))
                .collect::<Vec<_>>()
        };
        let identity = [1.0f32, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let sim = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("pulsefx-motion-sim"),
            contents: bytemuck::cast_slice(&identity),
            usage: wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_SRC
                | wgpu::BufferUsages::COPY_DST,
        });
        let prev_sim = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("pulsefx-motion-prev-sim"),
            contents: bytemuck::cast_slice(&identity),
            usage: wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_SRC
                | wgpu::BufferUsages::COPY_DST,
        });
        let grid = sizes[GRID_LEVEL];
        let grid_size = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("pulsefx-motion-grid"),
            contents: bytemuck::cast_slice(&[grid.0 as f32, grid.1 as f32, 0.0, 0.0]),
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });
        let step = |scale: f32, label: &str| {
            device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some(label),
                contents: bytemuck::cast_slice(&[scale, LAMBDA, MAX_STEP, 0.0]),
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            })
        };
        Self {
            luma: compute_pipe(&device, "pulsefx-motion-luma", SHADER_LUMA, "luma"),
            down: compute_pipe(&device, "pulsefx-motion-down", SHADER_LUMA, "down"),
            lk: compute_pipe(&device, "pulsefx-motion-lk", SHADER_LK, "lk"),
            seed: compute_pipe(&device, "pulsefx-motion-seed", SHADER_SEED, "main"),
            fit: compute_pipe(&device, "pulsefx-motion-fit", SHADER_FIT, "main"),
            field: compute_pipe(&device, "pulsefx-motion-field", SHADER_FIELD, "data"),
            guess: compute_pipe(&device, "pulsefx-motion-guess", SHADER_GUESS, "main"),
            jacobi: compute_pipe(&device, "pulsefx-motion-jacobi", SHADER_JACOBI, "main"),
            expand: compute_pipe(&device, "pulsefx-motion-expand", SHADER_EXPAND, "main"),
            current: pyramid("pulsefx-motion-current"),
            keys: (0..KEY_SLOTS)
                .map(|_| KeySlot {
                    frame_id: -1,
                    levels: pyramid("pulsefx-motion-key"),
                })
                .collect(),
            flows: sizes
                .iter()
                .map(|size| {
                    [
                        pyramid_texture(&device, *size, "pulsefx-motion-flow-a"),
                        pyramid_texture(&device, *size, "pulsefx-motion-flow-b"),
                    ]
                })
                .collect(),
            field_data: pyramid_texture(&device, grid, "pulsefx-motion-field-data"),
            field_tex: [
                pyramid_texture(&device, grid, "pulsefx-motion-field-a"),
                pyramid_texture(&device, grid, "pulsefx-motion-field-b"),
            ],
            seed_flow: pyramid_texture(&device, sizes[LEVELS - 1], "pulsefx-motion-seed-flow"),
            expanded: pyramid_texture(&device, (WIDTH, HEIGHT), "pulsefx-motion-expanded"),
            sim,
            prev_sim,
            grid_size,
            step_hold: step(1.0, "pulsefx-motion-step-hold"),
            step_up: step(2.0, "pulsefx-motion-step-up"),
            mask_frame_id: -1,
            device,
            queue,
            sampler,
            sizes,
        }
    }

    pub fn flow_texture(&self) -> &wgpu::Texture {
        &self.expanded
    }

    pub fn set_mask_frame(&mut self, frame_id: i64) {
        self.mask_frame_id = frame_id;
    }

    fn dispatch(
        pass: &mut wgpu::ComputePass<'_>,
        pipe: &wgpu::ComputePipeline,
        group: &wgpu::BindGroup,
        size: (u32, u32),
    ) {
        pass.set_pipeline(pipe);
        pass.set_bind_group(0, group, &[]);
        pass.dispatch_workgroups(size.0.div_ceil(8), size.1.div_ceil(8), 1);
    }

    fn pyramid(
        &self,
        pass: &mut wgpu::ComputePass<'_>,
        levels: &[wgpu::Texture],
        source: &wgpu::TextureView,
    ) {
        for (level, dst) in levels.iter().enumerate() {
            let src_view = if level == 0 {
                source.clone()
            } else {
                levels[level - 1].create_view(&wgpu::TextureViewDescriptor::default())
            };
            let pipe = if level == 0 { &self.luma } else { &self.down };
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-motion-pyramid"),
                layout: &pipe.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::Sampler(&self.sampler),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(&src_view),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::TextureView(
                            &dst.create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                ],
            });
            Self::dispatch(pass, pipe, &group, self.sizes[level]);
        }
    }

    pub fn capture_key(&mut self, frame_id: i64, source: &wgpu::TextureView) {
        let shown = self.mask_frame_id;
        let slot = self
            .keys
            .iter()
            .enumerate()
            .filter(|(_, key)| key.frame_id != shown)
            .min_by_key(|(_, key)| key.frame_id)
            .map(|(i, _)| i)
            .unwrap_or(0);
        self.keys[slot].frame_id = frame_id;
        let mut enc = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("pulsefx-motion-key"),
            });
        {
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pulsefx-motion-key-pyramid"),
                timestamp_writes: None,
            });
            self.pyramid(&mut pass, &self.keys[slot].levels, source);
        }
        self.queue.submit(Some(enc.finish()));
    }

    pub fn encode(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        frame_id: i64,
        source: &wgpu::TextureView,
    ) -> bool {
        if self.mask_frame_id < 0 || self.mask_frame_id == frame_id {
            return false;
        }
        let Some(key_index) = self
            .keys
            .iter()
            .position(|key| key.frame_id == self.mask_frame_id)
        else {
            return false;
        };
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pulsefx-motion-prep"),
                timestamp_writes: None,
            });
            self.pyramid(&mut pass, &self.current, source);
            let seed_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-motion-seed"),
                layout: &self.seed.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: self.prev_sim.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: self.grid_size.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::TextureView(
                            &self
                                .seed_flow
                                .create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                ],
            });
            Self::dispatch(&mut pass, &self.seed, &seed_group, self.sizes[LEVELS - 1]);
        }
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pulsefx-motion-lk"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.lk);
            for level in (GRID_LEVEL..LEVELS).rev() {
                for i in 0..ITERATIONS {
                    let out = &self.flows[level][i % 2];
                    let input = if i > 0 {
                        &self.flows[level][(i - 1) % 2]
                    } else if level == LEVELS - 1 {
                        &self.seed_flow
                    } else {
                        &self.flows[level + 1][(ITERATIONS - 1) % 2]
                    };
                    let step = if i == 0 && level != LEVELS - 1 {
                        &self.step_up
                    } else {
                        &self.step_hold
                    };
                    let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                        label: Some("pulsefx-motion-lk-bg"),
                        layout: &self.lk.get_bind_group_layout(0),
                        entries: &[
                            wgpu::BindGroupEntry {
                                binding: 0,
                                resource: wgpu::BindingResource::Sampler(&self.sampler),
                            },
                            wgpu::BindGroupEntry {
                                binding: 1,
                                resource: wgpu::BindingResource::TextureView(
                                    &self.current[level]
                                        .create_view(&wgpu::TextureViewDescriptor::default()),
                                ),
                            },
                            wgpu::BindGroupEntry {
                                binding: 2,
                                resource: wgpu::BindingResource::TextureView(
                                    &self.keys[key_index].levels[level]
                                        .create_view(&wgpu::TextureViewDescriptor::default()),
                                ),
                            },
                            wgpu::BindGroupEntry {
                                binding: 3,
                                resource: wgpu::BindingResource::TextureView(
                                    &input.create_view(&wgpu::TextureViewDescriptor::default()),
                                ),
                            },
                            wgpu::BindGroupEntry {
                                binding: 4,
                                resource: wgpu::BindingResource::TextureView(
                                    &out.create_view(&wgpu::TextureViewDescriptor::default()),
                                ),
                            },
                            wgpu::BindGroupEntry {
                                binding: 5,
                                resource: step.as_entire_binding(),
                            },
                        ],
                    });
                    pass.set_bind_group(0, &group, &[]);
                    let size = self.sizes[level];
                    pass.dispatch_workgroups(size.0.div_ceil(8), size.1.div_ceil(8), 1);
                }
            }
        }
        let measured = &self.flows[GRID_LEVEL][(ITERATIONS - 1) % 2];
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pulsefx-motion-fit"),
                timestamp_writes: None,
            });
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-motion-fit-bg"),
                layout: &self.fit.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::TextureView(
                            &measured.create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: self.sim.as_entire_binding(),
                    },
                ],
            });
            pass.set_pipeline(&self.fit);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(1, 1, 1);
        }
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pulsefx-motion-field"),
                timestamp_writes: None,
            });
            let data = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-motion-field-bg"),
                layout: &self.field.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: self.sim.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(
                            &measured.create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::TextureView(
                            &self
                                .field_data
                                .create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                ],
            });
            Self::dispatch(&mut pass, &self.field, &data, self.sizes[GRID_LEVEL]);
            let guess = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-motion-guess-bg"),
                layout: &self.guess.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: self.sim.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(
                            &self.field_tex[0].create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                ],
            });
            Self::dispatch(&mut pass, &self.guess, &guess, self.sizes[GRID_LEVEL]);
        }
        for pass_i in 0..6 {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pulsefx-motion-jacobi"),
                timestamp_writes: None,
            });
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-motion-jacobi-bg"),
                layout: &self.jacobi.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::TextureView(
                            &self
                                .field_data
                                .create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(
                            &self.field_tex[pass_i % 2]
                                .create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::TextureView(
                            &self.field_tex[(pass_i + 1) % 2]
                                .create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                ],
            });
            Self::dispatch(&mut pass, &self.jacobi, &group, self.sizes[GRID_LEVEL]);
        }
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("pulsefx-motion-expand"),
                timestamp_writes: None,
            });
            let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("pulsefx-motion-expand-bg"),
                layout: &self.expand.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::Sampler(&self.sampler),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(
                            &self.field_tex[0].create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: self.sim.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 3,
                        resource: wgpu::BindingResource::TextureView(
                            &self
                                .expanded
                                .create_view(&wgpu::TextureViewDescriptor::default()),
                        ),
                    },
                ],
            });
            Self::dispatch(&mut pass, &self.expand, &group, (WIDTH, HEIGHT));
        }
        encoder.copy_buffer_to_buffer(&self.sim, 0, &self.prev_sim, 0, 32);
        true
    }
}
