//! Mobile and web clients share the desktop wire, crypto and terminal core without a Node.
use negiko_protocol::{self as wire, BinaryFrame, ControlFrame, FrameKind};
mod mobile_crypto;
mod terminal;
#[cfg(target_arch = "wasm32")]
mod web;
use nsh_core::prelude::*;
use serde::Serialize;
use terminal::{GpuTerminal, TerminalBuffer};
use uuid::Uuid;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
mod host;

#[native_module("negiko-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<Protocol>()
        .module::<mobile_crypto::MobileCrypto>()
        .class::<TurnAggregator>()
        .class::<TerminalBuffer>()
        .register::<GpuTerminal>();
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    registry.class::<host::EmbeddedNode>();
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(error)
}

#[module]
/// Wire validation and dispatch helpers shared by all targets.
pub struct Protocol;
#[module]
impl Protocol {
    /// Whether this host can embed the local Node.
    pub fn is_native_host() -> bool {
        cfg!(any(
            target_os = "macos",
            target_os = "linux",
            target_os = "windows"
        ))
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

#[cfg(all(
    test,
    any(target_os = "macos", target_os = "linux", target_os = "windows")
))]
mod tests;

#[test]
fn manifest_grants_hub_api_and_mobile_websockets() {
    use nsh_core::access::{Access, Capabilities};
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../../../nsh.json")).unwrap();
    let access = Access {
        declared: Capabilities::from_json(&manifest["capabilities"]).unwrap(),
        granted: None,
    };
    assert!(access.allows_http("POST", "http://192.168.1.42:8080/api/v1/pair"));
    assert!(access.allows_http("GET", "https://hub.example.org/api/v1/nodes"));
    assert!(access.allows_websocket("ws://192.168.1.42:8080/ws/mobile"));
    assert!(access.allows_websocket("wss://hub.example.org/ws/mobile"));
    assert!(!access.allows_websocket("wss://hub.example.org/unrelated"));
}
