#![forbid(unsafe_code)]
//! Portable terminal engine powered by Congminal's pure-Rust VT/Grid/Reflow/Search/Graphics core.
//! Supports native desktop and `wasm32-unknown-unknown` with bounded memory accounting.

#[allow(dead_code)]
mod clock;
#[allow(dead_code)]
pub(crate) mod graphics;
#[allow(dead_code)]
mod hash;
#[allow(dead_code)]
pub(crate) mod image;
#[allow(dead_code)]
pub(crate) mod links;
#[allow(dead_code)]
pub mod mouse;
mod palette;
pub use palette::TerminalPalette;
#[allow(dead_code)]
pub mod resources;
#[allow(dead_code)]
pub(crate) mod search;
#[allow(dead_code)]
pub(crate) mod selection;
#[allow(dead_code)]
pub(crate) mod shell;
#[allow(dead_code)]
pub mod shell_integration;
#[allow(dead_code)]
pub(crate) mod term;
#[allow(dead_code)]
mod text;
#[allow(dead_code)]
pub mod vt;

/// Decode a bounded OSC 7 URI using the same validation as the grid.
pub fn osc7_path(parts: &[&[u8]]) -> Option<String> {
    let mut state = shell::Shell::default();
    state.set_directory(parts);
    state.cwd().map(str::to_owned)
}

#[cfg(feature = "gpu")]
pub mod gpu;

use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::io::Write as _;
use thiserror::Error;

pub use mouse::{Action as MouseAction, MouseButton, MouseMods};
pub use shell::BlockMark;
pub use term::{CursorShape, MouseEncoding, MouseMode};

