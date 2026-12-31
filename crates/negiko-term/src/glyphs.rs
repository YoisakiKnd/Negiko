//! Glyphon caches anti-aliased TrueType / CJK / Color-Emoji glyph masks at the
//! physical cell size on native hosts, keeping VT column positions authoritative.
//! On `wasm32` (or when no host TrueType glyph exists, e.g. embedded PUA icons),
//! it falls back cleanly to the packed 1-bit `negiko-bmp.bin` bitmap atlas.
use super::{FONT, Quad, Viewport};
use glyphon::{self as g, CustomGlyph};
use std::collections::HashMap;
use wgpu::{Device, Queue, TextureFormat};

#[cfg(not(target_arch = "wasm32"))]
const PREFERRED_MONO: &[&str] = &[
    "Maple Mono NF CN",
    "Maple Mono NF",
    "Maple Mono CN",
    "Maple Mono",
    "JetBrains Mono",
    "SF Mono",
    ".SF NS Mono",
    "Menlo",
    "Monaco",
    "Cascadia Mono",
    "Consolas",
    "DejaVu Sans Mono",
    "Liberation Mono",
];

const MAX_INTERNED_GLYPHS: usize = 60_000;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct GlyphKey {
    pub text: String,
    /// Bit 0 = wide, bit 1 = bold, bit 2 = italic.
    pub flags: u8,
}

pub(super) struct Glyphs {
    /// Empty font system passed to `glyphon::TextRenderer::prepare_with_custom`
    /// (since `self.empty` has no text runs), keeping `raster_fonts` disjointly
    /// borrowable inside the custom rasterization callback.
    empty_fonts: g::FontSystem,
    empty: g::Buffer,
    empty_cache: g::SwashCache,
    #[cfg(not(target_arch = "wasm32"))]
    raster_fonts: g::FontSystem,
    #[cfg(not(target_arch = "wasm32"))]
    raster_cache: g::SwashCache,
    #[cfg(not(target_arch = "wasm32"))]
    primary_family: Option<String>,
    atlas: g::TextAtlas,
    renderer: g::TextRenderer,
    viewport: g::Viewport,
    cells: Vec<CustomGlyph>,
    intern_map: HashMap<GlyphKey, u16>,
    entries: Vec<GlyphKey>,
}

#[cfg(not(target_arch = "wasm32"))]
fn resolve_primary_family(fonts: &g::FontSystem) -> Option<String> {
    for candidate in PREFERRED_MONO {
        for face in fonts.db().faces() {
            if let Some((actual, _)) = face
                .families
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(candidate))
            {
                return Some(actual.clone());
            }
        }
    }
    None
}

#[cfg(not(target_arch = "wasm32"))]
fn is_box_drawing_or_block(text: &str) -> bool {
    let mut chars = text.chars();
    let Some(c) = chars.next() else {
        return false;
    };
    chars.next().is_none() && matches!(c as u32, 0x2500..=0x259F | 0x2800..=0x28FF)
}

