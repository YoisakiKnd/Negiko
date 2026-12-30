#![forbid(unsafe_code)]
//! Portable terminal grid and versioned, compressed reconnect snapshots.
#[cfg(feature = "gpu")]
pub mod gpu;
pub use vt100::{Cell, Color};

use std::collections::BTreeSet;
use thiserror::Error;
use vt100::{Callbacks, Parser, Screen};

const HISTORY: usize = 5000;
const SNAPSHOT_LINES: usize = 200;
const MAX_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum ScreenError {
    #[error("invalid terminal dimensions")]
    Dimensions,
    #[error("invalid or oversized terminal snapshot")]
    Snapshot,
}

#[derive(Default)]
struct Title(String);
impl Callbacks for Title {
    fn set_window_title(&mut self, _: &mut Screen, title: &[u8]) {
        self.0 = String::from_utf8_lossy(title).into_owned();
    }
}

pub struct ScreenState {
    parser: Parser<Title>,
    dirty: BTreeSet<u16>,
    baseline: Vec<Cell>,
    scrollback_max: usize,
    zoom: f32,
}

fn validate(rows: u16, cols: u16) -> Result<(), ScreenError> {
    if rows == 0
        || cols == 0
        || rows > 1024
        || cols > 1024
        || usize::from(rows) * usize::from(cols) > 262144
    {
        Err(ScreenError::Dimensions)
    } else {
        Ok(())
    }
}

impl ScreenState {
    pub fn new(rows: u16, cols: u16) -> Result<Self, ScreenError> {
        validate(rows, cols)?;
        Ok(Self {
            parser: Parser::new_with_callbacks(rows, cols, HISTORY, Title::default()),
            dirty: (0..rows).collect(),
            baseline: Vec::new(),
            scrollback_max: 0,
            zoom: 1.,
        })
    }
    pub fn size(&self) -> (u16, u16) {
        self.parser.screen().size()
    }
    pub fn cell(&self, row: u16, col: u16) -> Option<&Cell> {
        // History rows keep their original width when the live screen grows.
        static BLANK: std::sync::LazyLock<Cell> =
            std::sync::LazyLock::new(|| Parser::new(1, 1, 0).screen().cell(0, 0).unwrap().clone());
        self.parser.screen().cell(row, col).or_else(|| {
            let (rows, cols) = self.size();
            (row < rows && col < cols).then_some(&*BLANK)
        })
    }
    pub fn contents(&self) -> String {
        self.parser.screen().contents()
    }
    pub fn title(&self) -> &str {
        &self.parser.callbacks().0
    }
    pub fn cursor_position(&self) -> (u16, u16) {
        self.parser.screen().cursor_position()
    }
    pub fn cursor_visible(&self) -> bool {
        self.scrollback_offset() == 0 && !self.parser.screen().hide_cursor()
    }
    pub fn scrollback_offset(&self) -> usize {
        self.parser.screen().scrollback()
    }
    pub fn scrollback_max(&self) -> usize {
        self.scrollback_max
    }
    pub fn set_scrollback(&mut self, offset: usize) {
        let old = self.scrollback_offset();
        self.parser.screen_mut().set_scrollback(offset);
        if self.scrollback_offset() != old {
            self.dirty.extend(0..self.size().0);
        }
    }
    /// Positive deltas move toward older rows. Zero offset follows the live tail.
    pub fn scroll_by(&mut self, delta: i32) {
        self.set_scrollback(
            self.scrollback_offset()
                .saturating_add_signed(delta as isize),
        )
    }
    pub fn zoom(&self) -> f32 {
        self.zoom
    }
    pub fn set_zoom(&mut self, zoom: f32) {
        let zoom = if zoom.is_nan() {
            1.
        } else {
            zoom.clamp(0.70, 2.20)
        };
        if self.zoom != zoom {
            self.zoom = zoom;
            self.dirty.extend(0..self.size().0);
        }
    }
    pub fn clear(&mut self) {
        let (rows, cols) = self.size();
        self.parser = Parser::new_with_callbacks(rows, cols, HISTORY, Title::default());
        self.scrollback_max = 0;
        self.dirty.extend(0..rows);
        self.baseline.clear();
    }
    pub fn dirty_rows(&self) -> &BTreeSet<u16> {
        &self.dirty
    }
    pub fn clear_dirty(&mut self) {
        let (_, cols) = self.size();
        for row in std::mem::take(&mut self.dirty) {
            for col in 0..cols {
                let index = usize::from(row) * usize::from(cols) + usize::from(col);
                let cell = self
                    .cell(row, col)
                    .expect("grid coordinates are in bounds")
                    .clone();
                if index == self.baseline.len() {
                    self.baseline.push(cell);
                } else {
                    self.baseline[index] = cell;
                }
            }
        }
    }
    pub fn process(&mut self, bytes: &[u8]) {
        let before = (self.cursor_position(), self.cursor_visible());
        // vt100 automatically advances a nonzero offset as lines enter history,
        // even at capacity. Query the clamped maximum in O(1), without cloning it.
        self.parser.process(bytes);
        let screen = self.parser.screen_mut();
        let offset = screen.scrollback();
        screen.set_scrollback(HISTORY);
        self.scrollback_max = screen.scrollback();
        screen.set_scrollback(offset);
        let after = (self.cursor_position(), self.cursor_visible());
        if before != after {
            self.dirty.extend([before.0.0, after.0.0]);
        }
        let (rows, cols) = self.size();
        for row in 0..rows {
            if !self.dirty.contains(&row)
                && (0..cols).any(|col| {
                    let index = usize::from(row) * usize::from(cols) + usize::from(col);
                    self.cell(row, col) != self.baseline.get(index)
                })
            {
                self.dirty.insert(row);
            }
        }
    }
    pub fn resize(&mut self, rows: u16, cols: u16) -> Result<(), ScreenError> {
        validate(rows, cols)?;
        // vt100 truncates the bottom on shrink. Scroll the cursor's row into
        // the retained area first, moving displaced lines to normal history.
        // Use a separate decoder for CSI SU so we never splice escape bytes
        // into an incomplete UTF-8 sequence or control string from the PTY.
        let shift = (self.cursor_position().0 + 1).saturating_sub(rows);
        if shift > 0 && !self.parser.screen().alternate_screen() {
            let mut resize = Parser::new(1, 1, 0);
            std::mem::swap(resize.screen_mut(), self.parser.screen_mut());
            resize.process(format!("\x1b[{shift}S").as_bytes());
            std::mem::swap(resize.screen_mut(), self.parser.screen_mut());
            let screen = self.parser.screen_mut();
            let offset = screen.scrollback();
            screen.set_scrollback(HISTORY);
            self.scrollback_max = screen.scrollback();
            screen.set_scrollback(offset);
        }
        self.parser.screen_mut().set_size(rows, cols);
        self.baseline.clear();
        self.dirty = (0..rows).collect();
        Ok(())
    }

