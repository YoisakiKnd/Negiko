use super::{error, json};
use negiko_term::{
    ScreenSnapshot, ScreenState,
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

type Grid = Mutex<ScreenState>;
static NEXT: AtomicU32 = AtomicU32::new(1);
static SCREENS: LazyLock<Mutex<HashMap<u32, Weak<Grid>>>> = LazyLock::new(Default::default);

/// Restorable VT100 grid shared with a GPU renderer, without copying PTY output through props.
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
        self.screen().process(&bytes)
    }
    /// Change the visible grid dimensions.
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
    /// Scale logical terminal metrics, independently of device scale.
    pub fn set_zoom(&mut self, zoom: f32) {
        self.screen().set_zoom(zoom)
    }
    /// Reset the grid and its scrollback without changing zoom or dimensions.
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
    /// Read size, cell metrics, title and cursor state as JSON.
    pub fn metadata(&self) -> Result<String, String> {
        let s = self.screen();
        json(
            &json!({"size":s.size(),"cell":gpu::cell_metrics(&s),"zoom":s.zoom(),"scrollback_offset":s.scrollback_offset(),"scrollback_max":s.scrollback_max(),"title":s.title(),"cursor":s.cursor_position(),"visible":s.cursor_visible()}),
        )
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
