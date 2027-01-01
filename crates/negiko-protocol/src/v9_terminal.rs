//! Shared terminal session and OSC 133 command metadata.
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PtySessionKind {
    #[default]
    Shell,
    AgentNative,
    AgentExec,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShellIntegrationState {
    #[default]
    None,
    Osc133,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PtySessionInfo {
    pub session_id: Uuid,
    pub cwd: String,
    #[serde(default)]
    pub ssh_host_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub kind: PtySessionKind,
    #[serde(default)]
    pub owner_agent_session_id: Option<Uuid>,
    #[serde(default)]
    pub shell_integration: ShellIntegrationState,
    #[serde(default)]
    pub pinned: bool,
    pub created_at_ms: u64,
    #[serde(default)]
    pub exited: bool,
    #[serde(default)]
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockSource {
    #[default]
    Shell,
    AgentPty,
    AgentMirror,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandBlock {
    pub block_id: Uuid,
    pub session_id: Uuid,
    /// Zero-based OSC 133 C index, shared with the terminal grid.
    pub seq: u64,
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    pub started_at_ms: u64,
    #[serde(default)]
    pub finished_at_ms: Option<u64>,
    #[serde(default)]
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub source: BlockSource,
    #[serde(default)]
    pub agent_session_id: Option<Uuid>,
    #[serde(default)]
    pub output_bytes: u64,
}