    /// Inclusive cell coordinates; either half of a wide glyph selects it once.
    pub fn extract_selection(
        &self,
        start_row: u16,
        start_col: u16,
        end_row: u16,
        end_col: u16,
    ) -> String {
        let (rows, cols) = self.size();
        let (mut start, mut end) = ((start_row, start_col), (end_row, end_col));
        if start > end {
            std::mem::swap(&mut start, &mut end);
        }
        let mut result = String::new();
        for row in start.0..=end.0.min(rows - 1) {
            let mut first = if row == start.0 { start.1 } else { 0 };
            if self
                .cell(row, first)
                .is_some_and(Cell::is_wide_continuation)
            {
                first = first.saturating_sub(1);
            }
            let last = if row == end.0 {
                end.1.min(cols - 1)
            } else {
                cols - 1
            };
            let mut spaces = 0;
            for col in first..=last {
                if let Some(cell) = self.cell(row, col) {
                    if cell.is_wide_continuation() {
                        continue;
                    }
                    if !cell.has_contents() {
                        spaces += 1;
                        continue;
                    }
                    result.extend(std::iter::repeat_n(' ', spaces));
                    spaces = 0;
                    result.push_str(cell.contents());
                }
            }
            if row < end.0.min(rows - 1) && !self.parser.screen().row_wrapped(row) {
                result.push('\n');
            }
        }
        result
    }

