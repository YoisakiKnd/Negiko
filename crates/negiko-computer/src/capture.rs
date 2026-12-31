use anyhow::{Result, ensure};
use std::io::{self, Write};
const MAX: usize = 2 * 1024 * 1024;
#[derive(Default)]
struct Buffer(Vec<u8>);
impl Write for Buffer {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > MAX - self.0.len() {
            return Err(io::Error::other("PNG exceeds 2 MiB"));
        }
        self.0.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
pub(crate) fn encode(w: u32, h: u32, color: png::ColorType, pixels: &[u8]) -> Result<Vec<u8>> {
    ensure!(w > 0 && h > 0, "empty crop");
    let mut out = Buffer::default();
    let mut encoder = png::Encoder::new(&mut out, w, h);
    encoder.set_color(color);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(pixels)?;
    writer.finish()?;
    Ok(out.0)
}
#[cfg(any(target_os = "macos", test))]
pub(crate) fn crop(data: &[u8], window: crate::Rect, roi: crate::Rect) -> Result<Vec<u8>> {
    use anyhow::Context;
    let mut decoder = png::Decoder::new(io::Cursor::new(data));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info()?;
    let size = reader
        .output_buffer_size()
        .filter(|n| *n <= 64 << 20)
        .context("excessive PNG size")?;
    ensure!(
        window.w > 0
            && window.h > 0
            && roi.x >= 0
            && roi.y >= 0
            && roi.w > 0
            && roi.h > 0
            && roi.w <= window.w
            && roi.h <= window.h
            && roi.x as u32 <= window.w - roi.w
            && roi.y as u32 <= window.h - roi.h,
        "invalid ROI"
    );
    let mut decoded = vec![0; size];
    let frame = reader.next_frame(&mut decoded)?;
    let scale = |n: u32, pixels: u32, logical: u32| {
        (u64::from(n) * u64::from(pixels) / u64::from(logical)) as usize
    };
    let (l, t) = (
        scale(roi.x as u32, frame.width, window.w),
        scale(roi.y as u32, frame.height, window.h),
    );
    let (r, b) = (
        scale(roi.x as u32 + roi.w, frame.width, window.w),
        scale(roi.y as u32 + roi.h, frame.height, window.h),
    );
    let stride = frame.line_size;
    let channels = frame.color_type.samples();
    ensure!(
        stride == frame.width as usize * channels && r > l && b > t,
        "unsupported PNG geometry"
    );
    let mut pixels = Vec::with_capacity((r - l) * (b - t) * channels);
    for y in t..b {
        pixels.extend_from_slice(&decoded[y * stride + l * channels..y * stride + r * channels]);
    }
    encode((r - l) as u32, (b - t) as u32, frame.color_type, &pixels)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retina_roi() {
        let png = encode(8, 6, png::ColorType::Grayscale, &[0; 48]).unwrap();
        let bytes = crop(
            &png,
            crate::Rect {
                x: 5,
                y: 8,
                w: 4,
                h: 3,
            },
            crate::Rect {
                x: 1,
                y: 1,
                w: 2,
                h: 1,
            },
        )
        .unwrap();
        assert_eq!(&bytes[16..24], &[0, 0, 0, 4, 0, 0, 0, 2]);
    }
}
