//! The shared wire/terminal core builds for the browser without a Node or Tokio.
use negiko_protocol::{self as wire, BinaryFrame, ControlFrame, FrameKind};
use negiko_term::{ScreenSnapshot, ScreenState};
use nsh_core::prelude::*;
use serde::Serialize;
use uuid::Uuid;

#[cfg(not(target_arch = "wasm32"))]
mod host;

#[native_module("negiko-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<Protocol>()
        .class::<TurnAggregator>()
        .class::<TerminalBuffer>();
    #[cfg(not(target_arch = "wasm32"))]
    registry.class::<host::EmbeddedNode>();
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(error)
}

#[module]
/// Wire validation and dispatch helpers shared by desktop and web.
pub struct Protocol;
#[module]
impl Protocol {
    /// Whether this host can embed the local Node.
    pub fn is_native_host() -> bool {
        cfg!(not(target_arch = "wasm32"))
    }
    /// Validate the operation and serialize a routed control frame.
    pub fn encode_control(
        id: String,
        target: Option<String>,
        payload: String,
    ) -> Result<String, String> {
        json(&ControlFrame {
            id,
            target_node_id: target,
            payload: serde_json::from_str(&payload).map_err(error)?,
        })
    }
    /// Validate an incoming frame and return its canonical JSON.
    pub fn decode_control(frame: String) -> Result<String, String> {
        json(&serde_json::from_str::<ControlFrame>(&frame).map_err(error)?)
    }
    /// Encode a binary kind, session UUID and raw bytes.
    pub fn encode_binary(kind: u16, session: String, payload: Vec<u8>) -> Result<Vec<u8>, String> {
        Ok(BinaryFrame {
            kind: FrameKind::try_from(u8::try_from(kind).map_err(error)?).map_err(error)?,
            session_id: Uuid::parse_str(&session).map_err(error)?,
            payload: &payload,
        }
        .encode())
    }
    /// Validate the frame and return its header. The caller can subarray(17) without copying the payload.
    pub fn decode_binary(bytes: Vec<u8>) -> Result<String, String> {
        let frame = BinaryFrame::decode(&bytes).map_err(error)?;
        json(
            &serde_json::json!({"kind":frame.kind as u8,"session_id":frame.session_id,"payload_offset":wire::HEADER_LEN}),
        )
    }
    /// Render visible thread context, omitting private reasoning.
    pub fn build_dispatch_brief(thread: String, note: Option<String>) -> Result<String, String> {
        Ok(wire::build_dispatch_brief(
            &serde_json::from_str(&thread).map_err(error)?,
            note.as_deref(),
        ))
    }
}

#[class]
/// One canonical assistant turn.
pub struct TurnAggregator {
    inner: Option<wire::TurnAggregator>,
}
#[class]
impl TurnAggregator {
    /// Start collecting events for the selected model.
    pub fn new(created_at_ms: f64, model_tag: Option<String>) -> Self {
        Self {
            inner: Some(wire::TurnAggregator::new(created_at_ms as i64, model_tag)),
        }
    }
    /// Fold one serialized UnifiedEvent in stream order.
    pub fn push(&mut self, event: String) -> Result<(), String> {
        self.inner
            .as_mut()
            .ok_or("finished turn")?
            .push(&serde_json::from_str(&event).map_err(error)?)
            .map_err(error)
    }
    /// Consume a successfully completed turn as canonical message JSON.
    pub fn finish(&mut self) -> Result<String, String> {
        json(
            &self
                .inner
                .take()
                .ok_or("finished turn")?
                .finish()
                .map_err(error)?,
        )
    }
}

#[class]
/// Restorable VT100 grid. Coordinates are zero-based.
pub struct TerminalBuffer {
    screen: ScreenState,
}
#[class]
impl TerminalBuffer {
    /// Create a bounded terminal grid.
    pub fn new(rows: u16, cols: u16) -> Result<Self, String> {
        Ok(Self {
            screen: ScreenState::new(rows, cols).map_err(error)?,
        })
    }
    /// Feed raw PTY output.
    pub fn process(&mut self, bytes: Vec<u8>) {
        self.screen.process(&bytes)
    }
    /// Change the visible grid dimensions.
    pub fn resize(&mut self, rows: u16, cols: u16) -> Result<(), String> {
        self.screen.resize(rows, cols).map_err(error)
    }
    /// Encode a compressed screen snapshot.
    pub fn snapshot(&self) -> Vec<u8> {
        self.screen.encode_snapshot()
    }
    /// Replace this grid from a validated snapshot.
    pub fn restore(&mut self, bytes: Vec<u8>) -> Result<(), String> {
        self.screen = ScreenSnapshot::decode(&bytes).map_err(error)?.into_state();
        Ok(())
    }
    /// Read visible plain text.
    pub fn contents(&self) -> String {
        self.screen.contents()
    }
    /// Copy an inclusive range of cells.
    pub fn extract_selection(&self, r1: u16, c1: u16, r2: u16, c2: u16) -> String {
        self.screen.extract_selection(r1, c1, r2, c2)
    }
    /// Return and clear the set of changed rows.
    pub fn take_dirty_rows(&mut self) -> Vec<u16> {
        let rows = self.screen.dirty_rows().iter().copied().collect();
        self.screen.clear_dirty();
        rows
    }
    /// Read size, title and cursor state as JSON.
    pub fn metadata(&self) -> Result<String, String> {
        json(
            &serde_json::json!({"size":self.screen.size(),"title":self.screen.title(),"cursor":self.screen.cursor_position(),"visible":self.screen.cursor_visible()}),
        )
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests;