    pub fn recent_scrollback(&self) -> Vec<String> {
        let mut view = self.parser.screen().clone();
        let (rows, cols) = view.size();
        view.set_scrollback(SNAPSHOT_LINES);
        let mut history = Vec::new();
        while view.scrollback() > 0 {
            let n = view.scrollback().min(usize::from(rows));
            history.extend(view.rows(0, cols).take(n));
            view.set_scrollback(view.scrollback() - n);
        }
        history
    }

    /// NGS1 | rows, cols (LE u16) | title bytes (LE u32 length) | LZ4 block
    /// with LE u32 decoded length. The block is a *repaint*, not PTY history:
    /// vt100 serializes the entire styled grid, current SGR, modes and cursor.
    pub fn encode_snapshot(&self) -> Vec<u8> {
        let (rows, cols) = self.size();
        let mut out = b"NGS1".to_vec();
        out.extend(rows.to_le_bytes());
        out.extend(cols.to_le_bytes());
        out.extend((self.title().len() as u32).to_le_bytes());
        out.extend(self.title().as_bytes());
        // Snapshot the PTY tail, not a client's historical viewport.
        let mut live;
        let screen = if self.scrollback_offset() == 0 {
            self.parser.screen()
        } else {
            live = self.parser.screen().clone();
            live.set_scrollback(0);
            &live
        };
        let mut repaint = Vec::new();
        for line in self.recent_scrollback() {
            repaint.extend(line.as_bytes());
            repaint.extend(b"\r\n");
        }
        // Scroll the history prefix off the visible grid before repainting.
        repaint.extend(std::iter::repeat_n(b'\n', usize::from(rows - 1)));
        repaint.extend(b"\x1b[H");
        if screen.alternate_screen() {
            repaint.extend(b"\x1b[?1049h");
        }
        repaint.extend(screen.state_formatted());
        out.extend(lz4_flex::compress_prepend_size(&repaint));
        out
    }
}

