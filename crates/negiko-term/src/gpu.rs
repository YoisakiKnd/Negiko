//! Display-independent VT grid → instanced quad batches + Kitty inline graphics quads.
//! No platform fonts, storage buffers or compute shaders: the same pipeline runs on WebGL2.
#[path = "glyphs.rs"]
mod glyphs;
use crate::{Color, CursorShape, ScreenState, SearchMatchKind};
use bytemuck::{Pod, Zeroable};
use std::collections::{HashMap, HashSet};
use wgpu::*;

pub const CELL_WIDTH: f32 = 9.;
pub const CELL_HEIGHT: f32 = 20.;
const FONT: &[u8; 1024 * 2048] = include_bytes!("../assets/negiko-bmp.bin");
pub const FONT_LICENSE: &str = concat!(
    include_str!("../assets/NOTICE.txt"),
    "\n",
    include_str!("../assets/OFL-1.1.txt")
);
pub use crate::palette::{ANSI, BG, CURSOR_COLOR, FG, SELECTION_BG, SELECTION_FG};
const SEARCH_MATCH_BG: [u8; 4] = [120, 82, 18, 255];
const SEARCH_CURRENT_BG: [u8; 4] = [45, 212, 191, 255];

pub type Position = (u16, u16);
pub type Selection = (Position, Position);
pub fn cell_metrics(screen: &ScreenState) -> [f32; 2] {
    [CELL_WIDTH * screen.zoom(), CELL_HEIGHT * screen.zoom()]
}

/// Hit testing and drawing use the same metrics, regardless of display scale.
pub fn cell_at(screen: &ScreenState, x: f32, y: f32) -> Position {
    let (rows, cols) = screen.size();
    let [w, h] = cell_metrics(screen);
    (
        ((y / h) as u16).min(rows - 1),
        ((x / w) as u16).min(cols - 1),
    )
}

#[derive(Clone, Copy, Pod, Zeroable)]
#[repr(C)]
struct Quad {
    rect: [f32; 4],
    color: [u8; 4],
    glyph: [u32; 2],
}

#[derive(Clone, Copy, Pod, Zeroable)]
#[repr(C)]
struct ImageQuad {
    dst_rect: [f32; 4],
    uv_rect: [f32; 4],
}

struct ImageDraw {
    serial: u64,
    z: i32,
    quad: ImageQuad,
}

struct CachedTexture {
    _texture: Texture,
    bind: BindGroup,
}

#[derive(Default)]
struct Line {
    background: Vec<Quad>,
    ink: Vec<Quad>,
}

#[derive(Clone, Copy, PartialEq)]
pub struct Viewport {
    pub width: u32,
    pub height: u32,
    pub scale: f32,
    pub selection: Option<Selection>,
}

impl Quad {
    // Route all glyphs (normal, bold, italic, wide, emoji, non-BMP) through Glyphs.
    fn cached(&self) -> bool {
        self.glyph[0] != 0
    }
}

fn ndc_rect(x: f32, y: f32, w: f32, h: f32, view: Viewport) -> [f32; 4] {
    let px = |v: f32| (v * view.scale).round();
    let sx = 2. / view.width as f32;
    let sy = -2. / view.height as f32;
    [
        px(x) * sx - 1.,
        px(y) * sy + 1.,
        (px(x + w) - px(x)) * sx,
        (px(y + h) - px(y)) * sy,
    ]
}

