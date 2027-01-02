use super::{error, json};
use negiko_term::{
    CursorShape, MouseAction, MouseButton, MouseMods, ScreenSnapshot, ScreenState,
    gpu::{self, Renderer, Selection, Viewport},
};
use nsh_core::prelude::*;
use nsh_gpu::{GpuFrame, GpuRenderer, GpuViewExt};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, LazyLock, Mutex, MutexGuard, Weak,
        atomic::{AtomicU32, Ordering},
    },
};

fn parse_rgba(v: &Value) -> Result<[u8; 4], String> {
    if let Some(s) = v.as_str() {
        let Some(hex) = s.trim().strip_prefix('#') else {
            return Err(format!("invalid hex color (expected #RGB/#RRGGBB/#RRGGBBAA): {s}"));
        };
        let bytes = match hex.len() {
            3 => {
                let r = u8::from_str_radix(&hex[0..1], 16).map_err(|e| e.to_string())?;
                let g = u8::from_str_radix(&hex[1..2], 16).map_err(|e| e.to_string())?;
                let b = u8::from_str_radix(&hex[2..3], 16).map_err(|e| e.to_string())?;
                [r * 17, g * 17, b * 17, 255]
            }
            6 => {
                let r = u8::from_str_radix(&hex[0..2], 16).map_err(|e| e.to_string())?;
                let g = u8::from_str_radix(&hex[2..4], 16).map_err(|e| e.to_string())?;
                let b = u8::from_str_radix(&hex[4..6], 16).map_err(|e| e.to_string())?;
                [r, g, b, 255]
            }
            8 => {
                let r = u8::from_str_radix(&hex[0..2], 16).map_err(|e| e.to_string())?;
                let g = u8::from_str_radix(&hex[2..4], 16).map_err(|e| e.to_string())?;
                let b = u8::from_str_radix(&hex[4..6], 16).map_err(|e| e.to_string())?;
                let a = u8::from_str_radix(&hex[6..8], 16).map_err(|e| e.to_string())?;
                [r, g, b, a]
            }
            _ => return Err(format!("invalid hex color: {s}")),
        };
        return Ok(bytes);
    }
    if let Some(arr) = v.as_array()
        && (arr.len() == 3 || arr.len() == 4)
    {
        let chan = |idx: usize| -> Result<u8, String> {
            let n = arr[idx]
                .as_u64()
                .ok_or_else(|| "color channel must be 0..=255".to_owned())?;
            u8::try_from(n).map_err(|_| "color channel out of range".to_owned())
        };
        let a = if arr.len() == 4 { chan(3)? } else { 255 };
        return Ok([chan(0)?, chan(1)?, chan(2)?, a]);
    }
    Err("expected #RRGGBB hex string or [r,g,b(,a)] array".to_owned())
}

type Grid = Mutex<ScreenState>;

#[derive(JsObject)]
pub struct TerminalBlock {
    seq: f64,
    #[prop(rename = "prompt_row")]
    prompt_row: u32,
    #[prop(rename = "command_row")]
    command_row: u32,
    #[prop(rename = "output_start_row")]
    output_start_row: u32,
    #[prop(rename = "output_end_row")]
    output_end_row: u32,
    #[prop(rename = "exit_code")]
    exit_code: Option<i32>,
}
static NEXT: AtomicU32 = AtomicU32::new(1);
static SCREENS: LazyLock<Mutex<HashMap<u32, Weak<Grid>>>> = LazyLock::new(Default::default);