/// Decoding materializes a renderable grid. Consume it to continue feeding live bytes.
pub struct ScreenSnapshot(ScreenState);
impl std::ops::Deref for ScreenSnapshot {
    type Target = ScreenState;
    fn deref(&self) -> &ScreenState {
        &self.0
    }
}
impl ScreenSnapshot {
    pub fn into_state(self) -> ScreenState {
        self.0
    }
    pub fn decode(bytes: &[u8]) -> Result<Self, ScreenError> {
        use ScreenError::Snapshot;
        if bytes.len() < 16 || bytes.len() > MAX_BYTES || &bytes[..4] != b"NGS1" {
            return Err(Snapshot);
        }
        let rows = u16::from_le_bytes([bytes[4], bytes[5]]);
        let cols = u16::from_le_bytes([bytes[6], bytes[7]]);
        validate(rows, cols)?;
        let n = u32::from_le_bytes(bytes[8..12].try_into().map_err(|_| Snapshot)?) as usize;
        let (title, compressed) = bytes[12..].split_at_checked(n).ok_or(Snapshot)?;
        let title = std::str::from_utf8(title).map_err(|_| Snapshot)?;
        let (size, block) = lz4_flex::block::uncompressed_size(compressed).map_err(|_| Snapshot)?;
        if size == 0 || size > MAX_BYTES {
            return Err(Snapshot);
        }
        let data = lz4_flex::decompress(block, size).map_err(|_| Snapshot)?;
        if data.len() != size {
            return Err(Snapshot);
        }
        let mut state = ScreenState::new(rows, cols)?;
        state.process(&data);
        state.parser.callbacks_mut().0 = title.into();
        Ok(Self(state))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shrinking_keeps_live_tail_and_partial_utf8() {
        let mut s = ScreenState::new(4, 12).unwrap();
        s.process(b"one\r\ntwo\r\nthree\r\nlast \xe4");
        s.resize(2, 10).unwrap();
        s.process(b"\xb8\xad");
        assert_eq!(s.contents(), "three\nlast 中");
        assert_eq!(s.scrollback_max(), 2);
        s.scroll_by(2);
        assert_eq!(s.contents(), "one\ntwo");
    }
    #[test]
    fn anchored_history_dirty_rows_resize_snapshot_and_clear() {
        let mut s = ScreenState::new(3, 6).unwrap();
        s.process(b"one\r\ntwo\r\nthree\r\nfour\r\nfive");
        assert_eq!(s.scrollback_max(), 2);
        s.clear_dirty();
        s.scroll_by(1);
        assert_eq!(s.scrollback_offset(), 1);
        assert_eq!(s.dirty_rows().len(), 3);
        assert!(!s.cursor_visible());
        assert_eq!(s.cell(0, 0).unwrap().contents(), "t");
        assert_eq!(s.extract_selection(0, 0, 0, 5), "two");
        s.clear_dirty();
        let old = s.contents();
        s.process(b"\r\nsix");
        assert_eq!(s.scrollback_offset(), 2);
        assert_eq!(s.contents(), old);
        let snapshot = ScreenSnapshot::decode(&s.encode_snapshot()).unwrap();
        assert!(snapshot.contents().ends_with("six"));
        s.set_scrollback(usize::MAX);
        assert_eq!(s.scrollback_offset(), 3);
        assert!(s.contents().starts_with("one"));
        s.resize(3, 12).unwrap();
        s.clear_dirty();
        assert_eq!(s.cell(0, 11).unwrap().contents(), "");
        s.scroll_by(i32::MIN);
        assert!(s.cursor_visible());
        assert!(s.contents().ends_with("six"));
        s.process(&b"x\r\n".repeat(5010));
        assert_eq!(s.scrollback_max(), 5000);
        s.scroll_by(4999);
        s.process(b"y\r\n");
        assert_eq!(s.scrollback_offset(), 5000);
        s.set_zoom(9.);
        assert_eq!(s.zoom(), 2.2);
        s.set_zoom(0.);
        assert_eq!(s.zoom(), 0.7);
        s.clear();
        assert_eq!(s.scrollback_max(), 0);
        assert_eq!(s.scrollback_offset(), 0);
        assert_eq!(s.contents(), "");
        assert_eq!(s.zoom(), 0.7);
        assert_eq!(s.dirty_rows().len(), 3);
    }

    #[test]
    fn style_wide_selection_and_dirty_rows() {
        let mut s = ScreenState::new(4, 16).unwrap();
        s.clear_dirty();
        for b in "\x1b[1;3;4;7;38;2;3;4;5;48;5;142mA猫e\u{301}Z".as_bytes() {
            s.process(&[*b]);
        }
        let c = s.cell(0, 1).unwrap();
        assert_eq!(c.fgcolor(), Color::Rgb(3, 4, 5));
        assert_eq!(c.bgcolor(), Color::Idx(142));
        assert!(c.bold() && c.italic() && c.underline() && c.inverse());
        assert_eq!(s.extract_selection(0, 3, 0, 2), "猫e\u{301}");
        assert_eq!(s.extract_selection(0, 1, 0, 1), "猫");
        assert_eq!(s.dirty_rows(), &BTreeSet::from([0]));
        s.clear_dirty();
        s.process(b"\x1b[3;2Hx");
        assert_eq!(s.dirty_rows(), &BTreeSet::from([0, 2]));
        s.resize(3, 10).unwrap();
        assert_eq!(s.dirty_rows().len(), 3);
        assert!(s.resize(0, 1).is_err());
    }
    #[test]
    fn compressed_repaint_roundtrip_and_resume() {
        let mut s = ScreenState::new(3, 12).unwrap();
        s.process("old\r\nolder\r\nA\r\n\x1b]2;test\x07\x1b[?25l\x1b[1;3;4;7;38;2;1;2;3;48;5;132m猫e\u{301}\x1b[0m\r\nlast".as_bytes());
        assert_eq!(s.recent_scrollback(), ["old", "older"]);
        let data = s.encode_snapshot();
        assert_eq!(data, s.encode_snapshot());
        let mut restored = ScreenSnapshot::decode(&data).unwrap().into_state();
        assert_eq!(restored.recent_scrollback(), s.recent_scrollback());
        assert_eq!(restored.title(), "test");
        assert!(!restored.cursor_visible());
        assert_eq!(restored.cursor_position(), s.cursor_position());
        for row in 0..3 {
            for col in 0..12 {
                assert_eq!(restored.cell(row, col), s.cell(row, col));
            }
        }
        restored.process(b"!");
        assert!(restored.contents().ends_with("last!"));
        for n in 0..16 {
            assert!(ScreenSnapshot::decode(&data[..n]).is_err());
        }
        assert!(ScreenSnapshot::decode(&data[..data.len() - 1]).is_err());
    }
}