const HISTORY: usize = 5000;
const SNAPSHOT_LINES: usize = 200;
const MAX_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum ScreenError {
    #[error("invalid terminal dimensions")]
    Dimensions,
    #[error("invalid or oversized terminal snapshot")]
    Snapshot,
    #[error("terminal memory budget exceeded")]
    Memory,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Color {
    Default,
    Idx(u8),
    Rgb(u8, u8, u8),
}

impl From<term::Color> for Color {
    fn from(c: term::Color) -> Self {
        match c.kind() {
            term::ColorKind::Default => Self::Default,
            term::ColorKind::Indexed(i) => Self::Idx(i),
            term::ColorKind::Rgb(r, g, b) => Self::Rgb(r, g, b),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cell {
    contents: String,
    fg: Color,
    bg: Color,
    bold: bool,
    dim: bool,
    italic: bool,
    underline: bool,
    inverse: bool,
    wide: bool,
    wide_continuation: bool,
}

impl Cell {
    fn from_raw(term: &term::Terminal, raw: &term::Cell) -> Self {
        let wide_continuation = raw.flags.contains(term::Flags::WIDE_SPACER);
        let wide = raw.flags.contains(term::Flags::WIDE);
        let hidden = raw.flags.contains(term::Flags::HIDDEN);
        let marks = term.marks(raw.marks);
        let contents = if wide_continuation
            || hidden
            || raw.c == graphics::PLACEHOLDER
            || (raw.c == ' ' && marks.is_empty() && !raw.flags.contains(term::Flags::EMOJI))
        {
            String::new()
        } else {
            let mut s = String::with_capacity(raw.c.len_utf8() + marks.len() + 4);
            s.push(raw.c);
            if raw.flags.contains(term::Flags::EMOJI) && !marks.starts_with('\u{FE0F}') {
                s.push('\u{FE0F}');
            }
            s.push_str(marks);
            s
        };
        Self {
            contents,
            fg: raw.fg.into(),
            bg: raw.bg.into(),
            bold: raw.flags.contains(term::Flags::BOLD),
            dim: raw.flags.contains(term::Flags::DIM),
            italic: raw.flags.contains(term::Flags::ITALIC),
            underline: raw.flags.contains(term::Flags::UNDERLINE),
            inverse: raw.flags.contains(term::Flags::INVERSE),
            wide,
            wide_continuation,
        }
    }

    pub fn contents(&self) -> &str {
        &self.contents
    }
    pub fn has_contents(&self) -> bool {
        !self.contents.is_empty()
    }
    pub fn fgcolor(&self) -> Color {
        self.fg
    }
    pub fn bgcolor(&self) -> Color {
        self.bg
    }
    pub fn bold(&self) -> bool {
        self.bold
    }
    pub fn dim(&self) -> bool {
        self.dim
    }
    pub fn italic(&self) -> bool {
        self.italic
    }
    pub fn underline(&self) -> bool {
        self.underline
    }
    pub fn inverse(&self) -> bool {
        self.inverse
    }
    pub fn is_wide(&self) -> bool {
        self.wide
    }
    pub fn is_wide_continuation(&self) -> bool {
        self.wide_continuation
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SearchMatchKind {
    None,
    Match,
    CurrentMatch,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct SearchState {
    pub active: bool,
    pub query: String,
    pub total: usize,
    pub current_index: Option<usize>,
    pub line: Option<u64>,
    pub col: Option<u16>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[cfg_attr(feature = "serde", serde(rename_all = "lowercase"))]
pub enum LinkKind {
    Url,
    Path,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct LinkHit {
    pub kind: LinkKind,
    pub target: String,
    pub line: Option<u32>,
    pub col: Option<u32>,
}

#[derive(Clone, Debug)]
pub struct VisiblePlacement<'a> {
    pub serial: u64,
    pub image_width: u32,
    pub image_height: u32,
    pub rgba: &'a [u8],
    pub crop: [u32; 4],
    pub row: i32,
    pub col: i32,
    pub rows: u32,
    pub cols: u32,
    pub offset_x: u32,
    pub offset_y: u32,
    pub z: i32,
}

pub struct ScreenState {
    parser: vt::Parser,
    term: term::Terminal,
    search: search::Search,
    title: String,
    dirty: BTreeSet<u16>,
    row_stamps: Vec<(u64, u64, u64, u64)>,
    last_graphics_rev: u64,
    zoom: f32,
    palette: TerminalPalette,
    default_cursor_shape: CursorShape,
    cursor_blink_hidden: bool,
    scrollback_limit: usize,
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

fn cell_text_into(term: &term::Terminal, raw: &term::Cell, out: &mut String) {
    if raw.flags.contains(term::Flags::WIDE_SPACER)
        || raw.flags.contains(term::Flags::HIDDEN)
        || raw.c == graphics::PLACEHOLDER
    {
        return;
    }
    out.push(raw.c);
    let marks = term.marks(raw.marks);
    if raw.flags.contains(term::Flags::EMOJI) && !marks.starts_with('\u{FE0F}') {
        out.push('\u{FE0F}');
    }
    out.push_str(marks);
}

fn row_plain_text(term: &term::Terminal, row: term::RowView<'_>) -> String {
    let mut s = String::new();
    for cell in row.cells.iter() {
        cell_text_into(term, &cell, &mut s);
    }
    let trimmed = s.trim_end_matches(' ').len();
    s.truncate(trimmed);
    s
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct StyleBits {
    bold: bool,
    dim: bool,
    italic: bool,
    underline: bool,
    inverse: bool,
    hidden: bool,
}

impl StyleBits {
    const NONE: Self = Self {
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        inverse: false,
        hidden: false,
    };

    fn from_flags(f: term::Flags) -> Self {
        Self {
            bold: f.contains(term::Flags::BOLD),
            dim: f.contains(term::Flags::DIM),
            italic: f.contains(term::Flags::ITALIC),
            underline: f.contains(term::Flags::UNDERLINE),
            inverse: f.contains(term::Flags::INVERSE),
            hidden: f.contains(term::Flags::HIDDEN),
        }
    }

    fn is_empty(self) -> bool {
        self == Self::NONE
    }
}

fn push_sgr(out: &mut Vec<u8>, fg: Color, bg: Color, style: StyleBits) {
    let mut seq = String::from("\x1b[0");
    if style.bold {
        seq.push_str(";1");
    }
    if style.dim {
        seq.push_str(";2");
    }
    if style.italic {
        seq.push_str(";3");
    }
    if style.underline {
        seq.push_str(";4");
    }
    if style.inverse {
        seq.push_str(";7");
    }
    if style.hidden {
        seq.push_str(";8");
    }
    match fg {
        Color::Default => {}
        Color::Idx(i) if i < 8 => {
            let _ = write!(seq, ";{}", 30 + u16::from(i));
        }
        Color::Idx(i) if i < 16 => {
            let _ = write!(seq, ";{}", 90 + u16::from(i - 8));
        }
        Color::Idx(i) => {
            let _ = write!(seq, ";38;5;{i}");
        }
        Color::Rgb(r, g, b) => {
            let _ = write!(seq, ";38;2;{r};{g};{b}");
        }
    }
    match bg {
        Color::Default => {}
        Color::Idx(i) if i < 8 => {
            let _ = write!(seq, ";{}", 40 + u16::from(i));
        }
        Color::Idx(i) if i < 16 => {
            let _ = write!(seq, ";{}", 100 + u16::from(i - 8));
        }
        Color::Idx(i) => {
            let _ = write!(seq, ";48;5;{i}");
        }
        Color::Rgb(r, g, b) => {
            let _ = write!(seq, ";48;2;{r};{g};{b}");
        }
    }
    seq.push('m');
    out.extend_from_slice(seq.as_bytes());
}

impl ScreenState {
    pub fn new(rows: u16, cols: u16) -> Result<Self, ScreenError> {
        validate(rows, cols)?;
        let mut term = term::Terminal::try_new(usize::from(cols), usize::from(rows))
            .map_err(|_| ScreenError::Memory)?;
        term.set_scrollback_limit(HISTORY);
        term.set_cell_pixels(9, 20);
        let palette = TerminalPalette::default();
        term.set_palette(palette.vt());
        Ok(Self {
            parser: vt::Parser::new(),
            term,
            search: search::Search::default(),
            title: String::new(),
            dirty: (0..rows).collect(),
            row_stamps: Vec::new(),
            last_graphics_rev: 0,
            zoom: 1.,
            palette,
            default_cursor_shape: CursorShape::Block,
            cursor_blink_hidden: false,
            scrollback_limit: HISTORY,
        })
    }

    pub fn size(&self) -> (u16, u16) {
        (self.term.rows() as u16, self.term.cols() as u16)
    }

    pub fn cell(&self, row: u16, col: u16) -> Option<Cell> {
        let (rows, cols) = self.size();
        if row >= rows || col >= cols {
            return None;
        }
        let view = self.term.visible_row(usize::from(row));
        let raw = view.cells.get(usize::from(col)).unwrap_or_default();
        Some(Cell::from_raw(&self.term, &raw))
    }

    pub fn contents(&self) -> String {
        let (rows, _) = self.size();
        let mut lines: Vec<String> = (0..rows)
            .map(|r| row_plain_text(&self.term, self.term.visible_row(usize::from(r))))
            .collect();
        while lines.last().is_some_and(String::is_empty) {
            lines.pop();
        }
        lines.join("\n")
    }

    pub fn title(&self) -> &str {
        &self.title
    }

    pub fn cursor_position(&self) -> (u16, u16) {
        let (r, c) = self.term.cursor_position();
        (r as u16, c as u16)
    }

    pub fn cursor_visible(&self) -> bool {
        self.scrollback_offset() == 0
            && self.term.modes().cursor_visible
            && !self.cursor_blink_hidden
    }

    pub fn cursor_shape(&self) -> CursorShape {
        self.term.cursor_shape()
    }

    pub fn default_cursor_shape(&self) -> CursorShape {
        self.default_cursor_shape
    }

    pub fn set_default_cursor_shape(&mut self, shape: CursorShape) {
        if self.default_cursor_shape != shape {
            self.default_cursor_shape = shape;
            self.term.set_default_cursor_shape(shape);
            let row = self.cursor_position().0.min(self.size().0.saturating_sub(1));
            self.dirty.insert(row);
        }
    }

    pub fn cursor_blink_hidden(&self) -> bool {
        self.cursor_blink_hidden
    }

    pub fn set_cursor_blink_hidden(&mut self, hidden: bool) {
        if self.cursor_blink_hidden != hidden {
            self.cursor_blink_hidden = hidden;
            let row = self.cursor_position().0.min(self.size().0.saturating_sub(1));
            self.dirty.insert(row);
        }
    }

    pub fn scrollback_limit(&self) -> usize {
        self.scrollback_limit
    }

    pub fn set_scrollback_limit(&mut self, limit: usize) {
        self.scrollback_limit = limit;
        self.term.set_scrollback_limit(limit);
        self.dirty.extend(0..self.size().0);
    }

    pub fn scrollback_offset(&self) -> usize {
        self.term.display_offset()
    }

    pub fn scrollback_max(&self) -> usize {
        if self.term.is_alt_screen() {
            0
        } else {
            self.term.history().len()
        }
    }

    pub fn set_scrollback(&mut self, offset: usize) {
        let old = self.scrollback_offset();
        let target = offset.min(self.scrollback_max());
        let delta = target as isize - old as isize;
        if delta != 0 {
            self.term.scroll_display(delta);
            self.dirty.extend(0..self.size().0);
        }
    }

    /// Positive deltas move toward older rows. Zero offset follows the live tail.
    pub fn scroll_by(&mut self, delta: i32) {
        self.set_scrollback(
            self.scrollback_offset()
                .saturating_add_signed(delta as isize),
        );
    }

    pub fn zoom(&self) -> f32 {
        self.zoom
    }

    pub fn palette(&self) -> &TerminalPalette {
        &self.palette
    }

    pub fn set_palette(&mut self, palette: TerminalPalette) {
        if self.palette != palette {
            self.palette = palette;
            self.term.set_palette(palette.vt());
            self.dirty.extend(0..self.size().0);
        }
    }

    pub fn set_zoom(&mut self, zoom: f32) {
        let zoom = if zoom.is_nan() {
            1.
        } else {
            zoom.clamp(0.55, 3.0)
        };
        if self.zoom != zoom {
            self.zoom = zoom;
            let cw = (9.0 * zoom).round().max(1.0) as u32;
            let ch = (20.0 * zoom).round().max(1.0) as u32;
            self.term.set_cell_pixels(cw, ch);
            self.dirty.extend(0..self.size().0);
        }
    }

    pub fn clear(&mut self) {
        let (rows, cols) = self.size();
        let allow_local_files = self.term.graphics.allow_local_files();
        if let Ok(mut next) = term::Terminal::try_new(usize::from(cols), usize::from(rows)) {
            next.set_scrollback_limit(self.scrollback_limit);
            let cw = (9.0 * self.zoom).round().max(1.0) as u32;
            let ch = (20.0 * self.zoom).round().max(1.0) as u32;
            next.set_cell_pixels(cw, ch);
            next.set_palette(self.palette.vt());
            next.set_default_cursor_shape(self.default_cursor_shape);
            next.graphics.set_allow_local_files(allow_local_files);
            next.shell.next_seq = self.term.shell.next_seq;
            self.term = next;
        }
        self.parser = vt::Parser::new();
        self.title.clear();
        self.search.close();
        self.dirty = (0..rows).collect();
        self.row_stamps.clear();
        self.last_graphics_rev = 0;
    }

    pub fn dirty_rows(&self) -> &BTreeSet<u16> {
        &self.dirty
    }

    pub fn clear_dirty(&mut self) {
        let rows = self.size().0;
        self.dirty.clear();
        self.row_stamps.clear();
        for row in 0..rows {
            self.row_stamps
                .push(self.term.visible_row_stamp(usize::from(row)));
        }
        self.last_graphics_rev = self.term.graphics.revision;
    }

    pub fn process(&mut self, bytes: &[u8]) {
        let before = (self.cursor_position(), self.cursor_visible());
        self.parser.advance(&mut self.term, bytes);
        if let Some(title) = self.term.take_title() {
            self.title = title;
        }
        self.term.prune_links();
        if !self.term.is_alt_screen() {
            self.term.shell.prune(self.term.text_bounds().0);
        }

        if self.search.active {
            self.drain_search();
        }

        let after = (self.cursor_position(), self.cursor_visible());
        if before != after {
            let max_row = self.size().0.saturating_sub(1);
            self.dirty
                .extend([before.0.0.min(max_row), after.0.0.min(max_row)]);
        }
        let rows = self.size().0;
        if self.term.graphics.revision != self.last_graphics_rev {
            self.dirty.extend(0..rows);
        } else {
            for row in 0..rows {
                let stamp = self.term.visible_row_stamp(usize::from(row));
                if self.row_stamps.get(usize::from(row)) != Some(&stamp) {
                    self.dirty.insert(row);
                }
            }
        }
    }

    /// Resize with Congminal's history reflow.
    pub fn resize(&mut self, rows: u16, cols: u16) -> Result<(), ScreenError> {
        validate(rows, cols)?;
        let plan = self
            .term
            .prepare_resize(usize::from(cols), usize::from(rows))
            .map_err(|_| ScreenError::Memory)?;
        self.term.commit_resize(plan);
        if self.search.active {
            self.search.restart(&self.term);
            self.drain_search();
        }
        self.row_stamps.clear();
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
        let max_row = end.0.min(rows - 1);
        let mut result = String::new();
        for row in start.0..=max_row {
            let view = self.term.visible_row(usize::from(row));
            let mut first = if row == start.0 {
                usize::from(start.1).min(usize::from(cols - 1))
            } else {
                0
            };
            if view
                .cells
                .get(first)
                .is_some_and(|c| c.flags.contains(term::Flags::WIDE_SPACER))
            {
                first = first.saturating_sub(1);
            }
            let last = if row == end.0 {
                usize::from(end.1).min(usize::from(cols - 1))
            } else {
                usize::from(cols - 1)
            };
            let mut line_text = String::new();
            for col in first..=last {
                if let Some(raw) = view.cells.get(col) {
                    cell_text_into(&self.term, &raw, &mut line_text);
                }
            }
            let continues = view.wrapped && row < max_row;
            if !continues {
                let trimmed = line_text.trim_end_matches(' ').len();
                line_text.truncate(trimmed);
            }
            result.push_str(&line_text);
            if row < max_row && !continues {
                result.push('\n');
            }
        }
        result
    }

    pub fn word_range_at(&self, row: u16, col: u16) -> Option<((u16, u16), (u16, u16))> {
        let (rows, cols) = self.size();
        if row >= rows || col >= cols {
            return None;
        }
        let point = selection::Point {
            line: self.term.line_id(usize::from(row)),
            col: usize::from(col),
        };
        let sel = selection::Selection::new(point, selection::Kind::Word);
        let (a, b) = sel.range(&self.term)?;
        self.points_to_visible(a, b)
    }

    pub fn line_range_at(&self, row: u16, col: u16) -> Option<((u16, u16), (u16, u16))> {
        let (rows, cols) = self.size();
        if row >= rows || col >= cols {
            return None;
        }
        let point = selection::Point {
            line: self.term.line_id(usize::from(row)),
            col: usize::from(col),
        };
        let sel = selection::Selection::new(point, selection::Kind::Line);
        let (a, b) = sel.range(&self.term)?;
        self.points_to_visible(a, b)
    }

    fn points_to_visible(
        &self,
        a: selection::Point,
        b: selection::Point,
    ) -> Option<((u16, u16), (u16, u16))> {
        let (rows, cols) = self.size();
        let top = self.term.line_id(0);
        let bottom = top + u64::from(rows) - 1;
        if b.line < top || a.line > bottom {
            return None;
        }
        let r1 = a.line.saturating_sub(top).min(u64::from(rows - 1)) as u16;
        let c1 = if a.line < top {
            0
        } else {
            a.col.min(usize::from(cols - 1)) as u16
        };
        let r2 = b.line.saturating_sub(top).min(u64::from(rows - 1)) as u16;
        let c2 = if b.line > bottom {
            cols - 1
        } else {
            b.col.min(usize::from(cols - 1)) as u16
        };
        Some(((r1, c1), (r2, c2)))
    }

    // ---- Search ----

    fn drain_search(&mut self) {
        for _ in 0..4096 {
            if !self.search.pending() {
                break;
            }
            self.search.step(&self.term);
        }
    }

    pub fn set_search(&mut self, query: &str) -> SearchState {
        if query.is_empty() {
            self.clear_search();
            return self.search_state();
        }
        self.search.active = true;
        self.search.replace_query(query, &self.term);
        self.drain_search();
        if let Some((start, _)) = self.search.current() {
            self.term.reveal_line(start.line);
        }
        self.dirty.extend(0..self.size().0);
        self.search_state()
    }

    pub fn search_step(&mut self, forward: bool) -> SearchState {
        if !self.search.active {
            return self.search_state();
        }
        self.search.navigate(&self.term, forward);
        self.drain_search();
        if let Some((start, _)) = self.search.current() {
            self.term.reveal_line(start.line);
        }
        self.dirty.extend(0..self.size().0);
        self.search_state()
    }

    pub fn clear_search(&mut self) {
        if self.search.active || !self.search.query().is_empty() {
            self.search.close();
            self.dirty.extend(0..self.size().0);
        }
    }

    pub fn search_state(&self) -> SearchState {
        let current = self.search.current();
        SearchState {
            active: self.search.active,
            query: self.search.query().to_owned(),
            total: self.search.match_count(),
            current_index: self.search.selected_index(),
            line: current.map(|(s, _)| s.line),
            col: current.map(|(s, _)| s.col as u16),
        }
    }

    pub fn search_match_at(&self, row: u16, col: u16) -> SearchMatchKind {
        if !self.search.active {
            return SearchMatchKind::None;
        }
        let point = selection::Point {
            line: self.term.line_id(usize::from(row)),
            col: usize::from(col),
        };
        if let Some((a, b)) = self.search.current()
            && point >= a
            && point <= b
        {
            return SearchMatchKind::CurrentMatch;
        }
        let (s1, s2) = self.search.match_slices();
        for &(a, b) in s1.iter().chain(s2.iter()) {
            if point >= a && point <= b {
                return SearchMatchKind::Match;
            }
        }
        SearchMatchKind::None
    }

    // ---- Links (URLs & file:line:col paths) ----

    pub fn link_at(&self, row: u16, col: u16) -> Option<LinkHit> {
        let (rows, cols) = self.size();
        if row >= rows || col >= cols {
            return None;
        }
        let point = selection::Point {
            line: self.term.line_id(usize::from(row)),
            col: usize::from(col),
        };
        if let Some(hit) = links::at(&self.term, point) {
            return Some(LinkHit {
                kind: LinkKind::Url,
                target: hit.url.as_str().to_owned(),
                line: None,
                col: None,
            });
        }
        // Fallback: detect workspace file path (with optional :line[:col]).
        let sel = selection::Selection::new(point, selection::Kind::Word);
        let (start, end) = sel.range(&self.term)?;
        if start.line != end.line {
            return None;
        }
        let view = self.term.row_by_id(start.line)?;
        let mut raw = String::new();
        for c in start.col..=end.col.min(view.cells.len().saturating_sub(1)) {
            if let Some(cell) = view.cells.get(c) {
                cell_text_into(&self.term, &cell, &mut raw);
            }
        }
        parse_path_link(&raw)
    }

    // ---- Paste & Mouse ----

    pub fn bracketed_paste(&self) -> bool {
        self.term.modes().bracketed_paste
    }

    pub fn format_paste(&self, text: &str) -> Vec<u8> {
        // Convert lone LF to CR for terminal input while preserving explicit CRLF sequences.
        let mut normalized = String::with_capacity(text.len());
        let mut prev_cr = false;
        for ch in text.chars() {
            if ch == '\n' && !prev_cr {
                normalized.push('\r');
            } else {
                normalized.push(ch);
            }
            prev_cr = ch == '\r';
        }
        if self.bracketed_paste() {
            let mut out = Vec::with_capacity(normalized.len() + 12);
            out.extend_from_slice(b"\x1b[200~");
            // Prevent pasted payload from forging the bracketed-paste terminator.
            out.extend_from_slice(normalized.replace("\x1b[201~", "").as_bytes());
            out.extend_from_slice(b"\x1b[201~");
            out
        } else {
            normalized.into_bytes()
        }
    }

    pub fn is_alt_screen(&self) -> bool {
        self.term.is_alt_screen()
    }

    pub fn app_cursor(&self) -> bool {
        self.term.modes().app_cursor
    }

    pub fn focus_events(&self) -> bool {
        self.term.modes().focus_events
    }

    pub fn keyboard_flags(&self) -> u32 {
        self.term.keyboard_flags()
    }

    pub fn mouse_mode(&self) -> MouseMode {
        self.term.modes().mouse
    }

    pub fn mouse_reporting(&self) -> bool {
        self.term.modes().mouse != MouseMode::Off
    }

    pub fn encode_mouse(
        &self,
        action: MouseAction,
        row: u16,
        col: u16,
        mods: MouseMods,
    ) -> Option<Vec<u8>> {
        // Holding Shift always bypasses mouse reporting so local selection works.
        if mods.shift {
            return None;
        }
        let modes = self.term.modes();
        mouse::encode(
            action,
            usize::from(col),
            usize::from(row),
            mods,
            modes.mouse,
            modes.mouse_encoding,
        )
    }

    // ---- Shell Integration (OSC 7 / OSC 133) ----

    /// Absolute rows in the retained grid: zero is the oldest scrollback row.
    pub fn blocks(&self) -> Vec<BlockMark> {
        if self.term.is_alt_screen() {
            return Vec::new();
        }
        let (first, screen, _) = self.term.text_bounds();
        self.term
            .shell
            .blocks(first, screen + u64::from(self.cursor_position().0))
    }
    pub fn scroll_to_row(&mut self, row: usize) {
        self.set_scrollback(self.scrollback_max().saturating_sub(row));
    }

    pub fn shell_cwd(&self) -> Option<&str> {
        self.term.shell.cwd()
    }

    pub fn last_exit_code(&self) -> Option<i32> {
        self.term.shell.last_exit_code()
    }

    pub fn last_command_id(&self) -> Option<u64> {
        self.term.shell.last_command_id()
    }

    // ---- Kitty Inline Graphics ----

    /// Drain pending terminal query responses (DA1, CSI 14t/16t, OSC 10/11, Kitty graphics OK/ERR)
    /// to write back to the PTY stdin.
    pub fn take_response(&mut self) -> Vec<u8> {
        self.term.take_response()
    }

    pub fn set_allow_local_files(&mut self, allow: bool) {
        self.term.graphics.set_allow_local_files(allow);
    }

    pub fn allow_local_files(&self) -> bool {
        self.term.graphics.allow_local_files()
    }

    pub fn graphics_revision(&self) -> u64 {
        self.term.graphics.revision
    }

    pub fn visible_placements(&self) -> Vec<VisiblePlacement<'_>> {
        let (rows, cols) = self.size();
        let top_line = self.term.line_id(0);
        let alt = self.term.is_alt_screen();
        let mut out = Vec::new();

        // 1. Direct placements (a=T / a=p)
        for p in self.term.graphics.placements() {
            if p.virtual_ || p.alternate != alt {
                continue;
            }
            let start_row = p.line as i64 - top_line as i64;
            if start_row + i64::from(p.rows) <= 0 || start_row >= i64::from(rows) {
                continue;
            }
            if let Some(img) = self.term.graphics.image_by_id(p.image) {
                out.push(VisiblePlacement {
                    serial: img.serial,
                    image_width: img.width as u32,
                    image_height: img.height as u32,
                    rgba: img.rgba(),
                    crop: p.crop,
                    row: start_row as i32,
                    col: p.column as i32,
                    rows: p.rows,
                    cols: p.columns,
                    offset_x: p.offset[0],
                    offset_y: p.offset[1],
                    z: p.z,
                });
            }
        }

        // 2. Unicode placeholders (U+10EEEE)
        for r in 0..usize::from(rows) {
            let view = self.term.visible_row(r);
            let mut prev: Option<graphics::Placeholder> = None;
            for c in 0..usize::from(cols).min(view.cells.len()) {
                let cell = view.cell(c);
                if cell.c != graphics::PLACEHOLDER {
                    prev = None;
                    continue;
                }
                let Some(underline) = self.term.graphics.underline_color(cell.marks) else {
                    prev = None;
                    continue;
                };
                let marks = self.term.marks(cell.marks);
                let Some(ph) = graphics::Placeholder::parse(cell.fg, underline, marks, prev) else {
                    prev = None;
                    continue;
                };
                prev = Some(ph);
                let Some(vp) = self.term.graphics.virtual_placement(ph.image, ph.placement) else {
                    continue;
                };
                if ph.row >= vp.rows as usize || ph.column >= vp.columns as usize {
                    continue;
                }
                let Some(img) = self.term.graphics.image_by_id(ph.image) else {
                    continue;
                };
                let [cx, cy, cw, ch] = vp.crop;
                let sub_x = cx + (cw * ph.column as u32) / vp.columns.max(1);
                let sub_y = cy + (ch * ph.row as u32) / vp.rows.max(1);
                let sub_w = (cw / vp.columns.max(1)).max(1);
                let sub_h = (ch / vp.rows.max(1)).max(1);
                out.push(VisiblePlacement {
                    serial: img.serial,
                    image_width: img.width as u32,
                    image_height: img.height as u32,
                    rgba: img.rgba(),
                    crop: [sub_x, sub_y, sub_w, sub_h],
                    row: r as i32,
                    col: c as i32,
                    rows: 1,
                    cols: 1,
                    offset_x: 0,
                    offset_y: 0,
                    z: vp.z,
                });
            }
        }

        out
    }

    pub fn recent_scrollback(&self) -> Vec<String> {
        let history = self.term.history();
        let len = history.len();
        let start = len.saturating_sub(SNAPSHOT_LINES);
        (start..len)
            .map(|i| row_plain_text(&self.term, history.get(i)))
            .collect()
    }

    /// NGS1 | rows, cols (LE u16) | title bytes (LE u32 length) | LZ4 block
    /// with LE u32 decoded length. Encodes recent scrollback plus styled live grid,
    /// cursor state, alternate screen, bracketed paste, and shell CWD.
    pub fn encode_snapshot(&self) -> Vec<u8> {
        let (rows, cols) = self.size();
        let mut out = b"NGS1".to_vec();
        out.extend(rows.to_le_bytes());
        out.extend(cols.to_le_bytes());
        out.extend((self.title.len() as u32).to_le_bytes());
        out.extend(self.title.as_bytes());

        let mut repaint = Vec::new();
        let history = self.recent_scrollback();
        let screen = self.term.text_bounds().1;
        self.term.shell.snapshot_marks(
            &mut repaint,
            screen.saturating_sub(history.len() as u64),
            screen + u64::from(self.cursor_position().0),
        );
        if !history.is_empty() {
            for line in &history {
                repaint.extend_from_slice(line.as_bytes());
                repaint.extend_from_slice(b"\r\n");
            }
            // Push history off the visible screen before repainting live grid.
            repaint.extend(std::iter::repeat_n(b'\n', usize::from(rows - 1)));
            repaint.extend_from_slice(b"\x1b[H\x1b[2J");
        }
        if self.term.is_alt_screen() {
            repaint.extend_from_slice(b"\x1b[?1049h");
        }

        let grid = self.term.grid();
        let mut cur_fg = Color::Default;
        let mut cur_bg = Color::Default;
        let mut cur_style = StyleBits::NONE;

        for r in 0..usize::from(rows) {
            let row_ref = &grid[r];
            let _ = write!(repaint, "\x1b[{};1H", r + 1);
            // Find last non-default cell on this row to keep repaint compact.
            let last_non_default = row_ref
                .cells
                .iter()
                .rposition(|c| *c != term::Cell::default())
                .map_or(0, |i| i + 1);
            let limit = last_non_default.min(usize::from(cols));
            let mut c = 0;
            while c < limit {
                let raw = &row_ref.cells[c];
                if raw.flags.contains(term::Flags::WIDE_SPACER) {
                    c += 1;
                    continue;
                }
                let fg: Color = raw.fg.into();
                let bg: Color = raw.bg.into();
                let style = StyleBits::from_flags(raw.flags);
                if fg != cur_fg || bg != cur_bg || style != cur_style {
                    push_sgr(&mut repaint, fg, bg, style);
                    cur_fg = fg;
                    cur_bg = bg;
                    cur_style = style;
                }
                let mut buf = String::new();
                if raw.c == graphics::PLACEHOLDER {
                    buf.push(' ');
                } else {
                    buf.push(raw.c);
                    let marks = self.term.marks(raw.marks);
                    if raw.flags.contains(term::Flags::EMOJI) && !marks.starts_with('\u{FE0F}') {
                        buf.push('\u{FE0F}');
                    }
                    buf.push_str(marks);
                }
                repaint.extend_from_slice(buf.as_bytes());
                c += if raw.flags.contains(term::Flags::WIDE) {
                    2
                } else {
                    1
                };
            }
        }

        if cur_fg != Color::Default || cur_bg != Color::Default || !cur_style.is_empty() {
            repaint.extend_from_slice(b"\x1b[0m");
        }
        if self.term.modes().bracketed_paste {
            repaint.extend_from_slice(b"\x1b[?2004h");
        }
        match self.cursor_shape() {
            CursorShape::Block => {}
            CursorShape::Underline => repaint.extend_from_slice(b"\x1b[4 q"),
            CursorShape::Bar => repaint.extend_from_slice(b"\x1b[6 q"),
        }
        if !self.term.modes().cursor_visible {
            repaint.extend_from_slice(b"\x1b[?25l");
        }
        if let Some(cwd) = self.shell_cwd() {
            let _ = write!(repaint, "\x1b]7;file://localhost{cwd}\x07");
        }
        let (cy, cx) = self.cursor_position();
        let _ = write!(repaint, "\x1b[{};{}H", cy + 1, cx + 1);

        out.extend(lz4_flex::compress_prepend_size(&repaint));
        out
    }
}

fn parse_path_link(raw: &str) -> Option<LinkHit> {
    let trimmed = raw
        .trim_matches(['"', '\'', '`', '(', ')', '[', ']', '<', '>'])
        .trim_end_matches(['.', ',', ';']);
    if trimmed.is_empty()
        || trimmed.len() > 1024
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.chars().any(char::is_control)
    {
        return None;
    }

    // Parse optional trailing :line or :line:col
    let mut target = trimmed;
    let mut line: Option<u32> = None;
    let mut col: Option<u32> = None;

    if let Some((before, last)) = target.rsplit_once(':')
        && !last.is_empty()
        && last.bytes().all(|b| b.is_ascii_digit())
        && let Ok(n) = last.parse::<u32>()
    {
        if let Some((before2, prev)) = before.rsplit_once(':')
            && !prev.is_empty()
            && prev.bytes().all(|b| b.is_ascii_digit())
            && let Ok(l) = prev.parse::<u32>()
        {
            target = before2;
            line = Some(l);
            col = Some(n);
        } else {
            target = before;
            line = Some(n);
        }
    }

    let has_slash = target.contains('/') || target.contains('\\');
    let has_known_ext = target.rsplit_once('.').is_some_and(|(stem, ext)| {
        !stem.is_empty()
            && matches!(
                ext.to_ascii_lowercase().as_str(),
                "rs" | "ts"
                    | "tsx"
                    | "js"
                    | "jsx"
                    | "json"
                    | "toml"
                    | "md"
                    | "py"
                    | "go"
                    | "c"
                    | "h"
                    | "cpp"
                    | "hpp"
                    | "wgsl"
                    | "css"
                    | "html"
                    | "sh"
                    | "zsh"
                    | "bash"
                    | "yml"
                    | "yaml"
                    | "txt"
                    | "lock"
            )
    });
    if !has_slash && !has_known_ext {
        return None;
    }
    if target.ends_with('/') || target == "." || target == ".." {
        return None;
    }
    Some(LinkHit {
        kind: LinkKind::Path,
        target: target.to_owned(),
        line,
        col,
    })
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
        if let Some(rest) = data.strip_prefix(b"\x1b]777;negiko-blocks;") {
            let n = rest.iter().position(|&b| b == 7).ok_or(Snapshot)?;
            if n > 32768 {
                return Err(Snapshot);
            }
            state.process(&rest[n + 1..]);
            state
                .term
                .shell
                .restore_marks(&rest[..n], state.term.text_bounds().2)
                .ok_or(Snapshot)?;
        } else {
            state.process(&data);
        }
        state.title = title.into();
        Ok(Self(state))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn osc133_marks_rebase_when_history_is_trimmed() {
        let mut s = ScreenState::new(3, 24).unwrap();
        s.term.set_scrollback_limit(3);
        s.process(b"\x1b]133;C\x07one\r\n\x1b]133;D;2\x07\r\n\x1b]133;A\x07$\r\n\x1b]133;B\x07cmd\r\n\x1b]133;C\x07two");
        assert_eq!(s.blocks()[0].exit_code, Some(2));
        assert_eq!(s.blocks()[1].exit_code, None);
        s.process(b"\r\n\x1b]133;D;7\x07\r\n");
        assert_eq!(
            s.blocks()[1],
            BlockMark {
                seq: 1,
                prompt_row: 1,
                command_row: 2,
                output_start_row: 3,
                output_end_row: 4,
                exit_code: Some(7)
            }
        );
        s.scroll_to_row(1);
        assert_eq!(s.scrollback_offset(), 2);
        s.process(b"\r\n");
        assert_eq!(s.blocks().len(), 1);
        assert_eq!(s.blocks()[0].seq, 1);
        assert_eq!(s.blocks()[0].prompt_row, 0);
        let mut restored = ScreenSnapshot::decode(&s.encode_snapshot())
            .unwrap()
            .into_state();
        assert_eq!(restored.blocks(), s.blocks());
        restored.process(b"\x1b]133;C\x07");
        assert_eq!(restored.blocks().last().unwrap().seq, 2);
    }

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
    fn resize_reflows_wrapped_lines_without_losing_text() {
        let mut s = ScreenState::new(4, 12).unwrap();
        s.process(b"abcdefghij12");
        assert_eq!(s.contents(), "abcdefghij12");
        // Shrink width to 6 -> line wraps across 2 rows
        s.resize(4, 6).unwrap();
        assert_eq!(s.contents(), "abcdef\nghij12");
        // Expand width back to 12 -> reflows back onto 1 line!
        s.resize(4, 12).unwrap();
        assert_eq!(s.contents(), "abcdefghij12");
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
        assert_eq!(s.zoom(), 3.0);
        s.set_zoom(0.);
        assert_eq!(s.zoom(), 0.55);
        s.clear();
        assert_eq!(s.scrollback_max(), 0);
        assert_eq!(s.scrollback_offset(), 0);
        assert_eq!(s.contents(), "");
        assert_eq!(s.zoom(), 0.55);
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

    #[test]
    fn search_across_scrollback_and_screen_navigation() {
        let mut s = ScreenState::new(3, 20).unwrap();
        s.process(b"alpha error 1\r\nnormal\r\nbeta\r\ngamma\r\ndelta error 2");
        let st = s.set_search("error");
        assert!(st.active);
        assert_eq!(st.total, 2);
        assert_eq!(st.current_index, Some(0));
        // Scrollback revealed so the first match on line 0 is visible.
        assert!(s.scrollback_offset() > 0);
        let st2 = s.search_step(true);
        assert_eq!(st2.current_index, Some(1));
        assert_eq!(s.search_match_at(2, 6), SearchMatchKind::CurrentMatch);
        s.clear_search();
        assert!(!s.search_state().active);
        assert_eq!(s.search_match_at(2, 6), SearchMatchKind::None);
    }

    #[test]
    fn links_word_line_selection_paste_mouse_and_shell_integration() {
        let mut s = ScreenState::new(4, 60).unwrap();
        s.process(
            b"\x1b]7;file://mac/work/repo\x07\x1b]133;A\x07$ \x1b]133;B\x07\x1b]133;C\x07see https://negiko.dev and src/lib.rs:42:5\r\n\x1b]133;D;0\x07",
        );
        assert_eq!(s.shell_cwd(), Some("/work/repo"));
        assert_eq!(s.last_exit_code(), Some(0));
        let url_hit = s.link_at(0, 10).unwrap();
        assert_eq!(url_hit.kind, LinkKind::Url);
        assert_eq!(url_hit.target, "https://negiko.dev");
        let path_hit = s.link_at(0, 32).unwrap();
        assert_eq!(path_hit.kind, LinkKind::Path);
        assert_eq!(path_hit.target, "src/lib.rs");
        assert_eq!(path_hit.line, Some(42));
        assert_eq!(path_hit.col, Some(5));

        let word = s.word_range_at(0, 32).unwrap();
        assert_eq!(
            s.extract_selection(word.0.0, word.0.1, word.1.0, word.1.1),
            "src/lib.rs:42:5"
        );
        let line = s.line_range_at(0, 4).unwrap();
        assert!(
            s.extract_selection(line.0.0, line.0.1, line.1.0, line.1.1)
                .contains("src/lib.rs:42:5")
        );

        // Bracketed paste mode
        assert!(!s.bracketed_paste());
        assert_eq!(s.format_paste("a\nb"), b"a\rb");
        s.process(b"\x1b[?2004h");
        assert!(s.bracketed_paste());
        assert_eq!(s.format_paste("a\nb"), b"\x1b[200~a\rb\x1b[201~");

        // Mouse SGR reporting + Shift bypass
        s.process(b"\x1b[?1000h\x1b[?1006h");
        let seq = s
            .encode_mouse(
                MouseAction::Press(MouseButton::Left),
                1,
                2,
                MouseMods::default(),
            )
            .unwrap();
        assert_eq!(seq, b"\x1b[<0;3;2M");
        assert!(
            s.encode_mouse(
                MouseAction::Press(MouseButton::Left),
                1,
                2,
                MouseMods {
                    shift: true,
                    ..Default::default()
                }
            )
            .is_none()
        );
    }

    #[test]
    fn kitty_rgba_and_png_graphics_decode_and_place() {
        let mut s = ScreenState::new(4, 16).unwrap();
        // 1x1 bright red RGBA pixel [255, 0, 0, 255] -> base64 "/wAA/w=="
        s.process(b"\x1b_Ga=T,f=32,s=1,v=1,i=7,c=2,r=1;/wAA/w==\x1b\\");
        let placements = s.visible_placements();
        assert_eq!(placements.len(), 1);
        assert_eq!(placements[0].rgba, &[255, 0, 0, 255]);
        assert_eq!(placements[0].cols, 2);
        assert_eq!(placements[0].rows, 1);

        // Delete all placements
        s.process(b"\x1b_Ga=d,d=A\x1b\\");
        assert!(s.visible_placements().is_empty());
    }

    fn test_base64_encode(bytes: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let b0 = chunk[0];
            let b1 = *chunk.get(1).unwrap_or(&0);
            let b2 = *chunk.get(2).unwrap_or(&0);
            out.push(TABLE[(b0 >> 2) as usize] as char);
            out.push(TABLE[(((b0 & 3) << 4) | (b1 >> 4)) as usize] as char);
            if chunk.len() > 1 {
                out.push(TABLE[(((b1 & 15) << 2) | (b2 >> 6)) as usize] as char);
            } else {
                out.push('=');
            }
            if chunk.len() > 2 {
                out.push(TABLE[(b2 & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
        out
    }

    fn make_test_jpeg(w: u32, h: u32) -> Vec<u8> {
        let img = ::image::RgbaImage::from_fn(w, h, |x, y| {
            ::image::Rgba([
                ((x * 13 + y * 7) % 256) as u8,
                ((x * 5 + y * 19) % 256) as u8,
                ((x * 29 + y * 3) % 256) as u8,
                255,
            ])
        });
        let rgb = ::image::DynamicImage::ImageRgba8(img).to_rgb8();
        let mut buf = Vec::new();
        rgb.write_to(&mut std::io::Cursor::new(&mut buf), ::image::ImageFormat::Jpeg)
            .unwrap();
        buf
    }

    #[test]
    fn kitty_query_response_large_single_packet_jpeg_and_local_temp_file() {
        let mut s = ScreenState::new(12, 40).unwrap();

        // 1. Kitty query `a=q` must produce `\x1b_Gi=31;OK\x1b\\` in take_response()
        s.process(b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\");
        assert_eq!(s.take_response(), b"\x1b_Gi=31;OK\x1b\\");
        assert!(s.take_response().is_empty());

        // 2. Unchunked single-packet > 5KB (64x64 RGBA = 16384 bytes -> >21KB base64)
        let raw_rgba = vec![0x22, 0x88, 0xcc, 0xff].repeat(64 * 64);
        let b64 = test_base64_encode(&raw_rgba);
        assert!(b64.len() > 20_000);
        let seq = format!("\x1b_Ga=T,f=32,s=64,v=64,i=42,c=8,r=3;{b64}\x1b\\");
        s.process(seq.as_bytes());
        assert_eq!(s.take_response(), b"\x1b_Gi=42;OK\x1b\\");
        let placements = s.visible_placements();
        assert_eq!(placements.len(), 1);
        assert_eq!(placements[0].image_width, 64);
        assert_eq!(placements[0].image_height, 64);

        // 3. JPEG image via Kitty f=100
        let jpeg = make_test_jpeg(48, 36);
        let jpeg_b64 = test_base64_encode(&jpeg);
        let jpeg_seq = format!("\x1b_Ga=T,f=100,i=43,c=6,r=2;{jpeg_b64}\x1b\\");
        s.process(jpeg_seq.as_bytes());
        assert_eq!(s.take_response(), b"\x1b_Gi=43;OK\x1b\\");
        assert_eq!(s.visible_placements().len(), 2);

        // 4. Local temp file `t=t`: rejected when allow_local_files == false, succeeds + cleans up when true
        let temp_path = std::env::temp_dir().join(format!(
            "negiko-tty-graphics-protocol-test-{}.jpg",
            std::process::id()
        ));
        std::fs::write(&temp_path, &jpeg).unwrap();
        let path_b64 = test_base64_encode(temp_path.to_str().unwrap().as_bytes());
        let file_seq = format!("\x1b_Ga=T,t=t,f=100,i=44,c=5,r=2;{path_b64}\x1b\\");

        // Disabled by default -> ENOTSUP, file untouched
        s.process(file_seq.as_bytes());
        let denied = String::from_utf8(s.take_response()).unwrap();
        assert!(denied.contains("ENOTSUP"), "unexpected reply: {denied}");
        assert!(temp_path.exists());

        // Enabled for local trusted PTY -> OK, placement added, temp file removed
        s.set_allow_local_files(true);
        s.process(file_seq.as_bytes());
        assert_eq!(s.take_response(), b"\x1b_Gi=44;OK\x1b\\");
        assert_eq!(s.visible_placements().len(), 3);
        assert!(!temp_path.exists());
    }

    #[test]
    fn iterm2_osc_1337_inline_image_over_4kb_decodes_and_advances_cursor() {
        let mut s = ScreenState::new(12, 40).unwrap();
        // High-entropy 128x96 JPEG comfortably exceeds the 4 KiB standard OSC limit
        let jpeg = make_test_jpeg(128, 96);
        let b64 = test_base64_encode(&jpeg);
        assert!(b64.len() > 4096, "expected >4KB base64, got {}", b64.len());

        let before = s.cursor_position();
        let osc = format!("\x1b]1337;File=inline=1;width=10;height=3:{b64}\x07");
        s.process(osc.as_bytes());

        let placements = s.visible_placements();
        assert_eq!(placements.len(), 1);
        assert_eq!(placements[0].image_width, 128);
        assert_eq!(placements[0].image_height, 96);
        assert_eq!(placements[0].cols, 10);
        assert_eq!(placements[0].rows, 3);
        let after = s.cursor_position();
        assert!(
            after.0 > before.0,
            "cursor row should advance: before={before:?} after={after:?}"
        );
    }

    #[test]
    fn palette_cursor_blink_scrollback_focus_and_kitty_keyboard_flags() {
        let mut s = ScreenState::new(4, 24).unwrap();

        // 1. set_palette persists across clear()
        let custom = TerminalPalette::catppuccin_latte();
        s.clear_dirty();
        s.set_palette(custom);
        assert_eq!(s.palette(), &custom);
        assert_eq!(s.dirty_rows().len(), 4);

        // 2. set_default_cursor_shape + set_cursor_blink_hidden without polluting DECTCEM
        s.clear_dirty();
        s.set_default_cursor_shape(CursorShape::Bar);
        assert_eq!(s.cursor_shape(), CursorShape::Bar);
        assert!(s.dirty_rows().contains(&0));
        s.clear_dirty();
        assert!(s.cursor_visible());
        s.set_cursor_blink_hidden(true);
        assert!(!s.cursor_visible());
        assert!(s.dirty_rows().contains(&0));
        // Snapshot still encodes visible cursor because DECTCEM (?25h) was not turned off
        let restored = ScreenSnapshot::decode(&s.encode_snapshot())
            .unwrap()
            .into_state();
        assert!(restored.cursor_visible());
        s.set_cursor_blink_hidden(false);
        assert!(s.cursor_visible());
        // Guest DECTCEM ?25l still hides cursor even when blink is shown
        s.process(b"\x1b[?25l");
        assert!(!s.cursor_visible());
        s.process(b"\x1b[?25h");
        assert!(s.cursor_visible());

        // 3. set_scrollback_limit persists across clear()
        s.set_scrollback_limit(2);
        s.process(b"l1\r\nl2\r\nl3\r\nl4\r\nl5\r\nl6\r\nl7");
        assert_eq!(s.scrollback_max(), 2);
        s.clear();
        assert_eq!(s.palette(), &custom);
        assert_eq!(s.cursor_shape(), CursorShape::Bar);
        assert_eq!(s.scrollback_limit(), 2);
        s.process(b"a\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng");
        assert_eq!(s.scrollback_max(), 2);

        // 4. DECSET 1004 focus events
        assert!(!s.focus_events());
        s.process(b"\x1b[?1004h");
        assert!(s.focus_events());
        s.process(b"\x1b[?1004l");
        assert!(!s.focus_events());

        // 5. Kitty keyboard protocol flags stack (CSI > 1 u / CSI < u)
        assert_eq!(s.keyboard_flags(), 0);
        s.process(b"\x1b[>1u");
        assert_eq!(s.keyboard_flags(), 1);
        s.process(b"\x1b[<u");
        assert_eq!(s.keyboard_flags(), 0);
    }
}
