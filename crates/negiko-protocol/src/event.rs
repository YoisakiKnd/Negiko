use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// The optional provider response fields share one Rust slot so non-LLM
/// producers can still construct TurnCompleted with response_id: None.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnCompletion {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttft_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_model: Option<String>,
}

impl From<String> for TurnCompletion {
    fn from(id: String) -> Self {
        Self {
            response_id: Some(id),
            ..Self::default()
        }
    }
}

impl From<&str> for TurnCompletion {
    fn from(id: &str) -> Self {
        id.to_owned().into()
    }
}

fn completion<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<TurnCompletion>, D::Error> {
    let value = TurnCompletion::deserialize(d)?;
    Ok((value != TurnCompletion::default()).then_some(value))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UnifiedEvent {
    SessionState {
        state: Box<crate::CliSessionState>,
    },
    PlanUpdated {
        entries: Vec<crate::PlanItem>,
    },
    TurnStarted {
        turn_id: Uuid,
        provider_or_agent: String,
    },
    ThinkingDelta {
        text: String,
        signature_delta: Option<String>,
    },
    TextDelta {
        text: String,
    },
    ToolCallStarted {
        call_id: String,
        name: String,
        title: Option<String>,
    },
    ToolCallArgsDelta {
        call_id: String,
        args_chunk: String,
    },
    ToolCallStatus {
        call_id: String,
        status: ToolStatus,
        output_preview: Option<String>,
        locations: Vec<FileLocation>,
    },
    DiffGenerated {
        call_id: String,
        path: String,
        unified_diff: String,
    },
    PermissionRequired {
        request_id: String,
        session_id: Uuid,
        title: String,
        detail: String,
        options: Vec<PermissionOption>,
    },
    PermissionResolved {
        request_id: String,
        chosen_option_id: String,
        decided_by: String,
    },
    TurnCompleted {
        #[serde(flatten, deserialize_with = "completion")]
        response_id: Option<TurnCompletion>,
        usage: Option<TokenUsage>,
        stop_reason: String,
    },
    Error {
        code: String,
        message: String,
    },
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Pending,
    Running,
    Completed,
    Failed,
    Rejected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileLocation {
    pub path: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind {
    AllowOnce,
    AllowSession,
    Deny,
}

/// Keep the opaque ACP option ID; the display label is not a decision token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionOption {
    pub id: String,
    pub label: String,
    pub kind: PermissionKind,
}

#[derive(Debug, Default, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct TokenUsage {
    #[serde(default)]
    pub saved_input_tokens: u64,
    /// Provider-reported input/output counts (cache accounting varies by API).
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_input_tokens: u64,
    pub cache_creation_input_tokens: u64,
    pub reasoning_tokens: u64,
}