impl Line {
    fn rebuild(
        &mut self,
        screen: &ScreenState,
        row: u16,
        view: Viewport,
        glyphs: &mut glyphs::Glyphs,
    ) {
        self.background.clear();
        self.ink.clear();
        let palette = screen.palette();
        let make = |x: f32, y: f32, w: f32, h: f32, color: [u8; 4], glyph: [u32; 2]| Quad {
            rect: ndc_rect(x, y, w, h, view),
            color,
            glyph,
        };
        let cols = screen.size().1;
        let (cy, cx) = screen.cursor_position();
        let cursor = (cy, cx.min(cols - 1));
        let cursor_shape = screen.cursor_shape();
        for col in 0..cols {
            let cell = screen.cell(row, col).expect("visible cell");
            if cell.is_wide_continuation() {
                continue;
            }
            let x = col as f32 * CELL_WIDTH;
            let y = row as f32 * CELL_HEIGHT;
            let wide = cell.is_wide();
            let width = if wide { 2. * CELL_WIDTH } else { CELL_WIDTH };
            let last = (row, col + u16::from(wide));
            let selected = view
                .selection
                .is_some_and(|(a, b)| a.min(b) <= last && (row, col) <= a.max(b));
            let search_hit = screen.search_match_at(row, col);
            let cursor_here = screen.cursor_visible() && (row, col) <= cursor && cursor <= last;
            let fg_color = match cell.fgcolor() {
                Color::Idx(i) if cell.bold() && i < 8 => Color::Idx(i + 8),
                other => other,
            };
            let mut fg = palette.resolve(fg_color, palette.fg);
            let mut bg = palette.resolve(cell.bgcolor(), palette.bg);
            if cell.dim() {
                for n in &mut fg[..3] {
                    *n = (u16::from(*n) * 2 / 3) as u8;
                }
            }
            if cell.inverse() {
                std::mem::swap(&mut fg, &mut bg);
            }
            if selected {
                bg = palette.selection;
                fg = palette.fg;
            }
            match search_hit {
                SearchMatchKind::None => {}
                SearchMatchKind::Match if !selected => {
                    bg = SEARCH_MATCH_BG;
                }
                SearchMatchKind::CurrentMatch => {
                    bg = SEARCH_CURRENT_BG;
                    fg = palette.bg;
                }
                SearchMatchKind::Match => {}
            }
            if cursor_here && cursor_shape == CursorShape::Block {
                bg = palette.cursor;
                fg = palette.bg;
            }
            if bg != palette.bg {
                self.background
                    .push(make(x, y, width, CELL_HEIGHT, bg, [0, 0]));
            }
            let style =
                u32::from(wide) | u32::from(cell.bold()) << 1 | u32::from(cell.italic()) << 2;
            let text = cell.contents();
            if !text.is_empty() && text.chars().any(|c| c != ' ') {
                let id = glyphs.intern(text, style as u8);
                self.ink
                    .push(make(x, y, width, CELL_HEIGHT, fg, [u32::from(id), style]));
            }
            if cell.underline() {
                self.ink
                    .push(make(x, y + CELL_HEIGHT - 2., width, 1., fg, [0, 0]));
            }
            if cursor_here {
                match cursor_shape {
                    CursorShape::Block => {}
                    CursorShape::Underline => {
                        self.ink.push(make(
                            x,
                            y + CELL_HEIGHT - 2.,
                            width,
                            2.,
                            palette.cursor,
                            [0, 0],
                        ));
                    }
                    CursorShape::Bar => {
                        self.ink
                            .push(make(x, y, 2., CELL_HEIGHT, palette.cursor, [0, 0]));
                    }
                }
            }
        }
    }
}

/// One renderer per mounted pane. Reuse the pipeline, atlas, vertex buffer and
/// unchanged rows. The caller holds the screen lock only during update().
pub struct Renderer {
    device: Device,
    queue: Queue,
    pipeline: RenderPipeline,
    bind: BindGroup,
    image_pipeline: RenderPipeline,
    image_layout: BindGroupLayout,
    image_sampler: Sampler,
    image_instances: Buffer,
    image_textures: HashMap<u64, CachedTexture>,
    image_draws: Vec<ImageDraw>,
    glyphs: glyphs::Glyphs,
    instances: Buffer,
    lines: Vec<Line>,
    quads: Vec<Quad>,
    backgrounds: u32,
    last: Option<Viewport>,
    background: [u8; 4],
    pub format: TextureFormat,
}