/// Restorable Congminal VT grid shared with a GPU renderer, without copying PTY output through props.
#[class]
pub struct TerminalBuffer {
    id: u32,
    grid: Arc<Grid>,
}
impl TerminalBuffer {
    fn screen(&self) -> MutexGuard<'_, ScreenState> {
        self.grid.lock().unwrap()
    }
}
impl Drop for TerminalBuffer {
    fn drop(&mut self) {
        SCREENS.lock().unwrap().remove(&self.id);
    }
}
#[class]
impl TerminalBuffer {
    /// Create a bounded terminal grid.
    pub fn new(rows: u16, cols: u16) -> Result<Self, String> {
        let grid = Arc::new(Mutex::new(ScreenState::new(rows, cols).map_err(error)?));
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        SCREENS.lock().unwrap().insert(id, Arc::downgrade(&grid));
        Ok(Self { id, grid })
    }
    /// Stable renderer handle, valid until disposal.
    #[getter]
    pub fn buffer_id(&self) -> u32 {
        self.id
    }
    /// Attribution and redistribution terms for the bundled glyphs.
    pub fn font_license(&self) -> String {
        gpu::FONT_LICENSE.to_owned()
    }
    /// Feed raw PTY output.
    pub fn process(&mut self, bytes: Vec<u8>) {
        let mut s = self.screen();
        s.process(&bytes);
        let _ = s.take_response();
    }
    /// Allow Kitty `t=f` / `t=t` local file loading (only enabled for trusted local PTYs).
    pub fn set_allow_local_files(&mut self, allow: bool) {
        self.screen().set_allow_local_files(allow);
    }
    /// Change the visible grid dimensions with history reflow.
    pub fn resize(&mut self, rows: u16, cols: u16) -> Result<(), String> {
        self.screen().resize(rows, cols).map_err(error)
    }
    /// Set the distance in rows from the live tail.
    pub fn set_scrollback(&mut self, offset: u32) {
        self.screen().set_scrollback(offset as usize)
    }
    /// Positive deltas move toward older history.
    pub fn scroll_by(&mut self, delta: i32) {
        self.screen().scroll_by(delta)
    }
    /// Absolute rows relative to the oldest retained scrollback row.
    pub fn blocks(&self) -> Vec<TerminalBlock> {
        self.screen()
            .blocks()
            .into_iter()
            .map(|m| TerminalBlock {
                seq: m.seq as f64,
                prompt_row: m.prompt_row as u32,
                command_row: m.command_row as u32,
                output_start_row: m.output_start_row as u32,
                output_end_row: m.output_end_row as u32,
                exit_code: m.exit_code,
            })
            .collect()
    }
    /// Put an absolute scrollback row at the top, clamped to the live tail.
    pub fn scroll_to_row(&mut self, row: u32) {
        self.screen().scroll_to_row(row as usize)
    }
    /// Scale logical terminal metrics, independently of device scale.
    pub fn set_zoom(&mut self, zoom: f32) {
        self.screen().set_zoom(zoom)
    }
    /// Swap the runtime GPU/VT terminal palette from a JSON object (`bg`/`background`, `fg`/`foreground`, `cursor`, `selection`, `ansi[16]`).
    pub fn set_palette(&mut self, palette_json: String) -> Result<(), String> {
        let v: Value = serde_json::from_str(&palette_json).map_err(error)?;
        let obj = v
            .as_object()
            .ok_or_else(|| "palette must be a JSON object".to_owned())?;
        let mut pal = *self.screen().palette();
        if let Some(bg) = obj.get("bg").or_else(|| obj.get("background")) {
            pal.bg = parse_rgba(bg)?;
        }
        if let Some(fg) = obj.get("fg").or_else(|| obj.get("foreground")) {
            pal.fg = parse_rgba(fg)?;
        }
        if let Some(cursor) = obj.get("cursor") {
            pal.cursor = parse_rgba(cursor)?;
        }
        if let Some(selection) = obj.get("selection") {
            pal.selection = parse_rgba(selection)?;
        }
        if let Some(ansi) = obj.get("ansi") {
            let list = ansi
                .as_array()
                .ok_or_else(|| "palette.ansi must be an array of 16 colors".to_owned())?;
            if list.len() != 16 {
                return Err(format!("palette.ansi must have 16 entries, got {}", list.len()));
            }
            for (idx, item) in list.iter().enumerate() {
                pal.ansi[idx] = parse_rgba(item)?;
            }
        }
        self.screen().set_palette(pal);
        Ok(())
    }
    /// Set the default cursor shape (`block` | `bar` | `underline`) used when DECSCUSR is not overridden.
    pub fn set_default_cursor_shape(&mut self, shape: String) {
        let parsed = match shape.trim().to_ascii_lowercase().as_str() {
            "bar" | "beam" => CursorShape::Bar,
            "underline" => CursorShape::Underline,
            _ => CursorShape::Block,
        };
        self.screen().set_default_cursor_shape(parsed);
    }
    /// Toggle visual cursor blink hide without mutating guest DECTCEM (?25h/?25l).
    pub fn set_cursor_blink_hidden(&mut self, hidden: bool) {
        self.screen().set_cursor_blink_hidden(hidden);
    }
    /// Set maximum retained scrollback history lines (preserved across clear/restore).
    pub fn set_scrollback_limit(&mut self, lines: u32) {
        self.screen().set_scrollback_limit(lines as usize);
    }
    /// Reset the grid and its scrollback without changing zoom, palette, cursor shape, scrollback limit, or dimensions.
    pub fn clear(&mut self) {
        self.screen().clear()
    }
    /// Encode a compressed screen snapshot.
    pub fn snapshot(&self) -> Vec<u8> {
        self.screen().encode_snapshot()
    }
    /// Replace this grid from a validated snapshot.
    pub fn restore(&mut self, bytes: Vec<u8>) -> Result<(), String> {
        let mut next = ScreenSnapshot::decode(&bytes).map_err(error)?.into_state();
        let mut screen = self.screen();
        next.set_zoom(screen.zoom());
        next.set_palette(*screen.palette());
        next.set_default_cursor_shape(screen.default_cursor_shape());
        next.set_cursor_blink_hidden(screen.cursor_blink_hidden());
        next.set_scrollback_limit(screen.scrollback_limit());
        next.set_allow_local_files(screen.allow_local_files());
        *screen = next;
        Ok(())
    }
    /// Read visible plain text, e.g. for the accessible transcript.
    pub fn contents(&self) -> String {
        self.screen().contents()
    }
    /// Copy an inclusive range of cells.
    pub fn extract_selection(&self, r1: u16, c1: u16, r2: u16, c2: u16) -> String {
        self.screen().extract_selection(r1, c1, r2, c2)
    }
    /// Double-click word selection range as JSON `[[r1,c1],[r2,c2]]` or `"null"`.
    pub fn word_range_at(&self, row: u16, col: u16) -> Result<String, String> {
        json(&self.screen().word_range_at(row, col))
    }
    /// Triple-click line selection range as JSON `[[r1,c1],[r2,c2]]` or `"null"`.
    pub fn line_range_at(&self, row: u16, col: u16) -> Result<String, String> {
        json(&self.screen().line_range_at(row, col))
    }
    /// Detect a URL or workspace `file:line:col` link at cell `(row, col)`.
    pub fn link_at(&self, row: u16, col: u16) -> Result<String, String> {
        json(&self.screen().link_at(row, col))
    }
    /// Set or update the terminal full-text search query and reveal the active match.
    pub fn set_search(&mut self, query: String) -> Result<String, String> {
        let state = self.screen().set_search(&query);
        json(&state)
    }
    /// Step search matches forward or backward and reveal the match.
    pub fn search_step(&mut self, forward: bool) -> Result<String, String> {
        let state = self.screen().search_step(forward);
        json(&state)
    }
    /// Clear active terminal search state and highlights.
    pub fn clear_search(&mut self) {
        self.screen().clear_search();
    }
    /// Format pasted text according to bracketed paste mode.
    pub fn format_paste(&self, text: String) -> Vec<u8> {
        self.screen().format_paste(&text)
    }
    /// Whether the running program enabled bracketed paste mode (DECSET 2004).
    pub fn bracketed_paste(&self) -> bool {
        self.screen().bracketed_paste()
    }
    /// Whether the terminal is currently displaying the alternate screen buffer (DECSET 1049/47/1047).
    pub fn is_alt_screen(&self) -> bool {
        self.screen().is_alt_screen()
    }
    /// Whether DECCKM application cursor keys mode (DECSET 1) is enabled.
    pub fn app_cursor(&self) -> bool {
        self.screen().app_cursor()
    }
    /// Whether any VT/SGR mouse reporting mode (1000/1002/1003) is enabled.
    pub fn mouse_reporting(&self) -> bool {
        self.screen().mouse_reporting()
    }
    /// Whether DECSET 1004 focus in/out event reporting is enabled.
    pub fn focus_events(&self) -> bool {
        self.screen().focus_events()
    }
    /// Active Kitty keyboard protocol enhancement flags (CSI > flags u).
    pub fn keyboard_flags(&self) -> u32 {
        self.screen().keyboard_flags()
    }
    /// Encode a mouse event when mouse reporting is active (Shift bypasses reporting).
    #[allow(clippy::too_many_arguments)]
    pub fn encode_mouse(
        &self,
        action: String,
        button: u16,
        row: u16,
        col: u16,
        shift: bool,
        alt: bool,
        ctrl: bool,
    ) -> Vec<u8> {
        let btn = match button {
            1 => MouseButton::Middle,
            2 => MouseButton::Right,
            _ => MouseButton::Left,
        };
        let act = match action.as_str() {
            "press" => MouseAction::Press(btn),
            "release" => MouseAction::Release(btn),
            "move" => MouseAction::Move(if button == 255 { None } else { Some(btn) }),
            "wheel_up" => MouseAction::WheelUp,
            "wheel_down" => MouseAction::WheelDown,
            _ => return Vec::new(),
        };
        let mods = MouseMods {
            shift,
            alt,
            ctrl,
            logo: false,
        };
        self.screen()
            .encode_mouse(act, row, col, mods)
            .unwrap_or_default()
    }
    /// Hit test a logical point, clamped to the viewport.
    pub fn cell_at(&self, x: f32, y: f32) -> Vec<u16> {
        let (r, c) = gpu::cell_at(&self.screen(), x, y);
        vec![r, c]
    }
    /// Return and clear the set of changed rows.
    pub fn take_dirty_rows(&mut self) -> Vec<u16> {
        let mut s = self.screen();
        let rows = s.dirty_rows().iter().copied().collect();
        s.clear_dirty();
        rows
    }
    /// Read size, cell metrics, title, cursor, shell integration, and search state as JSON.
    pub fn metadata(&self) -> Result<String, String> {
        let s = self.screen();
        let shape = match s.cursor_shape() {
            CursorShape::Block => "block",
            CursorShape::Underline => "underline",
            CursorShape::Bar => "bar",
        };
        json(&json!({
            "size": s.size(),
            "cell": gpu::cell_metrics(&s),
            "zoom": s.zoom(),
            "scrollback_offset": s.scrollback_offset(),
            "scrollback_max": s.scrollback_max(),
            "title": s.title(),
            "cursor": s.cursor_position(),
            "cursor_shape": shape,
            "visible": s.cursor_visible(),
            "bracketed_paste": s.bracketed_paste(),
            "alt_screen": s.is_alt_screen(),
            "app_cursor": s.app_cursor(),
            "mouse_reporting": s.mouse_reporting(),
            "focus_events": s.focus_events(),
            "keyboard_flags": s.keyboard_flags(),
            "shell_cwd": s.shell_cwd(),
            "last_exit_code": s.last_exit_code(),
            "last_command_id": s.last_command_id(),
            "search": s.search_state(),
        }))
    }
}

