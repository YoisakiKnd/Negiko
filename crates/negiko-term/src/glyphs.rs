//! Glyphon caches masks at the actual physical cell size. Custom glyphs keep
//! vt100's column positions authoritative: no host font lookup, shaping, or
//! platform-dependent fallback widths are involved.
use super::{FONT, Quad, Viewport};
use glyphon::{self as g, CustomGlyph};
use wgpu::{Device, Queue, TextureFormat};

pub(super) struct Glyphs {
    fonts: g::FontSystem,
    empty: g::Buffer,
    cache: g::SwashCache,
    atlas: g::TextAtlas,
    renderer: g::TextRenderer,
    viewport: g::Viewport,
    cells: Vec<CustomGlyph>,
}
impl Glyphs {
    pub fn new(device: &Device, queue: &Queue, format: TextureFormat) -> Self {
        let cache = g::Cache::new(device);
        let mode = if format.is_srgb() {
            g::ColorMode::Accurate
        } else {
            g::ColorMode::Web
        };
        let mut atlas = g::TextAtlas::with_color_mode(device, queue, &cache, format, mode);
        Self {
            fonts: g::FontSystem::new_with_locale_and_db(
                "en-US".into(),
                g::fontdb::Database::new(),
            ),
            empty: g::Buffer::new_empty(g::Metrics::new(16., 18.)),
            cache: g::SwashCache::new(),
            renderer: g::TextRenderer::new(&mut atlas, device, Default::default(), None),
            atlas,
            viewport: g::Viewport::new(device, &cache),
            cells: vec![],
        }
    }
    pub fn prepare<'a>(
        &mut self,
        device: &Device,
        queue: &Queue,
        view: Viewport,
        ink: impl Iterator<Item = &'a Quad>,
    ) -> bool {
        let Viewport { width, height, .. } = view;
        self.viewport.update(queue, g::Resolution { width, height });
        self.cells.clear();
        let (sx, sy) = (width as f32 * 0.5, height as f32 * 0.5);
        self.cells.extend(ink.filter(|q| q.cached()).map(|q| {
            let [r, g, b, a] = q.color;
            CustomGlyph {
                id: q.glyph[0] as u16,
                left: ((q.rect[0] + 1.) * sx).round(),
                top: ((1. - q.rect[1]) * sy).round(),
                width: (q.rect[2] * sx).round(),
                height: (-q.rect[3] * sy).round(),
                color: Some(g::Color::rgba(r, g, b, a)),
                snap_to_physical_pixel: true,
                metadata: 0,
            }
        }));
        self.atlas.trim();
        self.renderer
            .prepare_with_custom(
                device,
                queue,
                &mut self.fonts,
                &mut self.atlas,
                &self.viewport,
                [g::TextArea {
                    buffer: &self.empty,
                    left: 0.,
                    top: 0.,
                    scale: 1.,
                    bounds: g::TextBounds::default(),
                    default_color: g::Color::rgb(255, 255, 255),
                    custom_glyphs: &self.cells,
                }],
                &mut self.cache,
                |request| Some(rasterize(request)),
            )
            .is_ok()
    }
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>) {
        self.renderer
            .render(&self.atlas, &self.viewport, pass)
            .expect("prepared glyphon atlas");
    }
}
fn rasterize(req: g::RasterizeCustomGlyphRequest) -> g::RasterizedCustomGlyph {
    let code = req.id as usize;
    let base = (code / 512) * 16 * 1024 + (code % 512) * 2;
    let (w, h) = (req.width as usize, req.height as usize);
    let columns = if w * 4 > h * 3 { 16 } else { 8 };
    let mut data = Vec::with_capacity(w * h);
    for y in 0..h {
        let row = base + (y * 16 / h) * 1024;
        for x in 0..w {
            let bit = x * columns / w;
            data.push(if FONT[row + bit / 8] & (128 >> (bit % 8)) != 0 {
                255
            } else {
                0
            });
        }
    }
    g::RasterizedCustomGlyph {
        data,
        content_type: g::ContentType::Mask,
    }
}