impl Renderer {
    pub fn new(device: &Device, queue: &Queue, format: TextureFormat) -> Self {
        let shader = device.create_shader_module(include_wgsl!("terminal.wgsl"));
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("Negiko VT"),
            layout: None,
            vertex: VertexState {
                module: &shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[Some(VertexBufferLayout {
                    array_stride: std::mem::size_of::<Quad>() as u64,
                    step_mode: VertexStepMode::Instance,
                    attributes: &vertex_attr_array![0=>Float32x4,1=>Unorm8x4,2=>Uint32x2],
                })],
            },
            fragment: Some(FragmentState {
                module: &shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(format.into())],
            }),
            primitive: PrimitiveState {
                topology: PrimitiveTopology::TriangleStrip,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });

        let image_shader = device.create_shader_module(include_wgsl!("image.wgsl"));
        let image_pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("Negiko Kitty Graphics"),
            layout: None,
            vertex: VertexState {
                module: &image_shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[Some(VertexBufferLayout {
                    array_stride: std::mem::size_of::<ImageQuad>() as u64,
                    step_mode: VertexStepMode::Instance,
                    attributes: &vertex_attr_array![0=>Float32x4,1=>Float32x4],
                })],
            },
            fragment: Some(FragmentState {
                module: &image_shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(ColorTargetState {
                    format,
                    blend: Some(BlendState::ALPHA_BLENDING),
                    write_mask: ColorWrites::ALL,
                })],
            }),
            primitive: PrimitiveState {
                topology: PrimitiveTopology::TriangleStrip,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let image_layout = image_pipeline.get_bind_group_layout(0);
        let image_sampler = device.create_sampler(&SamplerDescriptor {
            label: Some("Negiko Kitty sampler"),
            mag_filter: FilterMode::Nearest,
            min_filter: FilterMode::Linear,
            ..Default::default()
        });

        let size = Extent3d {
            width: 1024,
            height: 2048,
            depth_or_array_layers: 1,
        };
        let texture = device.create_texture(&TextureDescriptor {
            label: Some("Negiko BMP atlas"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::R8Unorm,
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            texture.as_image_copy(),
            FONT,
            TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(1024),
                rows_per_image: None,
            },
            size,
        );
        let bind = device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::TextureView(&texture.create_view(&Default::default())),
            }],
        });
        let instances = Self::buffer(device, 4096);
        let image_instances = Self::buffer(device, 512);
        Self {
            device: device.clone(),
            queue: queue.clone(),
            pipeline,
            bind,
            image_pipeline,
            image_layout,
            image_sampler,
            image_instances,
            image_textures: HashMap::new(),
            image_draws: Vec::new(),
            glyphs: glyphs::Glyphs::new(device, queue, format),
            instances,
            lines: vec![],
            quads: vec![],
            backgrounds: 0,
            last: None,
            background: crate::TerminalPalette::default().bg,
            format,
        }
    }

    fn buffer(device: &Device, size: u64) -> Buffer {
        device.create_buffer(&BufferDescriptor {
            label: Some("VT instances"),
            size,
            usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        })
    }

    pub fn update(&mut self, screen: &mut ScreenState, mut view: Viewport) {
        // Glyphon rasterizes from these same physical quad dimensions.
        view.scale *= screen.zoom();
        self.background = screen.palette().bg;
        let reset = self.glyphs.needs_reset();
        if reset {
            self.glyphs.reset_interner();
        }
        let all = reset
            || self.last.replace(view) != Some(view)
            || self.lines.len() != screen.size().0 as usize;
        self.lines
            .resize_with(screen.size().0 as usize, Line::default);
        for (row, line) in self.lines.iter_mut().enumerate() {
            if all || screen.dirty_rows().contains(&(row as u16)) {
                line.rebuild(screen, row as u16, view, &mut self.glyphs)
            }
        }

        // Sync Kitty inline graphics textures and draw quads.
        self.image_draws.clear();
        let placements = screen.visible_placements();
        if placements.is_empty() {
            self.image_textures.clear();
        } else {
            let mut active_serials = HashSet::new();
            for p in placements {
                if p.image_width == 0 || p.image_height == 0 || p.rgba.is_empty() {
                    continue;
                }
                active_serials.insert(p.serial);
                self.image_textures.entry(p.serial).or_insert_with(|| {
                    let size = Extent3d {
                        width: p.image_width,
                        height: p.image_height,
                        depth_or_array_layers: 1,
                    };
                    let tex = self.device.create_texture(&TextureDescriptor {
                        label: Some("Negiko Kitty image"),
                        size,
                        mip_level_count: 1,
                        sample_count: 1,
                        dimension: TextureDimension::D2,
                        format: TextureFormat::Rgba8Unorm,
                        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
                        view_formats: &[],
                    });
                    self.queue.write_texture(
                        tex.as_image_copy(),
                        p.rgba,
                        TexelCopyBufferLayout {
                            offset: 0,
                            bytes_per_row: Some(p.image_width * 4),
                            rows_per_image: Some(p.image_height),
                        },
                        size,
                    );
                    let bind = self.device.create_bind_group(&BindGroupDescriptor {
                        label: None,
                        layout: &self.image_layout,
                        entries: &[
                            BindGroupEntry {
                                binding: 0,
                                resource: BindingResource::TextureView(
                                    &tex.create_view(&Default::default()),
                                ),
                            },
                            BindGroupEntry {
                                binding: 1,
                                resource: BindingResource::Sampler(&self.image_sampler),
                            },
                        ],
                    });
                    CachedTexture {
                        _texture: tex,
                        bind,
                    }
                });

                let x = p.col as f32 * CELL_WIDTH + p.offset_x as f32 / screen.zoom().max(0.5);
                let y = p.row as f32 * CELL_HEIGHT + p.offset_y as f32 / screen.zoom().max(0.5);
                let w = p.cols as f32 * CELL_WIDTH;
                let h = p.rows as f32 * CELL_HEIGHT;
                let iw = p.image_width as f32;
                let ih = p.image_height as f32;
                let uv_rect = [
                    p.crop[0] as f32 / iw,
                    p.crop[1] as f32 / ih,
                    p.crop[2] as f32 / iw,
                    p.crop[3] as f32 / ih,
                ];
                self.image_draws.push(ImageDraw {
                    serial: p.serial,
                    z: p.z,
                    quad: ImageQuad {
                        dst_rect: ndc_rect(x, y, w, h, view),
                        uv_rect,
                    },
                });
            }
            self.image_textures
                .retain(|serial, _| active_serials.contains(serial));
            self.image_draws.sort_by_key(|d| d.z);
        }

        screen.clear_dirty();
    }

    pub fn draw(&mut self, target: &TextureView, encoder: &mut CommandEncoder) {
        let Some(view) = self.last else { return };
        // If the dynamic atlas overflows, the packed texture also handles
        // unstyled glyphs without dropping any cells from this frame.
        let cached = self.glyphs.prepare(
            &self.device,
            &self.queue,
            view,
            self.lines.iter().flat_map(|l| l.ink.iter()),
        );
        self.quads.clear();
        self.quads
            .extend(self.lines.iter().flat_map(|l| l.background.iter().copied()));
        self.backgrounds = self.quads.len() as u32;
        self.quads.extend(
            self.lines
                .iter()
                .flat_map(|l| l.ink.iter().filter(|q| !cached || !q.cached()).copied()),
        );
        let data = bytemuck::cast_slice(&self.quads);
        if data.len() as u64 > self.instances.size() {
            self.instances = Self::buffer(&self.device, data.len().next_power_of_two() as u64)
        }
        if !data.is_empty() {
            self.queue.write_buffer(&self.instances, 0, data);
        }

        if !self.image_draws.is_empty() {
            let img_quads: Vec<ImageQuad> = self.image_draws.iter().map(|d| d.quad).collect();
            let img_bytes = bytemuck::cast_slice(&img_quads);
            if img_bytes.len() as u64 > self.image_instances.size() {
                self.image_instances =
                    Self::buffer(&self.device, img_bytes.len().next_power_of_two() as u64);
            }
            self.queue.write_buffer(&self.image_instances, 0, img_bytes);
        }

        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("VT background, Kitty graphics and glyphs"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: target,
                depth_slice: None,
                resolve_target: None,
                ops: Operations {
                    load: LoadOp::Clear(wgpu::Color {
                        r: f64::from(self.background[0]) / 255.,
                        g: f64::from(self.background[1]) / 255.,
                        b: f64::from(self.background[2]) / 255.,
                        a: f64::from(self.background[3]) / 255.,
                    }),
                    store: StoreOp::Store,
                },
            })],
            ..Default::default()
        });

        // 1. Cell backgrounds
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.bind, &[]);
        if self.backgrounds > 0 {
            pass.set_vertex_buffer(0, self.instances.slice(..));
            pass.draw(0..4, 0..self.backgrounds);
        }

        // 2. Under-text Kitty images (z < 0)
        self.draw_images(&mut pass, |z| z < 0);

        // 3. Glyphs & decorations
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.bind, &[]);
        let ink_count = self.quads.len() as u32 - self.backgrounds;
        if ink_count > 0 {
            pass.set_vertex_buffer(
                0,
                self.instances
                    .slice(self.backgrounds as u64 * std::mem::size_of::<Quad>() as u64..),
            );
            pass.draw(0..4, 0..ink_count);
        }
        if cached {
            self.glyphs.draw(&mut pass);
        }

        // 4. Over-text Kitty images (z >= 0)
        self.draw_images(&mut pass, |z| z >= 0);
    }

    fn draw_images(&self, pass: &mut RenderPass<'_>, predicate: impl Fn(i32) -> bool) {
        if self.image_draws.is_empty() {
            return;
        }
        let stride = std::mem::size_of::<ImageQuad>() as u64;
        let mut bound = false;
        for (i, draw) in self.image_draws.iter().enumerate() {
            if !predicate(draw.z) {
                continue;
            }
            let Some(tex) = self.image_textures.get(&draw.serial) else {
                continue;
            };
            if !bound {
                pass.set_pipeline(&self.image_pipeline);
                bound = true;
            }
            pass.set_bind_group(0, &tex.bind, &[]);
            pass.set_vertex_buffer(0, self.image_instances.slice(i as u64 * stride..));
            pass.draw(0..4, 0..1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn congminal_palette_and_cell_metrics() {
        assert_eq!(CELL_WIDTH, 9.0);
        assert_eq!(CELL_HEIGHT, 20.0);
        assert_eq!(BG, [0x17, 0x1B, 0x22]);
        assert_eq!(FG, [0xDC, 0xE3, 0xED]);
        assert_eq!(CURSOR_COLOR, [0xB7, 0xD8, 0xFF]);
        assert_eq!(SELECTION_BG, [0x30, 0x4B, 0x67]);
        assert_eq!(ANSI[0], [0x10, 0x13, 0x18]);
        assert_eq!(ANSI[1], [0xF4, 0x77, 0x83]);
        assert_eq!(ANSI[15], [0xF7, 0xF9, 0xFC]);
    }
}
