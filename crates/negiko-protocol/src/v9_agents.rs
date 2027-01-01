//! Common agent session state across structured and native PTY drivers.
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AgentDriverMode {
    #[default]
    Structured,
    NativePty,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AgentRunState {
    #[default]
    Starting,
    Working,
    WaitingApproval,
    Idle,
    Done,
    Error,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AgentStateSource {
    #[default]
    Structured,
    Hook,
    Osc,
    Screen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct AgentStateInfo {
    pub agent_session_id: Uuid,
    #[serde(default)]
    pub pty_session_id: Option<Uuid>,
    pub agent: String,
    pub cwd: String,
    #[serde(default)]
    pub driver: AgentDriverMode,
    pub state: AgentRunState,
    #[serde(default)]
    pub source: AgentStateSource,
    #[serde(default)]
    pub prompt_excerpt: Option<String>,
    #[serde(default)]
    pub last_reply_excerpt: Option<String>,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct NativeAgentInfo {
    pub id: String,
    pub label: String,
    pub available: bool,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub default_mode: AgentDriverMode,
}
