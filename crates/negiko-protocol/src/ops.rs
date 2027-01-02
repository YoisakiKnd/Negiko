//! Stage 2 wire models for Git worktrees, web tools, MCP servers,
//! sub-agent orchestration reports, and account quota telemetry.
use crate::TokenUsage;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WaitCondition {
    Selector(String),
    Text(String),
    DelayMs(u64),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum BrowserStep {
    Navigate {
        url: String,
    },
    Click {
        target_ref: String,
        #[serde(default)]
        double: bool,
    },
    Hover {
        target_ref: String,
    },
    Fill {
        target_ref: String,
        value: String,
    },
    Type {
        target_ref: String,
        text: String,
    },
    Press {
        key: String,
    },
    Select {
        target_ref: String,
        value: String,
    },
    Scroll {
        #[serde(default)]
        target_ref: Option<String>,
        delta_y: i32,
    },
    Wait {
        condition: WaitCondition,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BrowserGate {
    HumanVerificationRequired {
        reason: String,
        url: String,
    },
    ApprovalRequired {
        target_ref: String,
        label: String,
        reason: String,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrowserOutput {
    pub text: String,
    pub delta: bool,
    pub raw_tokens: u64,
    pub emitted_tokens: u64,
    pub completed_steps: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate: Option<BrowserGate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webp_base64: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SftpDirection {
    Upload,
    Download,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SftpTransferStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SftpTransfer {
    pub transfer_id: Uuid,
    pub ssh_host_id: String,
    pub direction: SftpDirection,
    pub local_path: String,
    pub remote_path: String,
    pub status: SftpTransferStatus,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
    pub resumed_from: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct TokenSavingsSnapshot {
    pub raw_tool_tokens: u64,
    pub compressed_tool_tokens: u64,
    pub saved_tool_tokens: u64,
    pub dedup_hits: u32,
    pub lazy_schema_saved_tokens: u64,
    pub provider_cache_read_tokens: u64,
    pub provider_cache_write_tokens: u64,
    pub provider_uncached_input_tokens: u64,
    #[serde(default)]
    pub by_source: Vec<crate::TokenSavingsBySource>,
    #[serde(default)]
    pub recent: Vec<crate::TokenSavingsEvent>,
}
impl TokenSavingsSnapshot {
    pub fn cache_hit_ratio_bps(&self) -> u64 {
        let hits = self.provider_cache_read_tokens as u128;
        let total = hits
            + self.provider_cache_write_tokens as u128
            + self.provider_uncached_input_tokens as u128;
        (hits * 10_000 / total.max(1)) as u64
    }
    /// Estimated tokens not sent; cache reads still incur provider costs.
    pub fn total_saved_tokens(&self) -> u64 {
        self.saved_tool_tokens
            .saturating_add(self.lazy_schema_saved_tokens)
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: Option<String>,
    pub head: String,
    pub is_main: bool,
    pub is_managed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GitSyncAction {
    Fetch,
    Pull,
    Push,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitCommitEntry {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub relative_time: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GitStashAction {
    List,
    Push {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    Pop {
        index: u32,
    },
    Drop {
        index: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitStashEntry {
    pub index: u32,
    pub message: String,
    pub relative_time: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebSearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum McpTransport {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: BTreeMap<String, String>,
    },
    Http {
        url: String,
        #[serde(default)]
        headers: BTreeMap<String, String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpServerDefinition {
    pub id: String,
    pub label: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub transport: McpTransport,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CliAccountKind {
    IsolatedHome,
    ApiKey,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CliAccountProfile {
    pub id: String,
    pub cli_id: String,
    pub label: String,
    pub kind: CliAccountKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default)]
    pub has_api_key: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_masked: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra_env: BTreeMap<String, String>,
    #[serde(default)]
    pub logged_in: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_summary: Option<String>,
    #[serde(default)]
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CliDefaultAccountStatus {
    pub cli_id: String,
    pub logged_in: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_profile_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CliQuotaWindow {
    pub id: String,
    pub label: String,
    pub window_minutes: u32,
    pub remaining_percent: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CliQuotaEntry {
    pub cli_id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_summary: Option<String>,
    #[serde(default)]
    pub windows: Vec<CliQuotaWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpToolSpec {
    pub server_id: String,
    pub name: String,
    pub description: Option<String>,
    pub input_schema: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubagentReport {
    pub child_session_id: Uuid,
    pub parent_session_id: Option<String>,
    pub agent: String,
    pub cwd: String,
    pub worktree_path: Option<String>,
    pub branch: Option<String>,
    pub status: String,
    pub summary_text: String,
    pub changed_files: Vec<String>,
    pub usage: Option<TokenUsage>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AccountUsage {
    pub daily_used_tokens: u64,
    pub daily_token_quota: Option<u64>,
    pub remaining_percent: Option<f64>,
    pub online_nodes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostProfile {
    pub id: String,
    pub label: String,
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jump_host: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub local_forwards: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remote_forwards: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sftp_command_override: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monitor_command_override: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProcessMetric {
    pub pid: u32,
    pub name: String,
    pub cpu_percent: f32,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MonitorData {
    pub cpu_percent: f32,
    pub cores: u32,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub disk_used_bytes: u64,
    pub disk_total_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_mount: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub net_down_bps: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub net_up_bps: Option<u64>,
    #[serde(default)]
    pub top_processes: Vec<ProcessMetric>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u32>,
    pub sampled_at_ms: i64,
}
