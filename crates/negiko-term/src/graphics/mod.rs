//! Kitty 静态图像 + iTerm2 OSC 1337 内联图像：
//! 支持直接传输、分块、大单包流式解码、多格式（PNG/JPEG/GIF/WebP/BMP）、查询、普通/Unicode 放置；
//! 本地可信会话可选开启 `t=f` / `t=t` 文件读取（远程 SSH / Cloud 沙箱默认严格关闭）。
//! 协议：
//! - https://sw.kovidgoyal.net/kitty/graphics-protocol/
//! - https://iterm2.com/documentation-images.html
mod control;
mod placeholder;
use crate::{
    clock::Instant,
    image::Image,
    resources::{Budget, Kind, Lease, Scope, Tracked},
};
use control::Control;
pub use placeholder::{PLACEHOLDER, Placeholder};
use std::{fmt::Write, io::Cursor, sync::Arc, time::Duration};

pub const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_PIXELS: usize = 4 * 1024 * 1024;
/// Upper bound for a single APC packet (covers up to 16 MiB base64 payload + header).
const MAX_PACKET: usize = 24 * 1024 * 1024;
const IMAGE_COUNT: usize = 16;
const PLACEMENT_COUNT: usize = 32;
struct Stored {
    id: u32,
    image: Image,
    used: u64,
}
struct Transfer {
    control: Control,
    data: Tracked<Vec<u8>>,
    padded: bool,
    started: Instant,
}
#[derive(Clone, Copy, Debug)]
pub struct Placement {
    pub id: u32,
    pub image: u32,
    pub columns: u32,
    pub rows: u32,
    pub line: u64,
    pub column: usize,
    pub alternate: bool,
    pub virtual_: bool,
    pub crop: [u32; 4],
    pub offset: [u32; 2],
    pub z: i32,
}
pub struct Tile<'a> {
    image: &'a Image,
    pub width: usize,
    pub height: usize,
    crop: [u32; 4],
}
impl Tile<'_> {
    pub fn image(&self) -> &Image {
        self.image
    }
    pub fn crop(&self) -> [u32; 4] {
        self.crop
    }
    pub fn pixel(&self, x: usize, y: usize) -> Option<[u8; 4]> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let sx = self.crop[0] as usize + x * self.crop[2] as usize / self.width;
        let sy = self.crop[1] as usize + y * self.crop[3] as usize / self.height;
        let at = (sy * self.image.width + sx) * 4;
        Some(self.image.rgba()[at..at + 4].try_into().unwrap())
    }
}
pub struct Reply {
    bytes: [u8; 128],
    len: usize,
    pub advance: Option<(usize, usize)>,
}
impl Reply {
    fn new(c: Control, message: &str) -> Self {
        let mut reply = Self {
            bytes: [0; 128],
            len: 0,
            advance: None,
        };
        if c.id != 0 && c.quiet < 2 && (c.quiet == 0 || message != "OK") {
            let _ = write!(reply, "\x1b_Gi={}", c.id);
            if c.placement != 0 {
                let _ = write!(reply, ",p={}", c.placement);
            }
            let _ = write!(reply, ";{message}\x1b\\");
        }
        reply
    }
    pub fn bytes(&self) -> &[u8] {
        &self.bytes[..self.len]
    }
}
impl std::fmt::Write for Reply {
    fn write_str(&mut self, s: &str) -> std::fmt::Result {
        if s.len() > self.bytes.len() - self.len {
            return Err(std::fmt::Error);
        }
        self.bytes[self.len..self.len + s.len()].copy_from_slice(s.as_bytes());
        self.len += s.len();
        Ok(())
    }
}
pub struct Graphics {
    pool: Arc<Budget>,
    images: [Option<Stored>; IMAGE_COUNT],
    placements: [Option<Placement>; PLACEMENT_COUNT],
    pending: Option<Transfer>,
    packet: Option<Tracked<Vec<u8>>>,
    meta: Option<Lease>,
    bad: bool,
    active: bool,
    allow_local_files: bool,
    pub revision: u64,
    next_id: u32,
    underline_colors: [Option<crate::term::Color>; 256],
}
impl Graphics {
    pub fn new(pool: Arc<Budget>) -> Self {
        Self {
            pool,
            images: std::array::from_fn(|_| None),
            placements: [None; PLACEMENT_COUNT],
            pending: None,
            packet: None,
            meta: None,
            bad: false,
            active: false,
            allow_local_files: false,
            revision: 0,
            next_id: 1,
            underline_colors: [None; 256],
        }
    }
    pub fn set_allow_local_files(&mut self, allow: bool) {
        self.allow_local_files = allow;
    }
    pub fn allow_local_files(&self) -> bool {
        self.allow_local_files
    }
    /// Cell.marks low 17 bits remain the mark id; high 15 bits reference this immutable table.
    /// No slot reuse: history can never be retargeted to a newer placement color.
    pub fn underline_index(&mut self, color: crate::term::Color) -> u32 {
        if color == crate::term::Color::DEFAULT {
            return 0;
        }
        if self.meta.is_none() {
            self.meta = self
                .pool
                .lease(Kind::Image, std::mem::size_of::<Self>())
                .ok();
        }
        if self.meta.is_none() {
            return 32767;
        }
        if let Some(i) = self.underline_colors.iter().position(|c| *c == Some(color)) {
            return i as u32 + 1;
        }
        if let Some(i) = self.underline_colors.iter().position(Option::is_none) {
            self.underline_colors[i] = Some(color);
            return i as u32 + 1;
        }
        32767 // Exhaustion hides the placeholder instead of choosing the wrong placement.
    }
    pub fn underline_color(&self, marks: u32) -> Option<crate::term::Color> {
        let index = marks >> 17;
        if index == 0 {
            Some(crate::term::Color::DEFAULT)
        } else {
            self.underline_colors
                .get(index as usize - 1)
                .copied()
                .flatten()
        }
    }
    pub fn expire(&mut self) {
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.started.elapsed() > Duration::from_secs(30))
        {
            self.pending = None;
        }
    }
    pub fn finish_input(&mut self) {
        self.pending = None;
        self.packet = None;
        self.active = false;
        self.bad = false;
    }
    pub fn begin(&mut self) {
        self.expire();
        if let Some(packet) = &mut self.packet {
            packet.data.clear();
        }
        self.bad = false;
        self.active = false;
    }
    pub fn byte(&mut self, b: u8) {
        if !self.active {
            if b != b'G' {
                self.bad = true;
                return;
            }
            self.active = true;
            if self.meta.is_none() {
                self.meta = self
                    .pool
                    .lease(Kind::Image, std::mem::size_of::<Self>())
                    .ok();
            }
            if self.meta.is_none() {
                self.bad = true;
                return;
            }
            if self.packet.is_none() {
                let Ok(memory) = self.pool.lease(Kind::Image, 0) else {
                    self.bad = true;
                    return;
                };
                let mut packet = Tracked::new(Vec::new(), memory);
                if packet.reserve_capacity(512).is_none() {
                    self.bad = true;
                    return;
                }
                self.packet = Some(packet);
            }
        }
        if self.bad {
            return;
        }
        if matches!(b, b'\r' | b'\n') {
            return;
        }
        if !(0x20..=0x7e).contains(&b) {
            self.bad = true;
            return;
        }
        if let Some(packet) = &mut self.packet {
            let next_len = packet.len() + 1;
            if next_len > MAX_PACKET {
                self.bad = true;
                return;
            }
            if next_len > packet.data.capacity() {
                let target = next_len.next_power_of_two().min(MAX_PACKET);
                if packet.reserve_capacity(target).is_none() {
                    self.bad = true;
                    return;
                }
            }
            packet.data.push(b);
        }
    }
    pub fn end(
        &mut self,
        valid: bool,
        line: u64,
        column: usize,
        alternate: bool,
        cell: (u32, u32),
    ) -> Option<Reply> {
        if !self.active {
            return None;
        }
        let packet = self.packet.take()?;
        let result = if valid && !self.bad {
            self.command(&packet, line, column, alternate, cell)
        } else {
            let c = packet
                .split(|b| *b == b';')
                .next()
                .and_then(|h| Control::parse(h.get(1..)?).ok())
                .unwrap_or_default();
            self.pending = None;
            Reply::new(c, "EINVAL:malformed APC")
        };
        // Release oversized single-shot packet buffers promptly back to Budget.
        if packet.data.capacity() <= 8192 {
            self.packet = Some(packet);
        }
        Some(result)
    }
    fn command(
        &mut self,
        packet: &[u8],
        line: u64,
        column: usize,
        alternate: bool,
        cell: (u32, u32),
    ) -> Reply {
        let Some(body) = packet.strip_prefix(b"G") else {
            return Reply::new(Control::default(), "EINVAL");
        };
        let (head, payload) = body.split_once_byte(b';');
        let c = match Control::parse(head) {
            Ok(c) => c,
            Err(c) => {
                self.pending = None;
                return Reply::new(c, "EINVAL:unsupported control");
            }
        };
        let mut transfer = if c.continuation && self.pending.is_some() {
            self.pending.take().unwrap()
        } else {
            self.pending = None;
            if c.action == b'd' {
                return self.delete(c);
            }
            if c.action == b'p' {
                let result = self.place(c, line, column, alternate, cell);
                let mut reply = Reply::new(c, result.as_ref().map(|_| "OK").unwrap_or_else(|e| e));
                if let Ok(advance) = result {
                    reply.advance = advance;
                }
                return reply;
            }
            let transport_ok = c.transport == b'd'
                || (self.allow_local_files && matches!(c.transport, b'f' | b't'));
            if !matches!(c.action, b't' | b'T' | b'q')
                || !transport_ok
                || !matches!(c.format, 24 | 32 | 100)
                || !matches!(c.compression, 0 | b'z')
                || (c.format == 100 && c.compression != 0)
            {
                return Reply::new(c, "ENOTSUP:direct RGB RGBA PNG only");
            }
            if c.format != 100
                && pixel_bytes(c.width, c.height, if c.format == 24 { 3 } else { 4 }).is_none()
            {
                return Reply::new(c, "E2BIG:dimensions");
            }
            let Ok(memory) = self.pool.lease(Kind::Image, 0) else {
                return Reply::new(c, "ENOMEM");
            };
            Transfer {
                control: c,
                data: Tracked::new(Vec::new(), memory),
                padded: false,
                started: Instant::now(),
            }
        };
        if let Err(err) = decode_base64_into(payload, &mut transfer.data, &mut transfer.padded, MAX_BYTES) {
            return Reply::new(transfer.control, err);
        }
        if c.more {
            self.pending = Some(transfer);
            return Reply::new(Control { quiet: 2, ..c }, "OK");
        }
        let c = transfer.control;
        if matches!(c.transport, b'f' | b't') {
            if let Err(err) = self.load_local_file(&mut transfer) {
                return Reply::new(c, err);
            }
        }
        let _scope = Scope::enter(self.pool.clone());
        let image = match self.decode(transfer) {
            Ok(image) => image,
            Err(e) => return Reply::new(c, e),
        };
        if c.action == b'q' {
            return Reply::new(c, "OK");
        }
        let mut c = c;
        let id = match self.store_image(c.id, image) {
            Ok(id) => id,
            Err(err) => return Reply::new(c, err),
        };
        c.id = id;
        let mut reply = Reply::new(c, "OK");
        if c.action == b'T' {
            match self.place(c, line, column, alternate, cell) {
                Ok(advance) => reply.advance = advance,
                Err(e) => reply = Reply::new(c, e),
            }
        }
        reply
    }
    #[cfg(not(target_arch = "wasm32"))]
    fn load_local_file(&self, transfer: &mut Transfer) -> Result<(), &'static str> {
        if !self.allow_local_files {
            return Err("ENOTSUP:local files disabled");
        }
        let path_str = std::str::from_utf8(&transfer.data).map_err(|_| "EINVAL:path")?;
        let path = std::path::PathBuf::from(path_str);
        let meta = std::fs::metadata(&path).map_err(|_| "ENOENT:file")?;
        if !meta.is_file() {
            return Err("EINVAL:not a regular file");
        }
        let len = meta.len();
        if len > MAX_BYTES as u64 {
            return Err("E2BIG:file");
        }
        let mut memory = self
            .pool
            .lease(Kind::Image, len as usize)
            .map_err(|_| "ENOMEM")?;
        let bytes = std::fs::read(&path).map_err(|_| "EIO:read file")?;
        if bytes.len() > MAX_BYTES {
            return Err("E2BIG:file");
        }
        memory.resize(bytes.capacity()).map_err(|_| "ENOMEM")?;
        let is_temp = transfer.control.transport == b't';
        transfer.data = Tracked::new(bytes, memory);
        if is_temp {
            let file_name_ok = path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains("tty-graphics-protocol"));
            if file_name_ok {
                let temp_dir = std::env::temp_dir();
                let in_temp = path.starts_with(&temp_dir)
                    || (path
                        .canonicalize()
                        .ok()
                        .zip(temp_dir.canonicalize().ok())
                        .is_some_and(|(p, t)| p.starts_with(t)));
                if in_temp {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
        Ok(())
    }
    #[cfg(target_arch = "wasm32")]
    fn load_local_file(&self, _transfer: &mut Transfer) -> Result<(), &'static str> {
        Err("ENOTSUP:local files unavailable")
    }
    fn store_image(&mut self, requested_id: u32, image: Image) -> Result<u32, &'static str> {
        let mut id = requested_id;
        if id == 0 {
            while self.images.iter().flatten().any(|i| i.id == self.next_id) {
                self.next_id = self.next_id.wrapping_add(1).max(1);
            }
            id = self.next_id;
            self.next_id = self.next_id.wrapping_add(1).max(1);
        }
        let new_bytes = image.allocated_bytes();
        if new_bytes > MAX_BYTES {
            return Err("ENOSPC:image quota");
        }
        loop {
            let used = self
                .images
                .iter()
                .flatten()
                .filter(|s| s.id != id)
                .map(|s| s.image.allocated_bytes())
                .sum::<usize>();
            let slot = self
                .images
                .iter()
                .position(|s| s.as_ref().is_some_and(|s| s.id == id))
                .or_else(|| self.images.iter().position(Option::is_none));
            if used + new_bytes <= MAX_BYTES && slot.is_some() {
                break;
            }
            let oldest = self
                .images
                .iter()
                .enumerate()
                .filter_map(|(i, s)| s.as_ref().filter(|s| s.id != id).map(|s| (i, s.used)))
                .min_by_key(|v| v.1)
                .map(|v| v.0);
            let Some(oldest) = oldest else {
                return Err("ENOSPC:image quota");
            };
            let evicted = self.images[oldest].take().unwrap().id;
            for p in &mut self.placements {
                if p.is_some_and(|p| p.image == evicted) {
                    *p = None;
                }
            }
        }
        let slot = self
            .images
            .iter()
            .position(|s| s.as_ref().is_some_and(|s| s.id == id))
            .or_else(|| self.images.iter().position(Option::is_none))
            .unwrap();
        for p in &mut self.placements {
            if p.is_some_and(|p| p.image == id) {
                *p = None;
            }
        }
        self.revision = self.revision.wrapping_add(1);
        self.images[slot] = Some(Stored {
            id,
            image,
            used: self.revision,
        });
        Ok(id)
    }
    fn decode_encoded_image(&self, bytes: &[u8]) -> Result<Image, &'static str> {
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() >= 24 {
            let w = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
            let h = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
            pixel_bytes(w, h, 4).ok_or("E2BIG:PNG dimensions")?;
            if let Ok(img) = crate::image::png::decode(bytes) {
                return Ok(img);
            }
        }
        let probed = ::image::ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|_| "EINVAL:image")?;
        let (w, h) = probed.into_dimensions().map_err(|_| "EINVAL:image header")?;
        let rgba_len = pixel_bytes(w, h, 4).ok_or("E2BIG:image dimensions")?;
        let mut memory = self
            .pool
            .lease(Kind::Image, rgba_len)
            .map_err(|_| "ENOMEM")?;
        let decoded = ::image::ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|_| "EINVAL:image")?
            .decode()
            .map_err(|_| "EINVAL:image decode")?;
        let rgba = decoded.to_rgba8();
        let (dw, dh) = rgba.dimensions();
        if dw != w || dh != h {
            pixel_bytes(dw, dh, 4).ok_or("E2BIG:image dimensions")?;
        }
        let raw = rgba.into_raw();
        memory.resize(raw.capacity()).map_err(|_| "ENOMEM")?;
        Ok(Image::from_rgba(
            dw as usize,
            dh as usize,
            Tracked::new(raw, memory),
        ))
    }
    fn decode(&self, mut transfer: Transfer) -> Result<Image, &'static str> {
        let c = transfer.control;
        if c.format == 100 {
            return self.decode_encoded_image(&transfer.data);
        }
        let size = pixel_bytes(c.width, c.height, if c.format == 24 { 3 } else { 4 })
            .ok_or("E2BIG:dimensions")?;
        if c.compression == b'z' {
            let mut memory = self.pool.lease(Kind::Image, size).map_err(|_| "ENOMEM")?;
            let bytes = crate::image::inflate::zlib_decompress_exact(&transfer.data, size)
                .map_err(|_| "EINVAL:zlib")?;
            memory.resize(bytes.capacity()).map_err(|_| "ENOMEM")?;
            transfer.data = Tracked::new(bytes, memory);
        }
        if transfer.data.len() != size {
            return Err("EINVAL:pixel length");
        }
        if c.format == 32 {
            return Ok(Image::from_rgba(
                c.width as usize,
                c.height as usize,
                transfer.data,
            ));
        }
        let bytes = c.width as usize * c.height as usize * 4;
        let memory = self.pool.lease(Kind::Image, 0).map_err(|_| "ENOMEM")?;
        let mut rgba = Tracked::new(Vec::new(), memory);
        rgba.reserve_capacity(bytes).ok_or("ENOMEM")?;
        for pixel in transfer.data.as_chunks::<3>().0 {
            rgba.data
                .extend_from_slice(&[pixel[0], pixel[1], pixel[2], 255]);
        }
        Ok(Image::from_rgba(c.width as usize, c.height as usize, rgba))
    }
    /// Handle iTerm2 `OSC 1337;File=[params]:<base64>` inline images (`imgcat`, `wezterm imgcat`, `chafa -f iterm`).
    pub fn iterm2_file(
        &mut self,
        arg: &[u8],
        line: u64,
        column: usize,
        alternate: bool,
        cell: (u32, u32),
        term_size: (usize, usize),
    ) -> Option<(usize, usize)> {
        if self.meta.is_none() {
            self.meta = Some(
                self.pool
                    .lease(Kind::Image, std::mem::size_of::<Self>())
                    .ok()?,
            );
        }
        let (params_bytes, b64_bytes) = arg.split_once_byte(b':');
        if b64_bytes.is_empty() {
            return None;
        }
        let mut inline = false;
        let mut preserve_aspect = true;
        let mut width_spec: Option<&str> = None;
        let mut height_spec: Option<&str> = None;
        for part in params_bytes.split(|&b| b == b';') {
            if part.is_empty() {
                continue;
            }
            let (k, v) = part.split_once_byte(b'=');
            let Ok(v_str) = std::str::from_utf8(v) else {
                continue;
            };
            let v_str = v_str.trim();
            match k {
                b"inline" => inline = v_str == "1",
                b"preserveAspectRatio" => preserve_aspect = v_str != "0",
                b"width" => width_spec = Some(v_str),
                b"height" => height_spec = Some(v_str),
                _ => {}
            }
        }
        if !inline {
            return None;
        }
        let memory = self.pool.lease(Kind::Image, 0).ok()?;
        let mut raw = Tracked::new(Vec::new(), memory);
        let mut padded = false;
        decode_base64_into(b64_bytes, &mut raw, &mut padded, MAX_BYTES).ok()?;
        let _scope = Scope::enter(self.pool.clone());
        let image = self.decode_encoded_image(&raw).ok()?;
        drop(raw);

        let cell_w = cell.0.max(1);
        let cell_h = cell.1.max(1);
        let term_cols = term_size.0.max(1);
        let term_rows = term_size.1.max(1);
        let max_cols = term_cols.saturating_sub(column).max(1) as u32;
        let img_w = image.width.max(1) as u32;
        let img_h = image.height.max(1) as u32;
        let nat_cols = img_w.div_ceil(cell_w).max(1);
        let nat_rows = img_h.div_ceil(cell_h).max(1);

        let w_req = width_spec.and_then(|s| parse_iterm_dim(s, cell_w, term_cols));
        let h_req = height_spec.and_then(|s| parse_iterm_dim(s, cell_h, term_rows));

        let (mut cols, mut rows) = match (w_req, h_req) {
            (Some(wc), Some(hc)) => (wc, hc),
            (Some(wc), None) => {
                let hc = if preserve_aspect {
                    ((wc as u64 * cell_w as u64 * img_h as u64)
                        .div_ceil((img_w as u64 * cell_h as u64).max(1)) as u32)
                        .max(1)
                } else {
                    nat_rows
                };
                (wc, hc)
            }
            (None, Some(hc)) => {
                let wc = if preserve_aspect {
                    ((hc as u64 * cell_h as u64 * img_w as u64)
                        .div_ceil((img_h as u64 * cell_w as u64).max(1)) as u32)
                        .max(1)
                } else {
                    nat_cols
                };
                (wc, hc)
            }
            (None, None) => {
                if nat_cols > max_cols && preserve_aspect {
                    let hc = ((max_cols as u64 * cell_w as u64 * img_h as u64)
                        .div_ceil((img_w as u64 * cell_h as u64).max(1)) as u32)
                        .max(1);
                    (max_cols, hc)
                } else {
                    (nat_cols.min(max_cols), nat_rows)
                }
            }
        };
        cols = cols.clamp(1, 4096);
        rows = rows.clamp(1, 2048);

        let id = self.store_image(0, image).ok()?;
        let ctrl = Control {
            action: b'T',
            id,
            columns: cols,
            rows,
            ..Control::default()
        };
        self.place(ctrl, line, column, alternate, cell)
            .ok()
            .flatten()
    }
    fn place(
        &mut self,
        c: Control,
        line: u64,
        column: usize,
        alternate: bool,
        cell: (u32, u32),
    ) -> Result<Option<(usize, usize)>, &'static str> {
        let image = &self
            .images
            .iter()
            .flatten()
            .find(|s| s.id == c.id)
            .ok_or("ENOENT:image")?
            .image;
        if cell.0 == 0 || cell.1 == 0 {
            return Err("EINVAL:cell metrics");
        }
        let w = if c.crop[2] == 0 {
            image.width as u32 - c.crop[0].min(image.width as u32)
        } else {
            c.crop[2]
        };
        let h = if c.crop[3] == 0 {
            image.height as u32 - c.crop[1].min(image.height as u32)
        } else {
            c.crop[3]
        };
        if w == 0
            || h == 0
            || c.crop[0]
                .checked_add(w)
                .is_none_or(|x| x > image.width as u32)
            || c.crop[1]
                .checked_add(h)
                .is_none_or(|y| y > image.height as u32)
        {
            return Err("EINVAL:crop");
        }
        let columns = if c.columns == 0 {
            w.div_ceil(cell.0)
        } else {
            c.columns
        };
        let rows = if c.rows == 0 {
            h.div_ceil(cell.1)
        } else {
            c.rows
        };
        if columns == 0
            || rows == 0
            || columns > 4096
            || rows > 2048
            || c.offset[0] >= cell.0
            || c.offset[1] >= cell.1
        {
            return Err("E2BIG:placement");
        }
        let slot = self
            .placements
            .iter()
            .position(|p| p.is_some_and(|p| p.image == c.id && p.id == c.placement))
            .or_else(|| self.placements.iter().position(Option::is_none))
            .ok_or("ENOSPC:placements")?;
        self.placements[slot] = Some(Placement {
            id: c.placement,
            image: c.id,
            columns,
            rows,
            line,
            column,
            alternate,
            virtual_: c.virtual_,
            crop: [c.crop[0], c.crop[1], w, h],
            offset: c.offset,
            z: c.z,
        });
        self.revision = self.revision.wrapping_add(1);
        self.placements.sort_unstable_by_key(|p| {
            p.map_or((i32::MAX, u32::MAX, u32::MAX), |p| (p.z, p.image, p.id))
        });
        Ok((!c.virtual_ && !c.no_move).then_some((rows as usize, columns as usize)))
    }
    fn delete(&mut self, c: Control) -> Reply {
        match c.delete {
            b'i' | b'I' => {
                for p in &mut self.placements {
                    if p.is_some_and(|p| {
                        p.image == c.id && (c.placement == 0 || p.id == c.placement)
                    }) {
                        *p = None;
                    }
                }
                if c.delete == b'I' && !self.placements.iter().flatten().any(|p| p.image == c.id) {
                    for image in &mut self.images {
                        if image.as_ref().is_some_and(|i| i.id == c.id) {
                            *image = None;
                        }
                    }
                }
            }
            b'a' | b'A' => {
                for p in &mut self.placements {
                    if p.is_some_and(|p| !p.virtual_) {
                        *p = None;
                    }
                }
                if c.delete == b'A' {
                    for image in &mut self.images {
                        if image.as_ref().is_some_and(|s| {
                            !self.placements.iter().flatten().any(|p| p.image == s.id)
                        }) {
                            *image = None;
                        }
                    }
                }
            }
            _ => return Reply::new(c, "ENOTSUP:delete mode"),
        }
        self.revision = self.revision.wrapping_add(1);
        Reply::new(c, "OK")
    }
    pub fn placements(&self) -> impl Iterator<Item = Placement> + '_ {
        self.placements.iter().flatten().copied()
    }
    pub fn image_by_id(&self, id: u32) -> Option<&Image> {
        self.images
            .iter()
            .flatten()
            .find(|s| s.id == id)
            .map(|s| &s.image)
    }
    pub fn tile(&self, p: Placement, cell: (usize, usize)) -> Option<Tile<'_>> {
        let image = &self
            .images
            .iter()
            .flatten()
            .find(|s| s.id == p.image)?
            .image;
        let crop = p.crop;
        let (maxw, maxh) = (p.columns as usize * cell.0, p.rows as usize * cell.1);
        if maxw == 0 || maxh == 0 {
            return None;
        }
        let (w, h) = (crop[2] as usize, crop[3] as usize);
        let (width, height) = if maxw * h > maxh * w {
            (w * maxh / h, maxh)
        } else {
            (maxw, h * maxw / w)
        };
        Some(Tile {
            image,
            width: width.max(1),
            height: height.max(1),
            crop,
        })
    }
    pub fn virtual_placement(&self, image: u32, id: u32) -> Option<Placement> {
        self.placements
            .iter()
            .flatten()
            .find(|p| p.virtual_ && p.image == image && (id == 0 || p.id == id))
            .copied()
    }
    pub fn clear_alternate(&mut self) {
        for p in &mut self.placements {
            if p.is_some_and(|p| p.alternate && !p.virtual_) {
                *p = None;
            }
        }
        self.revision = self.revision.wrapping_add(1);
    }
}
fn parse_iterm_dim(spec: &str, cell_px: u32, term_cells: usize) -> Option<u32> {
    let s = spec.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("auto") {
        return None;
    }
    if let Some(px) = s.strip_suffix("px") {
        let n = px.trim().parse::<u32>().ok()?;
        return Some(n.div_ceil(cell_px.max(1)).max(1));
    }
    if let Some(pct) = s.strip_suffix('%') {
        let n = pct.trim().parse::<u32>().ok()?;
        return Some(((term_cells as u32).saturating_mul(n)).div_ceil(100).max(1));
    }
    let n = s.parse::<u32>().ok()?;
    Some(n.max(1))
}
fn pixel_bytes(w: u32, h: u32, channels: usize) -> Option<usize> {
    let pixels = (w as usize).checked_mul(h as usize)?;
    if w == 0 || h == 0 || w > 16384 || h > 16384 || pixels > MAX_PIXELS {
        return None;
    }
    pixels.checked_mul(channels)
}
trait SplitByte {
    fn split_once_byte(&self, b: u8) -> (&[u8], &[u8]);
}
impl SplitByte for [u8] {
    fn split_once_byte(&self, b: u8) -> (&[u8], &[u8]) {
        self.iter()
            .position(|v| *v == b)
            .map_or((self, &[]), |i| (&self[..i], &self[i + 1..]))
    }
}
fn decode_base64_into(
    bytes: &[u8],
    out: &mut Tracked<Vec<u8>>,
    padded: &mut bool,
    max_bytes: usize,
) -> Result<(), &'static str> {
    let value = |b: u8| match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    };

    let estimated = (bytes.len() / 4 + 1) * 3;
    let target_cap = out.len().saturating_add(estimated).min(max_bytes);
    if target_cap > out.data.capacity()
        && out
            .reserve_capacity(target_cap.next_power_of_two().min(max_bytes))
            .is_none()
    {
        return Err("ENOMEM");
    }

    let mut quad = [0u8; 4];
    let mut qlen = 0usize;
    let mut scratch = [0u8; 3072];
    let mut slen = 0usize;

    let flush = |scratch: &[u8],
                 slen: &mut usize,
                 out: &mut Tracked<Vec<u8>>|
     -> Result<(), &'static str> {
        if *slen == 0 {
            return Ok(());
        }
        let next = out
            .len()
            .checked_add(*slen)
            .filter(|n| *n <= max_bytes)
            .ok_or("E2BIG:payload")?;
        if next > out.data.capacity()
            && out
                .reserve_capacity(next.next_power_of_two().min(max_bytes))
                .is_none()
        {
            return Err("ENOMEM");
        }
        out.data.extend_from_slice(&scratch[..*slen]);
        *slen = 0;
        Ok(())
    };

    for &b in bytes {
        if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
            continue;
        }
        if *padded {
            return Err("EINVAL:trailing data");
        }
        quad[qlen] = b;
        qlen += 1;
        if qlen == 4 {
            let a = value(quad[0]).ok_or("EINVAL:base64")?;
            let b = value(quad[1]).ok_or("EINVAL:base64")?;
            let c = if quad[2] == b'=' {
                0
            } else {
                value(quad[2]).ok_or("EINVAL:base64")?
            };
            let d = if quad[3] == b'=' {
                0
            } else {
                value(quad[3]).ok_or("EINVAL:base64")?
            };
            if slen + 3 > scratch.len() {
                flush(&scratch, &mut slen, out)?;
            }
            scratch[slen] = (a << 2) | (b >> 4);
            slen += 1;
            if quad[2] == b'=' {
                if quad[3] != b'=' || b & 15 != 0 {
                    return Err("EINVAL:base64");
                }
                *padded = true;
            } else {
                scratch[slen] = (b << 4) | (c >> 2);
                slen += 1;
                if quad[3] == b'=' {
                    if c & 3 != 0 {
                        return Err("EINVAL:base64");
                    }
                    *padded = true;
                } else {
                    scratch[slen] = (c << 6) | d;
                    slen += 1;
                }
            }
            qlen = 0;
        }
    }
    if qlen != 0 {
        if qlen == 1 {
            return Err("EINVAL:base64");
        }
        if slen + 3 > scratch.len() {
            flush(&scratch, &mut slen, out)?;
        }
        let a = value(quad[0]).ok_or("EINVAL:base64")?;
        let b = value(quad[1]).ok_or("EINVAL:base64")?;
        scratch[slen] = (a << 2) | (b >> 4);
        slen += 1;
        if qlen == 3 {
            let c = value(quad[2]).ok_or("EINVAL:base64")?;
            scratch[slen] = (b << 4) | (c >> 2);
            slen += 1;
        }
        *padded = true;
    }
    flush(&scratch, &mut slen, out)?;
    Ok(())
}
