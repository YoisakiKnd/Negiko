//! JSON text frames. Responses echo the request ID; session events are routed
//! by session UUID. Security policy announcements originate at the node only.
use crate::{CanonicalMessage, ContentBlock, UnifiedEvent};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentDefinition {
    pub id: String,
    pub label: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecipeDefinition {
    pub id: String,
    pub label: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub run_in_pty: bool,
}

#[derive(Debug, Clone, Default, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SecurityMode {
    FullTrust,
    #[default]
    PromptHighRisk,
    LocalOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeSummary {
    pub node_id: String,
    pub display_name: String,
    pub os_info: String,
    pub online: bool,
    pub security_mode: SecurityMode,
    pub agents: Vec<String>,
    pub recipes: Vec<String>,
    pub allowed_roots: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ControlFrame {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_node_id: Option<String>,
    pub payload: ControlOp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", deny_unknown_fields)]
pub enum ControlOp {
    /// Request a snapshot of the authenticated user's paired nodes.
    #[serde(rename = "node.list")]
    NodeList,
    /// Full snapshot, sent on request and broadcast after a presence change.
    #[serde(rename = "node.presence")]
    NodePresence { nodes: Vec<NodeSummary> },
    #[serde(rename = "node.hello")]
    NodeHello {
        node_id: String,
        display_name: String,
        os_info: String,
        version: u32,
        security_mode: SecurityMode,
        agents: Vec<String>,
        recipes: Vec<String>,
        allowed_roots: Vec<String>,
    },
    #[serde(rename = "node.welcome")]
    NodeWelcome {
        node_id: String,
        version: u32,
        heartbeat_ms: u64,
    },
    #[serde(rename = "node.policy")]
    NodePolicy { security_mode: SecurityMode },
    #[serde(rename = "node.ping")]
    NodePing { timestamp_ms: i64 },
    #[serde(rename = "node.pong")]
    NodePong { timestamp_ms: i64 },

    #[serde(rename = "bot.turn_start")]
    BotTurnStart {
        thread_id: Uuid,
        provider_id: String,
        model: String,
        messages: Vec<CanonicalMessage>,
        max_output_tokens: Option<u32>,
        #[serde(default)]
        parse_think_tags: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        system_prompt: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        temperature: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reasoning_effort: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thinking_budget_tokens: Option<u32>,
    },
    #[serde(rename = "bot.turn_cancel")]
    BotTurnCancel { thread_id: Uuid },
    #[serde(rename = "bot.event")]
    BotEvent {
        thread_id: Uuid,
        event: UnifiedEvent,
    },

    #[serde(rename = "acp.spawn")]
    AcpSpawn { agent: String, cwd: String },
    #[serde(rename = "acp.spawned")]
    AcpSpawned { session_id: Uuid },
    #[serde(rename = "acp.prompt")]
    AcpPrompt {
        session_id: Uuid,
        blocks: Vec<ContentBlock>,
    },
    #[serde(rename = "acp.cancel")]
    AcpCancel { session_id: Uuid },
    #[serde(rename = "acp.event")]
    AcpEvent {
        session_id: Uuid,
        event: UnifiedEvent,
    },
    #[serde(rename = "acp.decide")]
    AcpDecide {
        session_id: Uuid,
        request_id: String,
        chosen_option_id: String,
    },
    #[serde(rename = "acp.closed")]
    AcpClosed { session_id: Uuid, reason: String },

    #[serde(rename = "pty.open")]
    PtyOpen {
        cwd: String,
        program: Option<String>,
        #[serde(default)]
        args: Vec<String>,
        rows: u16,
        cols: u16,
    },
    #[serde(rename = "pty.opened")]
    PtyOpened { session_id: Uuid },
    #[serde(rename = "pty.resize")]
    PtyResize {
        session_id: Uuid,
        rows: u16,
        cols: u16,
    },
    #[serde(rename = "pty.close")]
    PtyClose { session_id: Uuid },
    #[serde(rename = "pty.closed")]
    PtyClosed {
        session_id: Uuid,
        exit_code: Option<i32>,
    },
    #[serde(rename = "pty.snapshot_request")]
    PtySnapshotRequest { session_id: Uuid },

    #[serde(rename = "local.config_get")]
    LocalConfigGet,
    #[serde(rename = "local.config_state")]
    LocalConfigState {
        agents: Vec<AgentDefinition>,
        recipes: Vec<RecipeDefinition>,
        allowed_roots: Vec<String>,
    },
    #[serde(rename = "local.agent_upsert")]
    LocalAgentUpsert { agent: AgentDefinition },
    #[serde(rename = "local.agent_remove")]
    LocalAgentRemove { agent_id: String },
    #[serde(rename = "local.recipe_upsert")]
    LocalRecipeUpsert { recipe: RecipeDefinition },
    #[serde(rename = "local.recipe_remove")]
    LocalRecipeRemove { recipe_id: String },
    #[serde(rename = "local.open_app")]
    LocalOpenApp {
        app: String,
        target: String,
        line: Option<u32>,
        column: Option<u32>,
    },
    #[serde(rename = "local.fs_tree")]
    LocalFsTree { path: String },
    #[serde(rename = "local.fs_entries")]
    LocalFsEntries { entries: Vec<FsEntry> },
    #[serde(rename = "local.fs_read")]
    LocalFsRead {
        path: String,
        max_bytes: Option<u64>,
    },
    #[serde(rename = "local.fs_content")]
    LocalFsContent { content: String, truncated: bool },
    #[serde(rename = "local.git_status")]
    LocalGitStatus { cwd: String },
    #[serde(rename = "local.git_state")]
    LocalGitState {
        branch: Option<String>,
        changes: Vec<GitChange>,
        worktrees: Vec<String>,
    },
    #[serde(rename = "local.run_recipe")]
    LocalRunRecipe { recipe_id: String, cwd: String },
    #[serde(rename = "local.recipe_started")]
    LocalRecipeStarted {
        run_id: Uuid,
        pty_session_id: Option<Uuid>,
    },
    #[serde(rename = "local.recipe_finished")]
    LocalRecipeFinished {
        run_id: Uuid,
        exit_code: Option<i32>,
        output: String,
    },
    #[serde(rename = "ack")]
    Ack,
    #[serde(rename = "error")]
    Error { code: String, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FsEntry {
    pub name: String,
    pub is_dir: bool,
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitChange {
    pub path: String,
    pub original_path: Option<String>,
    pub index_status: char,
    pub worktree_status: char,
}

#[cfg(test)]
#[test]
fn generation_options_are_optional_and_round_trip() {
    use serde_json::json;
    let mut old = json!({"op":"bot.turn_start","thread_id":Uuid::nil(),"provider_id":"p","model":"m","messages":[],"max_output_tokens":null,"parse_think_tags":false});
    for new in [false, true] {
        if new {
            old["system_prompt"] = json!("brief");
            old["temperature"] = json!(0.7);
            old["reasoning_effort"] = json!("low");
            old["thinking_budget_tokens"] = json!(2048);
        }
        let op: ControlOp = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(op).unwrap(), old);
    }
}
