//! The shared wire/terminal core builds for the browser without a Node or Tokio.
use negiko_protocol::{self as wire, BinaryFrame, ControlFrame, FrameKind};
mod terminal;
#[cfg(target_arch = "wasm32")]
mod web;
use nsh_core::prelude::*;
use serde::Serialize;
use terminal::{GpuTerminal, TerminalBuffer};
use uuid::Uuid;

#[cfg(not(target_arch = "wasm32"))]
mod host;

#[native_module("negiko-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<Protocol>()
        .class::<TurnAggregator>()
        .class::<TerminalBuffer>()
        .register::<GpuTerminal>();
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

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests;
