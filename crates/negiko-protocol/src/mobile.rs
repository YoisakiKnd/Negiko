//! Mobile gateway, paired public identities and pending pocket approvals.
use crate::PermissionOption;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct MobileGatewayConfig {
    pub lan_enabled: bool,
    pub bind_port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub static_web_dir: Option<String>,
}

impl Default for MobileGatewayConfig {
    fn default() -> Self {
        Self {
            lan_enabled: false,
            bind_port: 18420,
            static_web_dir: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairedMobileDevice {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub ed25519_pubkey_b64: String,
    pub x25519_pubkey_b64: String,
    pub can_approve_high_risk: bool,
    pub paired_at_ms: i64,
    pub last_seen_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingApprovalSummary {
    pub kind: String,
    pub session_id: String,
    pub request_id: String,
    pub title: String,
    pub detail: String,
    pub options: Vec<PermissionOption>,
    pub created_at_ms: i64,
}
