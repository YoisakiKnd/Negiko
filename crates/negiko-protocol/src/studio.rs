//! Studio history stores rendered results, never the original attachment payloads.
use crate::{AgentDriver, FileLocation, TokenUsage, ToolStatus};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StudioKind {
    Acp,
    Pty,
}

pub type StudioSessionSummary = StudioSessionRecord;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StudioSessionRecord {
    pub id: String,
    pub node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_host_id: Option<String>,
    pub cwd: String,
    pub worktree_path: Option<String>,
    pub agent_or_program: String,
    pub kind: StudioKind,
    pub driver: Option<AgentDriver>,
    pub external_session_id: Option<String>,
    pub parent_id: Option<String>,
    pub recipe_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub renamed: bool,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub closed_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub turns: Vec<SavedStudioTurn>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SavedStudioTurn {
    pub prompt: String,
    pub attachments: Vec<SavedAttachment>,
    pub thinking: String,
    pub text: String,
    pub tools: Vec<SavedTool>,
    pub diffs: Vec<SavedDiff>,
    pub permissions: Vec<SavedPermission>,
    pub usage: Option<TokenUsage>,
    pub stop_reason: Option<String>,
    pub model: Option<String>,
    pub cost_usd: Option<f64>,
    pub context_tokens: Option<u64>,
    pub context_window: Option<u64>,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedAttachment {
    pub name: String,
    pub mime_type: Option<String>,
    pub size_bytes: Option<u64>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedTool {
    pub call_id: String,
    pub name: String,
    pub title: Option<String>,
    pub status: ToolStatus,
    pub output_preview: Option<String>,
    #[serde(default)]
    pub locations: Vec<FileLocation>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedDiff {
    pub call_id: String,
    pub path: String,
    pub unified_diff: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedPermission {
    pub request_id: String,
    pub title: String,
    pub detail: Option<String>,
    pub chosen_option_id: String,
    pub decided_by: String,
}

impl StudioSessionRecord {
    pub const MAX_SUMMARY: usize = 32 * 1024;
    pub const MAX_BYTES: usize = 1024 * 1024;
    pub fn valid_id(id: &str) -> bool {
        (1..=128).contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    }

    /// Store a contiguous suffix of whole turns. Reject an oversized latest turn
    /// rather than silently replacing a good transcript with an empty one.
    pub fn into_parts(mut self) -> Result<(Self, Vec<SavedStudioTurn>), &'static str> {
        if !Self::valid_id(&self.id) {
            return Err("invalid studio session ID");
        }
        let mut turns = std::mem::take(&mut self.turns);
        fn size(value: &impl Serialize) -> Result<usize, &'static str> {
            serde_json::to_vec(value)
                .map(|v| v.len())
                .map_err(|_| "invalid session")
        }
        let mut bytes = size(&self)?;
        if bytes > Self::MAX_SUMMARY {
            return Err("studio summary too large");
        }
        bytes += 16; // turns key, brackets and separator
        let mut keep = 0;
        for turn in turns.iter().rev().take(200) {
            bytes += size(turn)? + 1;
            if bytes > Self::MAX_BYTES {
                if keep == 0 {
                    return Err("studio turn too large");
                }
                break;
            }
            keep += 1;
        }
        turns.drain(..turns.len() - keep);
        Ok((self, turns))
    }
}