#[cfg(not(target_arch = "wasm32"))]
fn rasterize_native(
    req: g::RasterizeCustomGlyphRequest,
    entry: &GlyphKey,
    fonts: &mut g::FontSystem,
    cache: &mut g::SwashCache,
    primary_family: Option<&str>,
) -> g::RasterizedCustomGlyph {
    let (w, h) = (req.width as usize, req.height as usize);
    if w == 0 || h == 0 {
        return g::RasterizedCustomGlyph {
            data: Vec::new(),
            content_type: g::ContentType::Mask,
        };
    }

    let bold = (entry.flags & 2) != 0;
    let italic = (entry.flags & 4) != 0;
    let font_px = (req.height as f32 * 0.74).max(8.0);
    let line_h = req.height as f32;

    let mut buffer = g::Buffer::new(fonts, g::Metrics::new(font_px, line_h));
    buffer.set_size(Some(req.width as f32 * 2.5), Some(line_h * 2.0));
    let family = match primary_family {
        Some(name) => g::Family::Name(name),
        None => g::Family::Monospace,
    };
    let attrs = g::Attrs::new()
        .family(family)
        .weight(if bold {
            g::Weight::BOLD
        } else {
            g::Weight::NORMAL
        })
        .style(if italic {
            g::Style::Italic
        } else {
            g::Style::Normal
        });
    buffer.set_text(&entry.text, &attrs, g::Shaping::Advanced, None);
    buffer.shape_until_scroll(fonts, false);

    let mut mask = vec![0u8; w * h];
    let mut color_buf: Option<Vec<u8>> = None;
    let mut drew_any = false;

    for run in buffer.layout_runs() {
        let baseline_y = run.line_y.round() as i32;
        let x_pad = if run.glyphs.len() == 1 && !is_box_drawing_or_block(&entry.text) {
            ((w as f32 - run.line_w) * 0.5).clamp(0.0, 2.0).round() as i32
        } else {
            0
        };
        for glyph in run.glyphs {
            if glyph.glyph_id == 0 {
                continue;
            }
            let physical = glyph.physical((0.0, 0.0), 1.0);
            let Some(image) = cache.get_image_uncached(fonts, physical.cache_key) else {
                continue;
            };
            let sw = image.placement.width as usize;
            let sh = image.placement.height as usize;
            if sw == 0 || sh == 0 {
                continue;
            }
            let dst_x0 = x_pad + physical.x + image.placement.left;
            let dst_y0 = baseline_y + physical.y - image.placement.top;

            match image.content {
                g::SwashContent::Mask => {
                    for sy in 0..sh {
                        let dy = dst_y0 + sy as i32;
                        if dy < 0 || dy >= h as i32 {
                            continue;
                        }
                        let src_row = sy * sw;
                        let dst_row = dy as usize * w;
                        for sx in 0..sw {
                            let dx = dst_x0 + sx as i32;
                            if dx < 0 || dx >= w as i32 {
                                continue;
                            }
                            let a = image.data[src_row + sx];
                            if a == 0 {
                                continue;
                            }
                            drew_any = true;
                            let idx = dst_row + dx as usize;
                            if let Some(rgba) = color_buf.as_mut() {
                                let p = idx * 4;
                                rgba[p] = 255;
                                rgba[p + 1] = 255;
                                rgba[p + 2] = 255;
                                rgba[p + 3] = rgba[p + 3].max(a);
                            } else {
                                let prev = u16::from(mask[idx]);
                                let cur = u16::from(a);
                                let blended = cur + (prev * (255 - cur) + 127) / 255;
                                mask[idx] = blended.min(255) as u8;
                            }
                        }
                    }
                }
                g::SwashContent::SubpixelMask => {
                    for sy in 0..sh {
                        let dy = dst_y0 + sy as i32;
                        if dy < 0 || dy >= h as i32 {
                            continue;
                        }
                        let src_row = sy * sw * 3;
                        let dst_row = dy as usize * w;
                        for sx in 0..sw {
                            let dx = dst_x0 + sx as i32;
                            if dx < 0 || dx >= w as i32 {
                                continue;
                            }
                            let sp = src_row + sx * 3;
                            let a = ((u16::from(image.data[sp])
                                + u16::from(image.data[sp + 1])
                                + u16::from(image.data[sp + 2]))
                                / 3) as u8;
                            if a == 0 {
                                continue;
                            }
                            drew_any = true;
                            let idx = dst_row + dx as usize;
                            let prev = u16::from(mask[idx]);
                            let cur = u16::from(a);
                            let blended = cur + (prev * (255 - cur) + 127) / 255;
                            mask[idx] = blended.min(255) as u8;
                        }
                    }
                }
                g::SwashContent::Color => {
                    let rgba = color_buf.get_or_insert_with(|| {
                        let mut buf = vec![0u8; w * h * 4];
                        for (i, &a) in mask.iter().enumerate() {
                            if a > 0 {
                                buf[i * 4] = 255;
                                buf[i * 4 + 1] = 255;
                                buf[i * 4 + 2] = 255;
                                buf[i * 4 + 3] = a;
                            }
                        }
                        buf
                    });
                    for sy in 0..sh {
                        let dy = dst_y0 + sy as i32;
                        if dy < 0 || dy >= h as i32 {
                            continue;
                        }
                        let src_row = sy * sw * 4;
                        let dst_row = dy as usize * w;
                        for sx in 0..sw {
                            let dx = dst_x0 + sx as i32;
                            if dx < 0 || dx >= w as i32 {
                                continue;
                            }
                            let sp = src_row + sx * 4;
                            let sa = image.data[sp + 3];
                            if sa == 0 {
                                continue;
                            }
                            drew_any = true;
                            let dp = (dst_row + dx as usize) * 4;
                            if sa == 255 || rgba[dp + 3] == 0 {
                                rgba[dp..dp + 4].copy_from_slice(&image.data[sp..sp + 4]);
                            } else {
                                let inv = 255 - u16::from(sa);
                                for c in 0..4 {
                                    let s = u16::from(image.data[sp + c]);
                                    let d = u16::from(rgba[dp + c]);
                                    rgba[dp + c] =
                                        ((s * u16::from(sa) + d * inv + 127) / 255).min(255) as u8;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(rgba) = color_buf {
        return g::RasterizedCustomGlyph {
            data: rgba,
            content_type: g::ContentType::Color,
        };
    }

    if drew_any {
        return g::RasterizedCustomGlyph {
            data: mask,
            content_type: g::ContentType::Mask,
        };
    }

    rasterize_bitmap(entry, w, h)
}

fn rasterize_bitmap(entry: &GlyphKey, w: usize, h: usize) -> g::RasterizedCustomGlyph {
    if w == 0 || h == 0 {
        return g::RasterizedCustomGlyph {
            data: Vec::new(),
            content_type: g::ContentType::Mask,
        };
    }
    let ch = entry.text.chars().next().unwrap_or('\u{fffd}');
    let code = if ch as u32 > 0xffff {
        0xfffdusize
    } else {
        ch as usize
    };
    let base = (code / 512) * 16 * 1024 + (code % 512) * 2;
    let wide = (entry.flags & 1) != 0;
    let bold = (entry.flags & 2) != 0;
    let italic = (entry.flags & 4) != 0;
    let columns = if wide || w * 4 > h * 3 { 16 } else { 8 };
    let mut data = Vec::with_capacity(w * h);
    let ink = |px: isize, py: usize| -> bool {
        if px < 0 || px >= columns as isize || py >= 16 {
            return false;
        }
        let bit = px as usize;
        let row = base + py * 1024;
        FONT[row + bit / 8] & (128 >> (bit % 8)) != 0
    };
    for y in 0..h {
        let py = (y * 16 / h).min(15);
        let shear = if italic { (8 - py as isize) / 4 } else { 0 };
        for x in 0..w {
            let px = (x * columns / w) as isize - shear;
            let on = ink(px, py) || (bold && ink(px - 1, py));
            data.push(if on { 255 } else { 0 });
        }
    }
    g::RasterizedCustomGlyph {
        data,
        content_type: g::ContentType::Mask,
    }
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
        #[cfg(not(target_arch = "wasm32"))]
        let raster_fonts = g::FontSystem::new();
        #[cfg(not(target_arch = "wasm32"))]
        let primary_family = resolve_primary_family(&raster_fonts);
        Self {
            empty_fonts: g::FontSystem::new_with_locale_and_db(
                "en-US".into(),
                g::fontdb::Database::new(),
            ),
            empty: g::Buffer::new_empty(g::Metrics::new(16., 20.)),
            empty_cache: g::SwashCache::new(),
            #[cfg(not(target_arch = "wasm32"))]
            raster_fonts,
            #[cfg(not(target_arch = "wasm32"))]
            raster_cache: g::SwashCache::new(),
            #[cfg(not(target_arch = "wasm32"))]
            primary_family,
            renderer: g::TextRenderer::new(&mut atlas, device, Default::default(), None),
            atlas,
            viewport: g::Viewport::new(device, &cache),
            cells: vec![],
            intern_map: HashMap::new(),
            entries: Vec::new(),
        }
    }

    pub fn needs_reset(&self) -> bool {
        self.entries.len() >= MAX_INTERNED_GLYPHS
    }

    pub fn reset_interner(&mut self) {
        self.intern_map.clear();
        self.entries.clear();
        self.atlas.trim();
    }

    /// Intern a cell grapheme + style flags into a stable non-zero `u16` custom glyph ID.
    pub fn intern(&mut self, text: &str, flags: u8) -> u16 {
        let key = GlyphKey {
            text: text.to_owned(),
            flags,
        };
        if let Some(&id) = self.intern_map.get(&key) {
            return id;
        }
        let id = (self.entries.len() + 1).min(u16::MAX as usize) as u16;
        if (id as usize) > self.entries.len() {
            self.entries.push(key.clone());
            self.intern_map.insert(key, id);
        }
        id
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

        let entries = &self.entries;
        #[cfg(not(target_arch = "wasm32"))]
        let raster_fonts = &mut self.raster_fonts;
        #[cfg(not(target_arch = "wasm32"))]
        let raster_cache = &mut self.raster_cache;
        #[cfg(not(target_arch = "wasm32"))]
        let primary_family = self.primary_family.as_deref();

        self.renderer
            .prepare_with_custom(
                device,
                queue,
                &mut self.empty_fonts,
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
                &mut self.empty_cache,
                |request| {
                    let entry = request
                        .id
                        .checked_sub(1)
                        .and_then(|idx| entries.get(idx as usize))?;
                    #[cfg(not(target_arch = "wasm32"))]
                    {
                        Some(rasterize_native(
                            request,
                            entry,
                            raster_fonts,
                            raster_cache,
                            primary_family,
                        ))
                    }
                    #[cfg(target_arch = "wasm32")]
                    {
                        Some(rasterize_bitmap(
                            entry,
                            request.width as usize,
                            request.height as usize,
                        ))
                    }
                },
            )
            .is_ok()
    }

    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>) {
        self.renderer
            .render(&self.atlas, &self.viewport, pass)
            .expect("prepared glyphon atlas");
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn native_rasterizer_produces_antialiased_truetype_bold_italic_and_non_bmp() {
        let mut fonts = g::FontSystem::new();
        let mut cache = g::SwashCache::new();
        let primary = resolve_primary_family(&fonts);
        assert!(
            !fonts.db().is_empty(),
            "expected system fonts to be loaded by FontSystem::new()"
        );

        let make_req = |w: u16, h: u16| g::RasterizeCustomGlyphRequest {
            id: 1,
            width: w,
            height: h,
            x_bin: g::SubpixelBin::Zero,
            y_bin: g::SubpixelBin::Zero,
            scale: 1.0,
        };

        // Crisp 2x HiDPI cell (18x40): smooth anti-aliased coverage MUST have intermediate alpha values (1..254)
        let normal = rasterize_native(
            make_req(18, 40),
            &GlyphKey {
                text: "g".into(),
                flags: 0,
            },
            &mut fonts,
            &mut cache,
            primary.as_deref(),
        );
        assert_eq!(normal.content_type, g::ContentType::Mask);
        assert!(
            normal.data.iter().any(|&a| a > 0 && a < 255),
            "expected smooth anti-aliased alpha coverage (1..254), not 1-bit bitmap"
        );

        // Bold + Italic glyph rasterizes non-empty smooth coverage
        let bold_italic = rasterize_native(
            make_req(18, 40),
            &GlyphKey {
                text: "R".into(),
                flags: 2 | 4,
            },
            &mut fonts,
            &mut cache,
            primary.as_deref(),
        );
        assert!(bold_italic.data.iter().any(|&a| a > 0));

        // Non-BMP Unicode (> U+FFFF) does NOT collapse into U+FFFD and rasterizes non-empty pixels
        let non_bmp = rasterize_native(
            make_req(36, 40),
            &GlyphKey {
                text: "🚀".into(),
                flags: 1,
            },
            &mut fonts,
            &mut cache,
            primary.as_deref(),
        );
        assert!(non_bmp.data.iter().any(|&a| a > 0));
    }
}
