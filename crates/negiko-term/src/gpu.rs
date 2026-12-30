//! Display-independent VT grid → two instanced quad batches. No platform fonts,
//! storage buffers or compute shaders: the same pipeline runs on WebGL2.
#[path = "glyphs.rs"]
mod glyphs;
use crate::{Color, ScreenState};
use bytemuck::{Pod, Zeroable};
use wgpu::*;

pub const CELL_WIDTH: f32 = 8.;
pub const CELL_HEIGHT: f32 = 18.;
const FONT: &[u8; 1024 * 2048] = include_bytes!("../assets/negiko-bmp.bin");
pub const FONT_LICENSE: &str = concat!(
    include_str!("../assets/NOTICE.txt"),
    "\n",
    include_str!("../assets/OFL-1.1.txt")
);
type Rgb = [u8; 3];
const FG: Rgb = [220, 231, 228];
const BG: Rgb = [15, 25, 29];
const ANSI: [Rgb; 16] = [
    [0, 0, 0],
    [205, 49, 49],
    [13, 188, 121],
    [229, 229, 16],
    [36, 114, 200],
    [188, 63, 188],
    [17, 168, 205],
    [229, 229, 229],
    [102, 102, 102],
    [241, 76, 76],
    [35, 209, 139],
    [245, 245, 67],
    [59, 142, 234],
    [214, 112, 214],
    [41, 184, 219],
    [255, 255, 255],
];
fn rgb(color: Color, default: Rgb) -> Rgb {
    match color {
        Color::Default => default,
        Color::Rgb(r, g, b) => [r, g, b],
        Color::Idx(i) => match i {
            0..=15 => ANSI[i as usize],
            16..=231 => {
                let n = i - 16;
                [n / 36, n / 6 % 6, n % 6].map(|v| [0, 95, 135, 175, 215, 255][v as usize])
            }
            _ => [8 + (i - 232) * 10; 3],
        },
    }
}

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
    // Bold/italic masks need shader dilation/shear in addition to coverage.
    fn cached(&self) -> bool {
        self.glyph[0] != 0 && self.glyph[1] < 2
    }
}
impl Line {
    fn rebuild(&mut self, screen: &ScreenState, row: u16, view: Viewport) {
        self.background.clear();
        self.ink.clear();
        let make = |x: f32, y: f32, w: f32, h: f32, color: Rgb, glyph: [u32; 2]| {
            let px = |v: f32| (v * view.scale).round();
            let sx = 2. / view.width as f32;
            let sy = -2. / view.height as f32;
            Quad {
                rect: [
                    px(x) * sx - 1.,
                    px(y) * sy + 1.,
                    (px(x + w) - px(x)) * sx,
                    (px(y + h) - px(y)) * sy,
                ],
                color: [color[0], color[1], color[2], 255],
                glyph,
            }
        };
        let cols = screen.size().1;
        let (cy, cx) = screen.cursor_position();
        let cursor = (cy, cx.min(cols - 1));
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
            let cursor_here = screen.cursor_visible() && (row, col) <= cursor && cursor <= last;
            let mut fg = rgb(cell.fgcolor(), FG);
            let mut bg = rgb(cell.bgcolor(), BG);
            if cell.dim() {
                fg = fg.map(|n| n / 2)
            }
            if cell.inverse() ^ selected {
                std::mem::swap(&mut fg, &mut bg)
            }
            if cursor_here {
                bg = [112, 234, 190];
                fg = BG
            }
            if bg != BG {
                self.background
                    .push(make(x, y, width, CELL_HEIGHT, bg, [0, 0]));
            }
            let style =
                u32::from(wide) | u32::from(cell.bold()) << 1 | u32::from(cell.italic()) << 2;
            for c in cell.contents().chars().filter(|&c| c != ' ') {
                let code = if c as u32 > 0xffff { 0xfffd } else { c as u32 };
                self.ink
                    .push(make(x, y + 1., width, 16., fg, [code, style]));
            }
            if cell.underline() {
                self.ink.push(make(x, y + 16., width, 1., fg, [0, 0]));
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
    glyphs: glyphs::Glyphs,
    instances: Buffer,
    lines: Vec<Line>,
    quads: Vec<Quad>,
    backgrounds: u32,
    last: Option<Viewport>,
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
        Self {
            device: device.clone(),
            queue: queue.clone(),
            pipeline,
            bind,
            glyphs: glyphs::Glyphs::new(device, queue, format),
            instances,
            lines: vec![],
            quads: vec![],
            backgrounds: 0,
            last: None,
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
        let all =
            self.last.replace(view) != Some(view) || self.lines.len() != screen.size().0 as usize;
        self.lines
            .resize_with(screen.size().0 as usize, Line::default);
        for (row, line) in self.lines.iter_mut().enumerate() {
            if all || screen.dirty_rows().contains(&(row as u16)) {
                line.rebuild(screen, row as u16, view)
            }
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
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("VT background and glyphs"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: target,
                depth_slice: None,
                resolve_target: None,
                ops: Operations {
                    load: LoadOp::Clear(wgpu::Color {
                        r: 15. / 255.,
                        g: 25. / 255.,
                        b: 29. / 255.,
                        a: 1.,
                    }),
                    store: StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.bind, &[]);
        for range in [
            0..self.backgrounds,
            self.backgrounds..self.quads.len() as u32,
        ] {
            if !range.is_empty() {
                // WebGL2 has no base-instance draw. Move the vertex binding instead.
                pass.set_vertex_buffer(
                    0,
                    self.instances
                        .slice(range.start as u64 * std::mem::size_of::<Quad>() as u64..),
                );
                pass.draw(0..4, 0..range.len() as u32);
            }
        }
        if cached {
            self.glyphs.draw(&mut pass);
        }
    }
}
