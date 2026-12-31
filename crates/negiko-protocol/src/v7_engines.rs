//! Configuration and telemetry shared by the local engines and their clients.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrowserDriverMode {
    ExtensionRelay,
    #[default]
    IsolatedCdp,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct BrowserEngineConfig {
    pub driver: BrowserDriverMode,
    pub chrome_path: Option<String>,
    pub headless: bool,
    pub viewport_w: u32,
    pub viewport_h: u32,
    pub allowed_local_ports: Vec<u16>,
    pub require_high_risk_approval: bool,
    pub webp_quality: u8,
}
impl Default for BrowserEngineConfig {
    fn default() -> Self {
        Self {
            driver: BrowserDriverMode::IsolatedCdp,
            chrome_path: None,
            headless: true,
            viewport_w: 1280,
            viewport_h: 800,
            allowed_local_ports: vec![],
            require_high_risk_approval: true,
            webp_quality: 65,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrowserRelayStatus {
    pub connected: bool,
    pub browser_name: Option<String>,
    pub extension_version: Option<String>,
    pub extension_dir: String,
    pub relay_port: u16,
    pub attached_tabs: u32,
    pub auth_token_preview: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ComputerEngineConfig {
    pub ask_before_new_app: bool,
    pub strict_high_risk: bool,
    pub action_logging: bool,
}
impl Default for ComputerEngineConfig {
    fn default() -> Self {
        Self {
            ask_before_new_app: true,
            strict_high_risk: true,
            action_logging: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovedAppEntry {
    pub bundle_id: String,
    pub app_name: String,
    pub approved_at_ms: i64,
    pub last_used_at_ms: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComputerActionLogEntry {
    pub timestamp_ms: i64,
    pub bundle_id: String,
    pub window_title: String,
    pub action_summary: String,
    pub outcome: String,
    pub saved_tokens: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenSavingsBySource {
    pub source: String,
    pub calls: u64,
    pub raw_tokens: u64,
    pub compressed_tokens: u64,
    pub saved_tokens: u64,
    pub avg_time_us: u64,
}
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenSavingsEvent {
    pub timestamp_ms: i64,
    pub source: String,
    pub raw_tokens: u64,
    pub compressed_tokens: u64,
    pub saved_tokens: u64,
    pub duration_us: u64,
    pub dedup_hit: bool,
}