/// GPU grid bindings. Only a version and selection cross the UI bridge on repaint.
#[derive(Debug, Clone, PartialEq, Props)]
pub struct GpuTerminalProps {
    /// TerminalBuffer.bufferId.
    pub buffer_id: Prop<u32>,
    /// Monotonically increasing repaint token.
    pub revision: Prop<u32>,
    /// JSON pair of [row,column] endpoints, or null.
    pub selection: Prop<SharedString>,
}
/// Native terminal surface. Safe to mount on a headless host with no adapter.
#[component]
pub fn GpuTerminal(props: GpuTerminalProps, _cx: Scope<NoEvent>) -> impl IntoElement {
    #[cfg(target_arch = "wasm32")]
    crate::web::install();
    gpu_view()
        .renderer(TerminalRenderer::default)
        .prop("buffer", move || Value::from(props.buffer_id.get()))
        .prop("revision", move || Value::from(props.revision.get()))
        .prop("selection", move || {
            Value::from(props.selection.get().to_string())
        })
        .w_full()
        .h_full()
}
#[derive(Default)]
struct TerminalRenderer {
    screen: Weak<Grid>,
    selection: Option<Selection>,
    renderer: Option<Renderer>,
}
impl GpuRenderer for TerminalRenderer {
    fn set_prop(&mut self, name: &str, value: Option<&Value>) {
        match name {
            "buffer" => {
                self.screen = value
                    .and_then(Value::as_u64)
                    .and_then(|id| SCREENS.lock().unwrap().get(&(id as u32)).cloned())
                    .unwrap_or_default();
                self.renderer = None;
            }
            "selection" => {
                self.selection = value
                    .and_then(Value::as_str)
                    .and_then(|s| serde_json::from_str(s).ok())
            }
            _ => {}
        }
    }
    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let Some(grid) = self.screen.upgrade() else {
            return;
        };
        if self
            .renderer
            .as_ref()
            .is_some_and(|r| r.format != frame.format())
        {
            self.renderer = None;
        }
        let r = self
            .renderer
            .get_or_insert_with(|| Renderer::new(frame.device(), frame.queue(), frame.format()));
        let view = Viewport {
            width: frame.width(),
            height: frame.height(),
            scale: frame.scale(),
            selection: self.selection,
        };
        r.update(&mut grid.lock().unwrap(), view);
        let target = frame.target().clone();
        r.draw(&target, frame.encoder());
    }
}
