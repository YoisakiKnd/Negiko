//! Studio missions, remote daemon bootstrap and picked DOM elements.
use serde::{Deserialize, Serialize};
use uuid::Uuid;

fn default_true() -> bool {
    true
}
fn default_max_parallel() -> u32 {
    3
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MissionTaskStatus {
    #[default]
    Pending,
    Ready,
    Running,
    Verifying,
    Review,
    Merged,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MissionStatus {
    #[default]
    Draft,
    Running,
    Paused,
    Completed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MissionTask {
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub agent: String,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub status: MissionTaskStatus,
    #[serde(default = "default_true")]
    pub isolate_worktree: bool,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub session_id: Option<Uuid>,
    #[serde(default)]
    pub verify_command: Option<String>,
    #[serde(default)]
    pub verify_passed: Option<bool>,
    #[serde(default)]
    pub verify_output: String,
    #[serde(default)]
    pub summary_text: String,
    #[serde(default)]
    pub changed_files: Vec<String>,
    #[serde(default)]
    pub diff_additions: u32,
    #[serde(default)]
    pub diff_deletions: u32,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MissionBoard {
    pub id: String,
    pub title: String,
    pub goal: String,
    pub workspace_dir: String,
    #[serde(default)]
    pub base_branch: Option<String>,
    #[serde(default = "default_max_parallel")]
    pub max_parallel: u32,
    #[serde(default)]
    pub status: MissionStatus,
    #[serde(default)]
    pub tasks: Vec<MissionTask>,
    #[serde(default)]
    pub created_at_ms: u64,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshDaemonStatus {
    pub ssh_host_id: String,
    pub os: String,
    pub arch: String,
    pub negikod_installed: bool,
    #[serde(default)]
    pub negikod_path: Option<String>,
    #[serde(default)]
    pub negikod_version: Option<String>,
    pub daemon_running: bool,
    #[serde(default)]
    pub hub_connected: bool,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreviewFileMatch {
    pub path: String,
    pub line: u32,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PickedElementContext {
    pub tag: String,
    #[serde(default)]
    pub element_id: Option<String>,
    #[serde(default)]
    pub classes: Vec<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub dom_path: String,
    #[serde(default)]
    pub rect: Option<crate::ComputerRect>,
    #[serde(default)]
    pub matched_files: Vec<PreviewFileMatch>,
    pub prompt_snippet: String,
}
