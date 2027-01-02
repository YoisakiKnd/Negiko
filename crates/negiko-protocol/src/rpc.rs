//! JSON text frames. Responses echo the request ID; session events are routed
//! by session UUID. Security policy announcements originate at the node only.
use crate::{
    AgentDriver, AgentStateInfo, CanonicalMessage, CommandBlock, ContentBlock, GitCommitEntry,
    GitStashAction, GitStashEntry, GitSyncAction, McpServerDefinition, McpToolSpec, MissionBoard,
    MonitorData, NativeAgentInfo, PickedElementContext, PromptDelivery, PtySessionInfo,
    SshDaemonStatus, SshHostProfile, StudioSessionRecord, SubagentReport, UnifiedEvent,
    WebSearchResult, WorktreeInfo,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;
fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    value == &T::default()
}
fn default_true() -> bool {
    true
}
fn is_true(value: &bool) -> bool {
    *value
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentDefinition {
    #[serde(default)]
    pub driver: AgentDriver,
    pub id: String,
    pub label: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tui_command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tui_args: Vec<String>,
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
    #[serde(default, skip_serializing_if = "is_default")]
    pub is_cloud_workspace: bool,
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
    #[serde(rename = "mobile.status")]
    MobileStatus,
    #[serde(rename = "mobile.state")]
    MobileState {
        config: crate::MobileGatewayConfig,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        listening_addr: Option<String>,
        lan_urls: Vec<String>,
        node_ed25519_pubkey_b64: String,
        node_x25519_pubkey_b64: String,
        devices: Vec<crate::PairedMobileDevice>,
    },
    #[serde(rename = "mobile.config_set")]
    MobileConfigSet {
        lan_enabled: bool,
        #[serde(default)]
        bind_port: Option<u16>,
        #[serde(default)]
        static_web_dir: Option<String>,
    },
    #[serde(rename = "mobile.pair_create")]
    MobilePairCreate,
    #[serde(rename = "mobile.pair_ticket")]
    MobilePairTicket {
        ticket_id: String,
        pin: String,
        pairing_uri: String,
        qr_svg: String,
        lan_urls: Vec<String>,
        node_ed25519_pubkey_b64: String,
        node_x25519_pubkey_b64: String,
        expires_at_ms: i64,
    },
    #[serde(rename = "mobile.pair_claim")]
    MobilePairClaim {
        ticket_id: String,
        pin: String,
        device_name: String,
        platform: String,
        ed25519_pubkey_b64: String,
        x25519_pubkey_b64: String,
    },
    #[serde(rename = "mobile.hub_enroll")]
    MobileHubEnroll {
        device_name: String,
        platform: String,
        ed25519_pubkey_b64: String,
        x25519_pubkey_b64: String,
    },
    #[serde(rename = "mobile.pair_claimed")]
    MobilePairClaimed {
        device_id: String,
        session_token: String,
        node_display_name: String,
        node_ed25519_pubkey_b64: String,
        node_x25519_pubkey_b64: String,
    },
    #[serde(rename = "mobile.device_update")]
    MobileDeviceUpdate {
        device_id: String,
        can_approve_high_risk: bool,
    },
    #[serde(rename = "mobile.device_revoke")]
    MobileDeviceRevoke { device_id: String },
    #[serde(rename = "mobile.pending_approvals")]
    MobilePendingApprovals,
    #[serde(rename = "mobile.approvals_state")]
    MobileApprovalsState {
        items: Vec<crate::PendingApprovalSummary>,
    },
    #[serde(rename = "mobile.decide")]
    MobileDecide {
        device_id: String,
        kind: String,
        session_id: String,
        request_id: String,
        choice: String,
        timestamp_ms: i64,
        signature_b64: String,
    },
    #[serde(rename = "token.savings_reset")]
    TokenSavingsReset,
    #[serde(rename = "token.preview_compress")]
    TokenPreviewCompress {
        kind: String,
        target: String,
        content: String,
        #[serde(default)]
        budget_tokens: Option<u32>,
    },
    #[serde(rename = "token.preview_compressed")]
    TokenPreviewCompressed {
        compressed: String,
        raw_tokens: u64,
        compressed_tokens: u64,
        saved_tokens: u64,
        duration_us: u64,
    },
    #[serde(rename = "browser.config_get")]
    BrowserConfigGet,
    #[serde(rename = "browser.config_set")]
    BrowserConfigSet { config: crate::BrowserEngineConfig },
    #[serde(rename = "browser.config_state")]
    BrowserConfigState {
        config: crate::BrowserEngineConfig,
        relay: crate::BrowserRelayStatus,
    },
    #[serde(rename = "browser.relay_export")]
    BrowserRelayExport,
    #[serde(rename = "browser.relay_token")]
    BrowserRelayToken,
    #[serde(rename = "browser.relay_rotate_token")]
    BrowserRelayRotateToken,
    #[serde(rename = "browser.relay_token_value")]
    BrowserRelayTokenValue { token: String },
    #[serde(rename = "browser.relay_launch")]
    BrowserRelayLaunch,
    #[serde(rename = "computer.config_get")]
    ComputerConfigGet,
    #[serde(rename = "computer.config_set")]
    ComputerConfigSet { config: crate::ComputerEngineConfig },
    #[serde(rename = "computer.config_state")]
    ComputerConfigState {
        config: crate::ComputerEngineConfig,
        approvals: Vec<crate::ApprovedAppEntry>,
    },
    #[serde(rename = "computer.approval_grant")]
    ComputerApprovalGrant { bundle_id: String, app_name: String },
    #[serde(rename = "computer.approval_revoke")]
    ComputerApprovalRevoke { bundle_id: String },
    #[serde(rename = "computer.action_log_query")]
    ComputerActionLogQuery,
    #[serde(rename = "computer.action_log")]
    ComputerActionLog {
        entries: Vec<crate::ComputerActionLogEntry>,
    },
    #[serde(rename = "computer.open_privacy")]
    ComputerOpenPrivacy { pane: String },
    #[serde(rename = "computer.capture_window_quick")]
    ComputerCaptureWindowQuick { pid: u32, window_id: u32 },
    #[serde(rename = "computer.window_captured")]
    ComputerWindowCaptured {
        pid: u32,
        window_id: u32,
        title: String,
        app_name: String,
        width: u32,
        height: u32,
        png_base64: String,
    },
    #[serde(rename = "settings.get")]
    SettingsGet,
    #[serde(rename = "settings.patch")]
    SettingsPatch { patch: serde_json::Value },
    #[serde(rename = "settings.state")]
    SettingsState { settings: serde_json::Value },
    #[serde(rename = "skills.list")]
    SkillsList {
        #[serde(default)]
        workspace: Option<String>,
    },
    #[serde(rename = "skills.entries")]
    SkillsEntries {
        skills: Vec<crate::SkillEntry>,
        personal_dir: String,
    },
    #[serde(rename = "skills.read")]
    SkillsRead {
        id: String,
        #[serde(default)]
        workspace: Option<String>,
    },
    #[serde(rename = "skills.content")]
    SkillsContent {
        id: String,
        content: String,
        path: String,
    },
    #[serde(rename = "skills.toggle")]
    SkillsToggle { id: String, enabled: bool },
    #[serde(rename = "skills.upsert")]
    SkillsUpsert {
        name: String,
        description: String,
        body: String,
    },
    #[serde(rename = "skills.delete")]
    SkillsDelete { name: String },
    #[serde(rename = "prompts.list")]
    PromptsList,
    #[serde(rename = "prompts.entries")]
    PromptsEntries {
        templates: Vec<crate::PromptTemplate>,
    },
    #[serde(rename = "prompts.upsert")]
    PromptsUpsert { template: crate::PromptTemplate },
    #[serde(rename = "prompts.delete")]
    PromptsDelete { id: String },
    #[serde(rename = "memory.list")]
    MemoryList {
        #[serde(default)]
        query: Option<String>,
        #[serde(default)]
        workspace: Option<String>,
        #[serde(default)]
        limit: Option<u32>,
    },
    #[serde(rename = "memory.entries")]
    MemoryEntries {
        items: Vec<crate::MemoryItem>,
        total: u32,
    },
    #[serde(rename = "memory.upsert")]
    MemoryUpsert {
        #[serde(default)]
        id: Option<String>,
        content: String,
        #[serde(default)]
        workspace: Option<String>,
        #[serde(default)]
        tags: Vec<String>,
    },
    #[serde(rename = "memory.delete")]
    MemoryDelete { id: String },
    #[serde(rename = "memory.clear")]
    MemoryClear,
    #[serde(rename = "bot.memory_tool_call")]
    BotMemoryToolCall {
        thread_id: Uuid,
        name: String,
        arguments: serde_json::Value,
    },
    #[serde(rename = "memory.tool_output")]
    MemoryToolOutput { content: String, is_error: bool },
    #[serde(rename = "search.global")]
    SearchGlobal {
        query: String,
        #[serde(default)]
        limit: Option<u32>,
    },
    #[serde(rename = "search.results")]
    SearchResults { hits: Vec<crate::GlobalSearchHit> },
    #[serde(rename = "secrets.list")]
    SecretsList,
    #[serde(rename = "secrets.entries")]
    SecretsEntries { secrets: Vec<crate::SecretMeta> },
    #[serde(rename = "secrets.set")]
    SecretsSet { name: String, value: String },
    #[serde(rename = "secrets.delete")]
    SecretsDelete { name: String },
    #[serde(rename = "cron.list")]
    CronList,
    #[serde(rename = "cron.entries")]
    CronEntries { jobs: Vec<crate::CronJobEntry> },
    #[serde(rename = "cron.upsert")]
    CronUpsert { job: crate::CronJobEntry },
    #[serde(rename = "cron.delete")]
    CronDelete { id: String },
    #[serde(rename = "cron.run_now")]
    CronRunNow { id: String },
    #[serde(rename = "probe.cli_agent")]
    ProbeCliAgent { agent_id: String },
    #[serde(rename = "probe.ssh_host")]
    ProbeSshHost { ssh_host_id: String },
    #[serde(rename = "probe.web_search")]
    ProbeWebSearch {
        engine: String,
        query: String,
        #[serde(default)]
        endpoint: Option<String>,
        #[serde(default)]
        secret_name: Option<String>,
    },
    #[serde(rename = "probe.result")]
    ProbeResult {
        ok: bool,
        latency_ms: u64,
        summary: String,
        details: Vec<String>,
    },
    #[serde(rename = "probe.active_ports")]
    ProbeActivePorts,
    #[serde(rename = "probe.ports")]
    ProbePorts { ports: Vec<crate::ActivePortInfo> },
    #[serde(rename = "computer.doctor")]
    ComputerDoctor,
    #[serde(rename = "computer.list_apps")]
    ComputerListApps,
    #[serde(rename = "computer.launch_app")]
    ComputerLaunchApp { bundle_id: String },
    #[serde(rename = "computer.snapshot")]
    ComputerSnapshot {
        pid: u32,
        window_id: u32,
        #[serde(default)]
        full: bool,
    },
    #[serde(rename = "computer.act")]
    ComputerAct {
        session_id: Uuid,
        step: crate::ComputerStep,
        #[serde(default)]
        full: bool,
    },
    #[serde(rename = "computer.batch")]
    ComputerBatch {
        session_id: Uuid,
        steps: Vec<crate::ComputerStep>,
        #[serde(default)]
        full: bool,
    },
    #[serde(rename = "computer.screenshot")]
    ComputerScreenshot {
        session_id: Uuid,
        #[serde(default)]
        target_ref: Option<String>,
        #[serde(default)]
        roi: Option<crate::ComputerRect>,
    },
    #[serde(rename = "computer.decide")]
    ComputerDecide {
        session_id: Uuid,
        request_id: Uuid,
        allow: bool,
    },
    #[serde(rename = "computer.close")]
    ComputerClose { session_id: Uuid },
    #[serde(rename = "computer.output")]
    ComputerOutput {
        session_id: Option<Uuid>,
        output: Box<crate::ComputerReport>,
    },
    #[serde(rename = "bot.computer_tool_call")]
    BotComputerToolCall {
        thread_id: Uuid,
        name: String,
        arguments: serde_json::Value,
    },
    #[serde(rename = "browser.open")]
    BrowserOpen {
        url: String,
        #[serde(default = "default_true")]
        headless: bool,
        #[serde(default)]
        allow_private_network: bool,
    },
    #[serde(rename = "browser.snapshot")]
    BrowserSnapshot {
        session_id: Uuid,
        #[serde(default)]
        full: bool,
    },
    #[serde(rename = "browser.act")]
    BrowserAct {
        session_id: Uuid,
        step: crate::BrowserStep,
        #[serde(default)]
        full: bool,
    },
    #[serde(rename = "browser.batch")]
    BrowserBatch {
        session_id: Uuid,
        steps: Vec<crate::BrowserStep>,
        #[serde(default)]
        full: bool,
    },
    #[serde(rename = "browser.screenshot")]
    BrowserScreenshot {
        session_id: Uuid,
        #[serde(default)]
        target_ref: Option<String>,
        #[serde(default)]
        full_page: bool,
    },
    #[serde(rename = "browser.close")]
    BrowserClose { session_id: Uuid },
    #[serde(rename = "browser.session_output")]
    BrowserSessionOutput {
        session_id: Uuid,
        output: crate::BrowserOutput,
    },
    /// Local operator only; never a model tool or a Hub request.
    #[serde(rename = "browser.decide")]
    BrowserDecide {
        session_id: Uuid,
        request_id: Uuid,
        allow: bool,
    },
    #[serde(rename = "bot.browser_tool_call")]
    BotBrowserToolCall {
        thread_id: Uuid,
        name: String,
        arguments: serde_json::Value,
    },
    #[serde(rename = "token.savings_query")]
    TokenSavingsQuery,
    #[serde(rename = "token.session_savings_query")]
    SessionTokenSavingsQuery { session_id: Uuid },
    #[serde(rename = "token.savings_state")]
    TokenSavingsState {
        snapshot: crate::TokenSavingsSnapshot,
    },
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

    #[serde(rename = "rooms.list")]
    RoomsList,
    #[serde(rename = "rooms.upsert")]
    RoomsUpsert { room: crate::BotRoomRecord },
    #[serde(rename = "rooms.delete")]
    RoomsDelete { id: String },
    #[serde(rename = "rooms.entries")]
    RoomsEntries { rooms: Vec<crate::BotRoomRecord> },
    #[serde(rename = "ai.assist")]
    AiAssist {
        kind: String,
        provider_id: String,
        model: String,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        input: String,
        #[serde(default)]
        condition: Option<String>,
    },
    #[serde(rename = "ai.assist_result")]
    AiAssistResult {
        text: String,
        #[serde(default)]
        achieved: Option<bool>,
        #[serde(default)]
        next_nudge: Option<String>,
        #[serde(default)]
        ttft_ms: Option<u64>,
        #[serde(default)]
        duration_ms: Option<u64>,
        #[serde(default)]
        usage: Option<crate::TokenUsage>,
    },
    #[serde(rename = "bot.turn_start")]
    BotTurnStart {
        thread_id: Uuid,
        provider_id: String,
        #[serde(flatten)]
        model: crate::TurnModel,
        messages: Vec<CanonicalMessage>,
        max_output_tokens: Option<u32>,
        #[serde(default)]
        parse_think_tags: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        tools: Vec<ToolSpec>,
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
    AcpSpawn {
        agent: String,
        cwd: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resume_session: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ssh_host_id: Option<String>,
    },
    #[serde(rename = "acp.spawned")]
    AcpSpawned {
        session_id: Uuid,
        #[serde(default, skip_serializing_if = "is_default")]
        driver: AgentDriver,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        external_session_id: Option<String>,
    },
    #[serde(rename = "acp.prompt")]
    AcpPrompt {
        session_id: Uuid,
        blocks: Vec<ContentBlock>,
        #[serde(default, skip_serializing_if = "is_default")]
        delivery: PromptDelivery,
    },
    #[serde(rename = "acp.set_mode")]
    AcpSetMode { session_id: Uuid, mode_id: String },
    #[serde(rename = "acp.set_model")]
    AcpSetModel {
        session_id: Uuid,
        model_id: String,
        provider: Option<String>,
    },
    #[serde(rename = "acp.set_thinking")]
    AcpSetThinking { session_id: Uuid, level: String },
    #[serde(rename = "acp.set_config")]
    AcpSetConfig {
        session_id: Uuid,
        option_id: String,
        value_id: String,
    },
    #[serde(rename = "acp.compact")]
    AcpCompact {
        session_id: Uuid,
        instructions: Option<String>,
    },
    #[serde(rename = "acp.cancel")]
    AcpCancel { session_id: Uuid },
    #[serde(rename = "acp.close")]
    AcpClose { session_id: Uuid },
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ssh_host_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shell_integration: Option<bool>,
        #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
        env: std::collections::BTreeMap<String, String>,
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
    #[serde(rename = "pty.foreground_query")]
    PtyForegroundQuery { session_id: Uuid },
    #[serde(rename = "pty.foreground_state")]
    PtyForegroundState {
        session_id: Uuid,
        foreground_program: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        live_cwd: Option<String>,
    },
    #[serde(rename = "pty.list")]
    PtyList,
    #[serde(rename = "pty.entries")]
    PtyEntries { sessions: Vec<PtySessionInfo> },
    #[serde(rename = "pty.session_updated")]
    PtySessionUpdated { session: PtySessionInfo },
    #[serde(rename = "pty.set_meta")]
    PtySetMeta {
        session_id: Uuid,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        pinned: Option<bool>,
    },
    #[serde(rename = "pty.blocks")]
    PtyBlocks {
        session_id: Uuid,
        blocks: Vec<CommandBlock>,
    },
    #[serde(rename = "pty.block_query")]
    PtyBlockQuery {
        session_id: Uuid,
        block_id: Uuid,
        #[serde(default)]
        max_bytes: Option<u64>,
    },
    #[serde(rename = "pty.block_output")]
    PtyBlockOutput {
        block: CommandBlock,
        output: String,
        truncated: bool,
    },
    #[serde(rename = "pty.paste")]
    PtyPaste { session_id: Uuid, text: String },

    #[serde(rename = "ssh.host_list")]
    SshHostList,
    #[serde(rename = "ssh.host_entries")]
    SshHostEntries {
        configured: Vec<SshHostProfile>,
        discovered: Vec<SshHostProfile>,
    },
    #[serde(rename = "ssh.host_upsert")]
    SshHostUpsert { host: SshHostProfile },
    #[serde(rename = "ssh.host_remove")]
    SshHostRemove { host_id: String },

    #[serde(rename = "ssh.auth_prompt")]
    SshAuthPrompt {
        prompt_id: Uuid,
        host_id: String,
        prompt: String,
        echo: bool,
    },
    #[serde(rename = "ssh.auth_reply")]
    SshAuthReply {
        prompt_id: Uuid,
        secret: Option<String>,
    },
    #[serde(rename = "sftp.scan_scope")]
    SftpScanScope { ssh_host_id: String, path: String },
    #[serde(rename = "sftp.scope_preview")]
    SftpScopePreview {
        files: u32,
        dirs: u32,
        total_bytes: u64,
        skipped_symlinks: u32,
        truncated: bool,
    },
    #[serde(rename = "sftp.remove_tree")]
    SftpRemoveTree { ssh_host_id: String, path: String },
    #[serde(rename = "sftp.transfer_enqueue")]
    SftpTransferEnqueue {
        ssh_host_id: String,
        direction: crate::SftpDirection,
        local_path: String,
        remote_path: String,
        #[serde(default)]
        resume: bool,
        #[serde(default)]
        overwrite: bool,
    },
    #[serde(rename = "sftp.transfer_queued")]
    SftpTransferQueued { transfer: crate::SftpTransfer },
    #[serde(rename = "sftp.transfer_updated")]
    SftpTransferUpdated { transfer: crate::SftpTransfer },
    #[serde(rename = "sftp.transfer_cancel")]
    SftpTransferCancel { transfer_id: Uuid },
    #[serde(rename = "sftp.queue_query")]
    SftpQueueQuery,
    #[serde(rename = "sftp.queue_state")]
    SftpQueueState { transfers: Vec<crate::SftpTransfer> },
    #[serde(rename = "sftp.list_dir")]
    SftpListDir { ssh_host_id: String, path: String },
    #[serde(rename = "sftp.entries")]
    SftpEntries { path: String, entries: Vec<FsEntry> },
    #[serde(rename = "sftp.read_file")]
    SftpReadFile {
        ssh_host_id: String,
        path: String,
        #[serde(default)]
        max_bytes: Option<u64>,
    },
    #[serde(rename = "sftp.write_file")]
    SftpWriteFile {
        ssh_host_id: String,
        path: String,
        content: String,
    },
    #[serde(rename = "sftp.mkdir")]
    SftpMkdir { ssh_host_id: String, path: String },
    #[serde(rename = "sftp.rename")]
    SftpRename {
        ssh_host_id: String,
        from_path: String,
        to_path: String,
    },
    #[serde(rename = "sftp.remove")]
    SftpRemove { ssh_host_id: String, path: String },
    #[serde(rename = "sftp.diff")]
    SftpDiff {
        ssh_host_id: String,
        path: String,
        content: String,
    },
    #[serde(rename = "ssh.git_status")]
    SshGitStatus { ssh_host_id: String, cwd: String },
    #[serde(rename = "ssh.git_diff")]
    SshGitDiff {
        ssh_host_id: String,
        cwd: String,
        #[serde(default)]
        path: Option<String>,
    },
    #[serde(rename = "ssh.exec")]
    SshExec {
        ssh_host_id: String,
        cwd: String,
        command: String,
        #[serde(default)]
        timeout_ms: Option<u64>,
    },

    #[serde(rename = "monitor.query")]
    MonitorQuery {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ssh_host_id: Option<String>,
        #[serde(default)]
        include_disk: bool,
    },
    #[serde(rename = "monitor.snapshot")]
    MonitorSnapshot(MonitorData),

    #[serde(rename = "local.studio_sessions_list")]
    LocalStudioSessionsList,
    #[serde(rename = "local.studio_sessions")]
    LocalStudioSessions { sessions: Vec<StudioSessionRecord> },
    #[serde(rename = "local.studio_session_get")]
    LocalStudioSessionGet { id: String },
    #[serde(rename = "local.studio_session")]
    LocalStudioSession { session: StudioSessionRecord },
    #[serde(rename = "local.studio_session_upsert")]
    LocalStudioSessionUpsert { session: StudioSessionRecord },
    #[serde(rename = "local.studio_session_delete")]
    LocalStudioSessionDelete { id: String },
    #[serde(rename = "local.config_get")]
    LocalConfigGet,
    #[serde(rename = "local.config_state")]
    LocalConfigState {
        agents: Vec<AgentDefinition>,
        recipes: Vec<RecipeDefinition>,
        allowed_roots: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mcp_servers: Vec<McpServerDefinition>,
    },
    #[serde(rename = "local.agent_upsert")]
    LocalAgentUpsert { agent: AgentDefinition },
    #[serde(rename = "local.agent_remove")]
    LocalAgentRemove { agent_id: String },
    #[serde(rename = "local.recipe_upsert")]
    LocalRecipeUpsert { recipe: RecipeDefinition },
    #[serde(rename = "local.recipe_remove")]
    LocalRecipeRemove { recipe_id: String },
    #[serde(rename = "local.mcp_upsert")]
    LocalMcpUpsert { server: McpServerDefinition },
    #[serde(rename = "local.mcp_remove")]
    LocalMcpRemove { server_id: String },
    #[serde(rename = "local.mcp_resources_list")]
    LocalMcpResourcesList { server_id: String },
    #[serde(rename = "local.mcp_resources")]
    LocalMcpResources { resources: Vec<serde_json::Value> },
    #[serde(rename = "local.mcp_resource_read")]
    LocalMcpResourceRead { server_id: String, uri: String },
    #[serde(rename = "local.mcp_resource")]
    LocalMcpResource { contents: Vec<serde_json::Value> },
    #[serde(rename = "local.mcp_prompts_list")]
    LocalMcpPromptsList { server_id: String },
    #[serde(rename = "local.mcp_prompts")]
    LocalMcpPrompts { prompts: Vec<serde_json::Value> },
    #[serde(rename = "local.mcp_prompt_get")]
    LocalMcpPromptGet {
        server_id: String,
        name: String,
        #[serde(default)]
        arguments: serde_json::Value,
    },
    #[serde(rename = "local.mcp_prompt")]
    LocalMcpPrompt {
        messages: Vec<serde_json::Value>,
        description: Option<String>,
    },
    #[serde(rename = "local.mcp_probe")]
    LocalMcpProbe { server_id: String },
    #[serde(rename = "local.mcp_tools_list")]
    LocalMcpToolsList {
        #[serde(default)]
        server_id: Option<String>,
    },
    #[serde(rename = "local.mcp_tools")]
    LocalMcpTools { tools: Vec<McpToolSpec> },
    #[serde(rename = "local.mcp_tool_call")]
    LocalMcpToolCall {
        server_id: String,
        tool_name: String,
        arguments: serde_json::Value,
    },
    #[serde(rename = "local.mcp_tool_result")]
    LocalMcpToolResult { content: String, is_error: bool },
    #[serde(rename = "local.workspace_rules")]
    LocalWorkspaceRules { workspace: String },
    #[serde(rename = "local.workspace_rules_loaded")]
    LocalWorkspaceRulesLoaded {
        files: Vec<String>,
        combined_prompt: String,
    },
    #[serde(rename = "local.web_fetch")]
    LocalWebFetch { url: String },
    #[serde(rename = "local.web_fetched")]
    LocalWebFetched {
        url: String,
        title: Option<String>,
        content: String,
        truncated: bool,
    },
    #[serde(rename = "local.web_search")]
    LocalWebSearch {
        query: String,
        #[serde(default)]
        max_results: Option<u8>,
    },
    #[serde(rename = "local.web_search_results")]
    LocalWebSearchResults { results: Vec<WebSearchResult> },
    #[serde(rename = "local.fs_save")]
    LocalFsSave {
        path: String,
        content: String,
        #[serde(default)]
        expected_sha256: Option<String>,
    },
    #[serde(rename = "local.fs_saved")]
    LocalFsSaved { sha256: String },
    #[serde(rename = "local.fs_rename")]
    LocalFsRename { from_path: String, to_path: String },
    #[serde(rename = "local.fs_delete")]
    LocalFsDelete { path: String },
    #[serde(rename = "local.git_diff")]
    LocalGitDiff {
        cwd: String,
        path: Option<String>,
        #[serde(default)]
        staged: bool,
        base_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        commit: Option<String>,
    },
    #[serde(rename = "local.git_diff_preview")]
    LocalGitDiffPreview {
        path: Option<String>,
        unified_diff: String,
        truncated: bool,
    },
    #[serde(rename = "local.git_clone")]
    LocalGitClone {
        url: String,
        #[serde(default)]
        directory_name: Option<String>,
        #[serde(default)]
        target_parent: Option<String>,
    },
    #[serde(rename = "local.git_cloned")]
    LocalGitCloned { path: String },
    #[serde(rename = "local.git_init")]
    LocalGitInit { cwd: String },
    #[serde(rename = "local.git_discard")]
    LocalGitDiscard { cwd: String, paths: Vec<String> },
    #[serde(rename = "local.git_sync")]
    LocalGitSync { cwd: String, action: GitSyncAction },
    #[serde(rename = "local.git_log")]
    LocalGitLog {
        cwd: String,
        #[serde(default)]
        limit: u32,
    },
    #[serde(rename = "local.git_commits")]
    LocalGitCommits { commits: Vec<GitCommitEntry> },
    #[serde(rename = "local.git_stash")]
    LocalGitStash { cwd: String, action: GitStashAction },
    #[serde(rename = "local.git_stashes")]
    LocalGitStashes { entries: Vec<GitStashEntry> },
    #[serde(rename = "local.git_stage")]
    LocalGitStage {
        cwd: String,
        paths: Vec<String>,
        stage: bool,
    },
    #[serde(rename = "local.git_commit")]
    LocalGitCommit { cwd: String, message: String },
    #[serde(rename = "local.git_committed")]
    LocalGitCommitted {
        commit_hash: String,
        summary: String,
    },
    #[serde(rename = "local.git_branches")]
    LocalGitBranches { cwd: String },
    #[serde(rename = "local.git_branch_list")]
    LocalGitBranchList {
        current: Option<String>,
        branches: Vec<String>,
        worktrees: Vec<WorktreeInfo>,
    },
    #[serde(rename = "local.git_checkout")]
    LocalGitCheckout {
        cwd: String,
        branch: String,
        #[serde(default)]
        create: bool,
    },
    #[serde(rename = "local.worktree_create")]
    LocalWorktreeCreate {
        cwd: String,
        name: String,
        base_ref: Option<String>,
    },
    #[serde(rename = "local.worktree_created")]
    LocalWorktreeCreated { worktree: WorktreeInfo },
    #[serde(rename = "local.worktree_merge")]
    LocalWorktreeMerge {
        cwd: String,
        worktree_path: String,
        #[serde(default)]
        remove_after: bool,
    },
    #[serde(rename = "local.worktree_merged")]
    LocalWorktreeMerged { commit_hash: String, removed: bool },
    #[serde(rename = "local.worktree_remove")]
    LocalWorktreeRemove {
        cwd: String,
        worktree_path: String,
        #[serde(default)]
        force: bool,
    },
    #[serde(rename = "subagent.spawn")]
    SubagentSpawn {
        parent_session_id: Option<String>,
        agent: String,
        cwd: String,
        prompt: String,
        #[serde(default)]
        isolate_worktree: bool,
        worktree_name: Option<String>,
    },
    #[serde(rename = "subagent.spawned")]
    SubagentSpawned {
        child_session_id: Uuid,
        #[serde(default, skip_serializing_if = "is_default")]
        driver: AgentDriver,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        external_session_id: Option<String>,
        cwd: String,
        worktree_path: Option<String>,
        branch: Option<String>,
    },
    #[serde(rename = "subagent.completed")]
    SubagentCompleted { report: Box<SubagentReport> },
    #[serde(rename = "missions.list")]
    MissionsList {
        #[serde(default)]
        workspace_dir: Option<String>,
    },
    #[serde(rename = "missions.entries")]
    MissionsEntries { missions: Vec<MissionBoard> },
    #[serde(rename = "missions.plan_ai")]
    MissionsPlanAi {
        workspace_dir: String,
        goal: String,
        #[serde(default)]
        provider_id: Option<String>,
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        preferred_agents: Vec<String>,
    },
    #[serde(rename = "missions.upsert")]
    MissionsUpsert { mission: Box<MissionBoard> },
    #[serde(rename = "missions.updated")]
    MissionsUpdated { mission: Box<MissionBoard> },
    #[serde(rename = "missions.event")]
    MissionsEvent { mission: Box<MissionBoard> },
    #[serde(rename = "missions.delete")]
    MissionsDelete {
        mission_id: String,
        #[serde(default)]
        cleanup_worktrees: bool,
    },
    #[serde(rename = "missions.start")]
    MissionsStart { mission_id: String },
    #[serde(rename = "missions.pause")]
    MissionsPause { mission_id: String },
    #[serde(rename = "missions.task_retry")]
    MissionsTaskRetry { mission_id: String, task_id: String },
    #[serde(rename = "missions.task_merge")]
    MissionsTaskMerge {
        mission_id: String,
        task_id: String,
        #[serde(default)]
        remove_worktree: bool,
    },
    #[serde(rename = "ssh.daemon_probe")]
    SshDaemonProbe { ssh_host_id: String },
    #[serde(rename = "ssh.daemon_deploy")]
    SshDaemonDeploy {
        ssh_host_id: String,
        #[serde(default)]
        hub_url: Option<String>,
        #[serde(default)]
        node_token_secret: Option<String>,
        #[serde(default)]
        install_method: Option<String>,
    },
    #[serde(rename = "ssh.daemon_status")]
    SshDaemonStatusReply { status: SshDaemonStatus },
    #[serde(rename = "preview.resolve_element")]
    PreviewResolveElement {
        workspace_dir: String,
        tag: String,
        #[serde(default)]
        element_id: Option<String>,
        #[serde(default)]
        classes: Vec<String>,
        #[serde(default)]
        text: String,
        #[serde(default)]
        dom_path: String,
        #[serde(default)]
        rect: Option<crate::ComputerRect>,
        #[serde(default)]
        data_source: Option<String>,
    },
    #[serde(rename = "preview.element_resolved")]
    PreviewElementResolved { context: PickedElementContext },
    #[serde(rename = "local.open_app")]
    LocalOpenApp {
        app: String,
        target: String,
        line: Option<u32>,
        column: Option<u32>,
    },
    #[serde(rename = "local.mkdir", alias = "local.fs_mkdir")]
    LocalMkdir { path: String },
    #[serde(rename = "local.workspace_tree")]
    LocalWorkspaceTree { workspace: String, path: String },
    #[serde(rename = "local.workspace_read")]
    LocalWorkspaceRead { workspace: String, path: String },
    #[serde(rename = "local.workspace_git")]
    LocalWorkspaceGit { workspace: String },
    #[serde(rename = "local.fs_diff")]
    LocalFsDiff {
        workspace: String,
        path: String,
        content: String,
    },
    #[serde(rename = "local.fs_diff_preview")]
    LocalFsDiffPreview {
        path: String,
        unified_diff: String,
        revision: String,
    },
    #[serde(rename = "local.fs_write")]
    LocalFsWrite {
        /// Revision from local.fs_diff; reject an edit if its base changed during review.
        revision: String,
        workspace: String,
        path: String,
        content: String,
    },
    #[serde(rename = "local.exec")]
    LocalExec {
        workspace: String,
        command: String,
        timeout_ms: Option<u64>,
    },
    #[serde(rename = "local.exec_cancel")]
    LocalExecCancel { request_id: String },
    #[serde(rename = "local.exec_output")]
    LocalExecOutput {
        exit_code: Option<i32>,
        stdout: String,
        stderr: String,
        timed_out: bool,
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
        #[serde(default = "default_true", skip_serializing_if = "is_true")]
        is_repo: bool,
        branch: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        upstream: Option<String>,
        #[serde(default, skip_serializing_if = "is_default")]
        ahead: u32,
        #[serde(default, skip_serializing_if = "is_default")]
        behind: u32,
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
    #[serde(rename = "channels.list")]
    ChannelsList,
    #[serde(rename = "channels.entries")]
    ChannelsEntries {
        channels: Vec<crate::ImChannelProfile>,
    },
    #[serde(rename = "channels.upsert")]
    ChannelsUpsert {
        channel: Box<crate::ImChannelProfile>,
    },
    #[serde(rename = "channels.delete")]
    ChannelsDelete { channel_id: String },
    #[serde(rename = "channels.test_send")]
    ChannelsTestSend {
        channel_id: String,
        #[serde(default)]
        chat_id: Option<String>,
        text: String,
    },
    #[serde(rename = "channels.test_result")]
    ChannelsTestResult {
        channel_id: String,
        ok: bool,
        detail: String,
        latency_ms: u64,
    },
    #[serde(rename = "voice.config_get")]
    VoiceConfigGet,
    #[serde(rename = "voice.config_set")]
    VoiceConfigSet { config: crate::VoiceConfig },
    #[serde(rename = "voice.state")]
    VoiceState {
        config: crate::VoiceConfig,
        doctor: crate::VoiceDoctorReport,
    },
    #[serde(rename = "voice.transcribe")]
    VoiceTranscribe {
        audio_base64: String,
        mime_type: String,
        #[serde(default)]
        language: Option<String>,
    },
    #[serde(rename = "voice.record_clip")]
    VoiceRecordClip { duration_secs: u32 },
    #[serde(rename = "voice.transcribed")]
    VoiceTranscribed {
        text: String,
        duration_ms: u64,
        driver: String,
    },
    #[serde(rename = "voice.synthesize")]
    VoiceSynthesize {
        text: String,
        #[serde(default)]
        voice: Option<String>,
        #[serde(default)]
        rate: Option<f32>,
    },
    #[serde(rename = "voice.synthesized")]
    VoiceSynthesized {
        file_url: String,
        audio_base64: String,
        mime_type: String,
        duration_ms: u64,
    },
    #[serde(rename = "agent.native_catalog")]
    AgentNativeCatalog,
    #[serde(rename = "agent.native_catalog_state")]
    AgentNativeCatalogState { agents: Vec<NativeAgentInfo> },
    #[serde(rename = "agent.native_spawn")]
    AgentNativeSpawn {
        agent: String,
        cwd: String,
        #[serde(default)]
        ssh_host_id: Option<String>,
        rows: u16,
        cols: u16,
        #[serde(default)]
        initial_prompt: Option<String>,
        #[serde(default)]
        isolate_worktree: bool,
        #[serde(default)]
        worktree_name: Option<String>,
    },
    #[serde(rename = "agent.native_spawned")]
    AgentNativeSpawned {
        agent_session_id: Uuid,
        pty_session_id: Uuid,
        cwd: String,
    },
    #[serde(rename = "agent.state")]
    AgentStateEvent { info: AgentStateInfo },
    #[serde(rename = "agent.state_list")]
    AgentStateList,
    #[serde(rename = "agent.states")]
    AgentStates { agents: Vec<AgentStateInfo> },
    #[serde(rename = "agent.native_decide")]
    AgentNativeDecide { agent_session_id: Uuid, allow: bool },
    #[serde(rename = "cli.accounts_list")]
    CliAccountsList,
    #[serde(rename = "cli.accounts_state")]
    CliAccountsState {
        defaults: Vec<crate::CliDefaultAccountStatus>,
        profiles: Vec<crate::CliAccountProfile>,
    },
    #[serde(rename = "cli.account_save")]
    CliAccountSave {
        cli_id: String,
        #[serde(default)]
        profile_id: Option<String>,
        label: String,
        kind: crate::CliAccountKind,
        #[serde(default)]
        api_key: Option<String>,
        #[serde(default)]
        base_url: Option<String>,
        #[serde(default)]
        extra_env: std::collections::BTreeMap<String, String>,
        #[serde(default)]
        snapshot_from_default: bool,
    },
    #[serde(rename = "cli.account_activate")]
    CliAccountActivate {
        cli_id: String,
        #[serde(default)]
        profile_id: Option<String>,
    },
    #[serde(rename = "cli.account_remove")]
    CliAccountRemove {
        cli_id: String,
        profile_id: String,
    },
    #[serde(rename = "cli.quota_probe")]
    CliQuotaProbe,
    #[serde(rename = "cli.quota_state")]
    CliQuotaState {
        entries: Vec<crate::CliQuotaEntry>,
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
