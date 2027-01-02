#![forbid(unsafe_code)]
//! Local middleware shared by the desktop app and headless daemon.
pub mod acp_host;
pub mod browser;
pub mod computer;
pub mod config;
pub mod hub_connector;
pub mod local_ops;
pub mod pty_manager;
pub mod rooms;
pub mod savings;
pub mod sftp;
pub mod ssh;

mod acp_terminal;
mod askpass;
mod channels;
mod cli_accounts;
mod cli_host;
pub mod cron_scheduler;
mod definitions;
mod git_ops;
mod mcp;
mod memory_fts;
mod missions;
mod mobile_lan;
pub mod mobile_pairing;
pub mod native_agent;
mod orchestrator;
mod pi_host;
mod pi_tools;
mod preview_inspect;
mod probes;
mod pty_blocks;
mod pty_foreground;
mod sandbox;
mod search_engines;
mod secrets_vault;
mod settings_store;
mod shell_inject;
mod skills_manager;
mod ssh_upgrade;
mod studio;
mod transport;
mod voice;
use anyhow::{Context, Result, bail, ensure};
use cli_host::{CliHost, Control, Launch};
use config::NodeConfig;
use futures_util::TryStreamExt;
use local_ops::{DenyUnlisted, LocalConfirmation, canonical_dir};
use negiko_llm::{LlmClient, LlmRequest, WebClient};
use negiko_monitor::{LocalMonitor, RemoteMonitor};
use negiko_protocol::{
    BinaryFrame, CanonicalThread, ControlFrame, ControlOp as Op, FrameKind, MonitorData,
    NodeSummary, ProcessMetric, ProviderProfile, ProviderScope, PublicProviderInfo, SecurityMode,
    SshHostProfile, UnifiedEvent,
};
use pty_manager::PtyManager;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::{broadcast, oneshot, watch};
use uuid::Uuid;

/// Programmatic nodes without ConfigPaths keep engine settings in memory.
fn engine_load<T: serde::de::DeserializeOwned + Default>(
    path: Option<&std::path::Path>,
) -> Result<T> {
    let Some(path) = path else {
        return Ok(T::default());
    };
    match std::fs::read(path) {
        Ok(data) => {
            Ok(serde_json::from_slice(&data)
                .with_context(|| format!("reading {}", path.display()))?)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(e.into()),
    }
}
fn engine_save(path: Option<&std::path::Path>, value: &impl serde::Serialize) -> Result<()> {
    if let Some(path) = path {
        let dir = path.parent().context("missing data directory")?;
        std::fs::create_dir_all(dir)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer_pretty(&mut temp, value)?;
        temp.persist(path)?;
    }
    Ok(())
}

/// Assigned by the transport, never deserialized from a peer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    Local,
    Hub,
}
impl Origin {
    fn label(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Hub => "hub",
        }
    }
}

#[derive(Debug, Clone)]
pub enum Packet {
    Control(Box<ControlFrame>),
    Binary(Arc<[u8]>),
}
impl Packet {
    pub fn control(id: &str, payload: Op) -> Self {
        Self::Control(Box::new(ControlFrame {
            id: id.into(),
            target_node_id: None,
            payload,
        }))
    }
    fn binary(kind: FrameKind, session_id: Uuid, payload: &[u8]) -> Self {
        Self::Binary(
            BinaryFrame {
                kind,
                session_id,
                payload,
            }
            .encode()
            .into(),
        )
    }
    pub fn error(id: &str, error: impl std::fmt::Display) -> Self {
        Self::control(
            id,
            Op::Error {
                code: "node_error".into(),
                message: error.to_string(),
            },
        )
    }
}
#[derive(Clone)]
struct Bus {
    native: native_agent::Registry,
    sessions: Arc<Mutex<std::collections::HashSet<Uuid>>>,
    mobile_streams: mobile_lan::Streams,
    approvals: mobile_pairing::Approvals,
    savings: Arc<savings::Savings>,
    local: broadcast::Sender<Packet>,
    hub: Option<broadcast::Sender<Packet>>,
}
impl Bus {
    /// Local observers may follow remote sessions, never the reverse.
    fn scoped(&self, origin: Origin) -> Self {
        Self {
            native: self.native.clone(),
            sessions: self.sessions.clone(),
            mobile_streams: self.mobile_streams.clone(),
            approvals: self.approvals.clone(),
            local: self.local.clone(),
            savings: self.savings.clone(),
            hub: match origin {
                Origin::Local => None,
                Origin::Hub => self.hub.clone(),
            },
        }
    }
    fn send(&self, packet: Packet) {
        if let Some(hub) = &self.hub {
            self.mobile_streams.publish(&packet);
            let _ = hub.send(packet.clone());
        }
        let _ = self.local.send(packet);
    }
    fn emit(&self, id: &str, mut payload: Op) {
        if let Op::PtySessionUpdated { session } = &mut payload {
            self.native.observe_pty(session);
        }
        if let Op::PtyClosed { session_id, .. } | Op::AcpClosed { session_id, .. } = &payload {
            self.sessions.lock().unwrap().remove(session_id);
        }
        self.approvals.observe(&payload, self.hub.is_some());
        self.send(Packet::control(id, payload));
    }
}

const EVENT_CAPACITY: usize = 4096;

#[derive(Clone, Copy)]
struct Policy {
    mode: SecurityMode,
    // Even a quick LocalOnly -> FullTrust must invalidate the previous socket.
    disconnect_epoch: u64,
    computer_epoch: u64,
}

struct Core {
    cloud_workspace: bool,
    mobile: Mutex<mobile_pairing::Mobile>,
    intel: settings_store::Intelligence,
    missions: missions::Missions,
    channels: Mutex<channels::Channels>,
    voice: Mutex<negiko_protocol::VoiceConfig>,
    voice_cache: Mutex<()>,
    http: reqwest::Client,
    computers: computer::ComputerSessionManager,
    browsers: browser::BrowserSessionManager,
    mcp: mcp::Clients,
    auth: askpass::Broker,
    transfers: sftp::SftpTransferService,
    savings: Arc<savings::Savings>,
    config: NodeConfig,
    cli_accounts: Mutex<cli_accounts::CliAccountsStore>,
    definitions: Mutex<config::Definitions>,
    catalog_changed: watch::Sender<()>,
    policy: watch::Sender<Policy>,
    providers: Mutex<Vec<ProviderProfile>>,
    ssh_hosts: Mutex<Vec<SshHostProfile>>,
    local_monitor: Arc<Mutex<LocalMonitor>>,
    remote_monitors: Arc<Mutex<HashMap<String, Arc<Mutex<RemoteMonitor>>>>>,
    confirm: Arc<dyn LocalConfirmation>,
    bus: Bus,
    ptys: PtyManager,
    acp: CliHost,
    client: LlmClient,
    web: WebClient,
    turns: Arc<Mutex<HashMap<Uuid, Option<oneshot::Sender<()>>>>>,
}
impl Drop for Core {
    fn drop(&mut self) {
        self.transfers.shutdown();
        self.ptys.shutdown();
        self.acp.shutdown();
        self.turns.lock().unwrap().clear();
    }
}

/// Subscribe before issuing requests. Direct replies are correlated by frame ID;
/// session events and terminal bytes are delivered to all attached local clients.
#[derive(Clone)]
pub struct NodeHandle(Arc<Core>);
impl NodeHandle {
    pub fn new(config: NodeConfig) -> Result<Self> {
        Self::with_confirmation(config, Arc::new(DenyUnlisted))
    }
    pub fn with_confirmation(
        config: NodeConfig,
        confirm: Arc<dyn LocalConfirmation>,
    ) -> Result<Self> {
        Self::with_clients(config, confirm, WebClient::new())
    }
    pub fn with_web_client(config: NodeConfig, web: WebClient) -> Result<Self> {
        Self::with_clients(config, Arc::new(DenyUnlisted), web)
    }
    fn with_clients(
        config: NodeConfig,
        confirm: Arc<dyn LocalConfirmation>,
        web: WebClient,
    ) -> Result<Self> {
        Self::build(config, confirm, web, false)
    }

    /// A tenant node has no operator credentials, host tools or desktop access.
    pub fn cloud_workspace(root: std::path::PathBuf) -> Result<Self> {
        let root = canonical_dir(&root)?;
        // These paths are shared read-only runtime mounts in the OS sandbox.
        // Tenant data must never be placed underneath one of them.
        ensure!(
            ![
                "/bin",
                "/lib",
                "/lib64",
                "/usr/bin",
                "/usr/lib",
                "/usr/libexec",
                "/usr/local",
                "/opt/homebrew",
                "/System",
                "/Library/Developer",
                "/Applications/Xcode.app",
                "/private/preboot",
                "/private/etc",
                "/etc",
                "/dev",
                "/proc",
                "/Library/Keychains",
                "/usr/share/ca-certificates"
            ]
            .iter()
            .any(|path| root.starts_with(path)),
            "unsafe cloud storage location"
        );
        let config = NodeConfig {
            node_name: "Cloud Server".into(),
            security_mode: SecurityMode::FullTrust,
            allowed_roots: vec![root],
            acp_agents: Default::default(),
            ..Default::default()
        };
        Self::build(config, Arc::new(DenyUnlisted), WebClient::new(), true)
    }

    fn build(
        mut config: NodeConfig,
        confirm: Arc<dyn LocalConfirmation>,
        web: WebClient,
        cloud_workspace: bool,
    ) -> Result<Self> {
        for root in &mut config.allowed_roots {
            *root = canonical_dir(root)?;
        }
        let bus = Bus {
            sessions: Default::default(),
            mobile_streams: Default::default(),
            approvals: Default::default(),
            native: Default::default(),
            savings: Arc::new(savings::Savings::new(
                config.paths.as_ref().map(|p| p.directory.clone()),
            )),
            local: broadcast::channel(EVENT_CAPACITY).0,
            hub: Some(broadcast::channel(EVENT_CAPACITY).0),
        };
        let intel = settings_store::Intelligence::new(&config)?;
        let ptys = PtyManager::new(bus.clone(), intel.shell.clone());
        let cli_accounts =
            cli_accounts::CliAccountsStore::load(config.paths.as_ref().map(|p| p.directory.as_path()))?;
        let node = Self(Arc::new(Core {
            cloud_workspace,
            cli_accounts: Mutex::new(cli_accounts),
            mobile: Mutex::new(mobile_pairing::Mobile::load(&config)?),
            mcp: mcp::Clients::new(intel.vault.clone()),
            missions: missions::Missions::load(&config)?,
            channels: Mutex::new(channels::Channels::load(&intel.dir)?),
            voice: Mutex::new(
                settings_store::load(&intel.dir.join("voice_config.json"))?.unwrap_or_default(),
            ),
            voice_cache: Mutex::new(()),
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(std::time::Duration::from_secs(30))
                .build()?,
            intel,
            computers: computer::ComputerSessionManager::new(
                config
                    .paths
                    .as_ref()
                    .map(|p| p.directory.join("computer_config.json")),
            )?,
            browsers: browser::BrowserSessionManager::new(
                config
                    .paths
                    .as_ref()
                    .map(|p| p.directory.join("browser_config.json")),
            )?,
            auth: Default::default(),
            transfers: sftp::SftpTransferService::new()?,
            savings: bus.savings.clone(),
            policy: watch::channel(Policy {
                mode: config.security_mode,
                disconnect_epoch: 0,
                computer_epoch: 0,
            })
            .0,
            catalog_changed: watch::channel(()).0,
            definitions: Mutex::new(config::Definitions {
                acp_agents: std::mem::take(&mut config.acp_agents),
                recipes: std::mem::take(&mut config.recipes),
                mcp_servers: std::mem::take(&mut config.mcp_servers),
            }),
            providers: Mutex::new(std::mem::take(&mut config.providers)),
            ssh_hosts: Mutex::new(std::mem::take(&mut config.ssh_hosts)),
            local_monitor: Arc::new(Mutex::new(LocalMonitor::new())),
            remote_monitors: Arc::default(),
            config,
            confirm,
            acp: CliHost::new(ptys.clone()),
            ptys,
            bus,
            client: LlmClient::new()?,
            web,
            turns: Arc::default(),
        }));
        node.start_scheduler();
        node.start_mobile()?;
        node.start_channels(None);
        Ok(node)
    }
    pub fn subscribe(&self) -> broadcast::Receiver<Packet> {
        self.0.bus.local.subscribe()
    }
    pub fn security_mode(&self) -> SecurityMode {
        self.0.policy.borrow().mode
    }

    fn set_policy(&self, id: &str, security_mode: SecurityMode) {
        self.0.policy.send_if_modified(|state| {
            if state.mode == security_mode {
                return false;
            }
            let previous = state.mode;
            state.computer_epoch += 1;
            state.mode = security_mode;
            if security_mode == SecurityMode::LocalOnly {
                self.0.bus.mobile_streams.clear();
                self.0.browsers.clear_shared();
                self.0.transfers.cancel_shared();
                state.disconnect_epoch += 1;
            }
            let update = Op::NodePolicy { security_mode };
            if security_mode == SecurityMode::LocalOnly || previous == SecurityMode::LocalOnly {
                // Reconnection announces the current policy in NodeHello.
                self.0.bus.scoped(Origin::Local).emit(id, update);
            } else {
                self.0.bus.emit(id, update);
            }
            true
        });
    }

    pub fn provider_endpoint(
        &self,
        id: &str,
    ) -> Result<(String, negiko_protocol::AnthropicAuthStyle)> {
        let profiles = self.0.providers.lock().unwrap();
        let p = profiles
            .iter()
            .find(|p| p.provider_id == id)
            .context("unknown provider")?;
        Ok((p.base_url.clone(), p.auth_style))
    }
    pub fn public_providers(&self) -> Vec<PublicProviderInfo> {
        self.0
            .providers
            .lock()
            .unwrap()
            .iter()
            .map(PublicProviderInfo::from)
            .collect()
    }

    /// Serialize mutations across all clones. Publish only once the atomic
    /// file replacement succeeds; failed saves leave the live list untouched.
    fn update_providers(
        &self,
        edit: impl FnOnce(&mut Vec<ProviderProfile>) -> bool,
    ) -> Result<bool> {
        let mut providers = self.0.providers.lock().unwrap();
        let mut next = providers.clone();
        if !edit(&mut next) {
            return Ok(false);
        }
        if let Some(paths) = &self.0.config.paths {
            paths.save_providers(&next)?;
        }
        *providers = next;
        Ok(true)
    }
    pub async fn probe_provider(
        &self,
        input: negiko_protocol::ProviderProbe,
    ) -> Result<Vec<negiko_protocol::ModelDescriptor>> {
        let stored = self
            .0
            .providers
            .lock()
            .unwrap()
            .iter()
            .find(|p| Some(&p.provider_id) == input.provider_id.as_ref())
            .cloned();
        let profile = input.profile(stored).context("invalid provider profile")?;
        self.0
            .client
            .discover_models(&profile, profile.api_key.as_deref().unwrap_or_default())
            .await
            .map_err(|_| anyhow::anyhow!("model discovery failed"))
    }
    pub fn upsert_local_provider(&self, profile: ProviderProfile) -> Result<PublicProviderInfo> {
        let replace_headers = !profile.extra_headers.is_empty();
        self.save_local_provider(profile, replace_headers)
    }
    pub fn save_local_provider(
        &self,
        mut profile: ProviderProfile,
        replace_headers: bool,
    ) -> Result<PublicProviderInfo> {
        ensure!(
            profile.scope == ProviderScope::Local,
            "expected a local provider"
        );
        ensure!(!profile.provider_id.trim().is_empty(), "empty provider ID");
        ensure!(
            profile.timeout_secs.is_none_or(|n| (1..=600).contains(&n)),
            "invalid timeout"
        );
        profile.api_key = profile.api_key.filter(|k| !negiko_protocol::missing_key(k));
        negiko_protocol::merge_route_keys(&mut profile.key_routes, &[]);
        let public = PublicProviderInfo::from(&profile);
        self.update_providers(|list| {
            if let Some(existing) = list
                .iter_mut()
                .find(|p| p.provider_id == profile.provider_id)
            {
                negiko_protocol::merge_route_keys(&mut profile.key_routes, &existing.key_routes);
                if profile.api_key.is_none() {
                    profile.api_key = existing.api_key.take();
                }
                if !replace_headers {
                    profile.extra_headers = std::mem::take(&mut existing.extra_headers);
                }
                *existing = profile;
            } else {
                list.push(profile);
            }
            true
        })?;
        Ok(public)
    }
    pub fn remove_local_provider(&self, provider_id: &str) -> Result<bool> {
        self.update_providers(|list| {
            let len = list.len();
            list.retain(|p| p.provider_id != provider_id);
            list.len() != len
        })
    }
    pub fn summary(&self, node_id: String) -> NodeSummary {
        let cfg = &self.0.config;
        let defs = self.0.definitions.lock().unwrap();
        NodeSummary {
            is_cloud_workspace: self.0.cloud_workspace,
            node_id,
            display_name: cfg.node_name.clone(),
            os_info: std::env::consts::OS.into(),
            online: true,
            security_mode: self.security_mode(),
            agents: defs.acp_agents.keys().cloned().collect(),
            recipes: defs.recipes.iter().map(|r| r.id.clone()).collect(),
            allowed_roots: cfg
                .allowed_roots
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
        }
    }
    fn authorize(&self, origin: Origin) -> Result<()> {
        ensure!(
            origin == Origin::Local || self.security_mode() != SecurityMode::LocalOnly,
            "node is local only"
        );
        Ok(())
    }
    fn resolve_ssh_host(&self, ssh_host_id: &str) -> Result<SshHostProfile> {
        if let Some(found) = self
            .0
            .ssh_hosts
            .lock()
            .unwrap()
            .iter()
            .find(|h| h.id == ssh_host_id)
            .cloned()
        {
            return Ok(found);
        }
        ssh::discover_ssh_config_hosts()
            .into_iter()
            .find(|h| h.id == ssh_host_id || h.host == ssh_host_id)
            .with_context(|| format!("unknown SSH host: {ssh_host_id}"))
    }
    fn ssh_host_entries(&self) -> Op {
        let configured = self.0.ssh_hosts.lock().unwrap().clone();
        let configured_ids: std::collections::HashSet<&str> = configured
            .iter()
            .flat_map(|h| [h.id.as_str(), h.host.as_str()])
            .collect();
        let discovered = ssh::discover_ssh_config_hosts()
            .into_iter()
            .filter(|h| {
                !configured_ids.contains(h.id.as_str()) && !configured_ids.contains(h.host.as_str())
            })
            .collect();
        Op::SshHostEntries {
            configured,
            discovered,
        }
    }
    pub async fn input(&self, origin: Origin, bytes: &[u8]) -> Result<()> {
        self.authorize(origin)?;
        let frame = BinaryFrame::decode(bytes)?;
        ensure!(frame.kind == FrameKind::PtyStdin, "expected PTY stdin");
        if origin == Origin::Hub {
            self.0.ptys.live_cwd(frame.session_id, origin)?;
        }
        self.0.ptys.write(frame.session_id, frame.payload).await
    }
    pub async fn request(&self, origin: Origin, frame: ControlFrame) -> Packet {
        let auth = askpass::Channel(self.0.auth.clone(), self.0.bus.scoped(origin), origin);
        match askpass::AUTH
            .scope(auth, self.dispatch(origin, &frame.id, frame.payload))
            .await
        {
            Ok(reply) => {
                if let Packet::Control(frame) = &reply
                    && let Op::PtyOpened { session_id } | Op::AcpSpawned { session_id, .. } =
                        &frame.payload
                {
                    self.0.bus.sessions.lock().unwrap().insert(*session_id);
                }
                reply
            }
            Err(e) => Packet::error(&frame.id, e),
        }
    }
    async fn dispatch(&self, origin: Origin, id: &str, op: Op) -> Result<Packet> {
        self.authorize(origin)?;
        let core = &self.0;
        if core.cloud_workspace {
            // Studio's file browser uses the desktop spellings. Route them
            // through capability-relative reads, not ambient host file APIs.
            let workspace = || core.config.allowed_roots[0].to_string_lossy().into_owned();
            let read = match &op {
                Op::LocalFsTree { path } => Some(Op::LocalWorkspaceTree {
                    workspace: workspace(),
                    path: path.clone(),
                }),
                Op::LocalFsRead { path, max_bytes } => {
                    let root = &core.config.allowed_roots[0];
                    let dir =
                        cap_std::fs::Dir::open_ambient_dir(root, cap_std::ambient_authority())?;
                    let limit = max_bytes.unwrap_or(65536).min(1024 * 1024) as usize;
                    let (content, truncated) =
                        sandbox::read_limited(&dir, sandbox::relative(root, path)?, limit)?
                            .context("file not found")?;
                    return Ok(Packet::control(
                        id,
                        Op::LocalFsContent { content, truncated },
                    ));
                }
                _ => None,
            };
            if let Some(read) = read {
                return Ok(Packet::control(id, self.workspace_op(origin, read).await?));
            }
            // FullTrust skips interactive prompts, not OS isolation. Never
            // inherit new desktop RPCs implicitly (SSH credentials, MCP, etc.).
            ensure!(
                matches!(
                    &op,
                    Op::NodePing { .. }
                        | Op::LocalMkdir { .. }
                        | Op::LocalGitClone { .. }
                        | Op::LocalWorkspaceRead { .. }
                        | Op::LocalWorkspaceTree { .. }
                        | Op::LocalWorkspaceRules { .. }
                        | Op::LocalWorkspaceGit { .. }
                        | Op::LocalFsDiff { .. }
                        | Op::LocalFsWrite { .. }
                        | Op::LocalFsSave { .. }
                        | Op::LocalFsRename { .. }
                        | Op::LocalFsDelete { .. }
                        | Op::LocalExec { .. }
                        | Op::PtyOpen {
                            ssh_host_id: None,
                            ..
                        }
                        | Op::PtyResize { .. }
                        | Op::PtyClose { .. }
                        | Op::PtySnapshotRequest { .. }
                        | Op::PtyForegroundQuery { .. }
                        | Op::PtyList
                        | Op::PtySetMeta { .. }
                        | Op::PtyPaste { .. }
                        | Op::PtyBlockQuery { .. }
                        | Op::MobilePendingApprovals
                ),
                "operation unavailable in cloud workspace"
            );
        }
        let reply = match op {
            Op::MissionsList { .. }
            | Op::MissionsPlanAi { .. }
            | Op::MissionsUpsert { .. }
            | Op::MissionsDelete { .. }
            | Op::MissionsStart { .. }
            | Op::MissionsPause { .. }
            | Op::MissionsTaskRetry { .. }
            | Op::MissionsTaskMerge { .. } => {
                ensure!(origin == Origin::Local, "missions are local only");
                self.mission_request(op).await?
            }
            Op::SshDaemonProbe { .. } | Op::SshDaemonDeploy { .. } => {
                ensure!(origin == Origin::Local, "SSH deployment is local only");
                self.ssh_upgrade(op).await?
            }
            Op::PreviewResolveElement { .. } => {
                ensure!(origin == Origin::Local, "preview inspection is local only");
                self.resolve_element(op).await?
            }
            Op::MobileStatus
            | Op::MobileConfigSet { .. }
            | Op::MobilePairCreate
            | Op::MobilePairClaim { .. }
            | Op::MobileHubEnroll { .. }
            | Op::MobileDeviceUpdate { .. }
            | Op::MobileDeviceRevoke { .. }
            | Op::MobilePendingApprovals
            | Op::MobileDecide { .. } => self.mobile_request(origin, id, op).await?,
            Op::RoomsList | Op::RoomsUpsert { .. } | Op::RoomsDelete { .. } => {
                self.rooms(op).await?
            }
            Op::AiAssist { .. } => self.ai_assist(origin, op).await?,
            Op::ChannelsList
            | Op::ChannelsUpsert { .. }
            | Op::ChannelsDelete { .. }
            | Op::ChannelsTestSend { .. } => {
                ensure!(origin == Origin::Local, "channels require a local client");
                self.channels_request(op).await?
            }
            Op::VoiceConfigGet
            | Op::VoiceConfigSet { .. }
            | Op::VoiceTranscribe { .. }
            | Op::VoiceRecordClip { .. }
            | Op::VoiceSynthesize { .. } => {
                ensure!(origin == Origin::Local, "voice requires a local client");
                self.voice_request(op).await?
            }
            Op::SettingsGet
            | Op::SettingsPatch { .. }
            | Op::SkillsList { .. }
            | Op::SkillsRead { .. }
            | Op::SkillsToggle { .. }
            | Op::SkillsUpsert { .. }
            | Op::SkillsDelete { .. }
            | Op::PromptsList
            | Op::PromptsUpsert { .. }
            | Op::PromptsDelete { .. }
            | Op::MemoryList { .. }
            | Op::MemoryUpsert { .. }
            | Op::MemoryDelete { .. }
            | Op::MemoryClear
            | Op::BotMemoryToolCall { .. }
            | Op::SearchGlobal { .. }
            | Op::SecretsList
            | Op::SecretsSet { .. }
            | Op::SecretsDelete { .. } => {
                ensure!(
                    origin == Origin::Local,
                    "local intelligence requires a local client"
                );
                let changed = match &op {
                    Op::SecretsSet { name, .. } | Op::SecretsDelete { name } => Some(name.clone()),
                    _ => None,
                };
                let reply = self.intelligence_request(op).await?;
                if let Some(name) = changed {
                    self.start_channels(Some(&name));
                }
                reply
            }
            Op::ProbeCliAgent { .. }
            | Op::ProbeSshHost { .. }
            | Op::ProbeWebSearch { .. }
            | Op::ProbeActivePorts => {
                ensure!(origin == Origin::Local, "probes require a local client");
                self.probe(op).await?
            }
            Op::CronList
            | Op::CronUpsert { .. }
            | Op::CronDelete { .. }
            | Op::CronRunNow { .. } => {
                ensure!(origin == Origin::Local, "cron requires a local client");
                self.cron(op).await?
            }
            op @ (Op::ComputerConfigGet
            | Op::ComputerConfigSet { .. }
            | Op::ComputerApprovalGrant { .. }
            | Op::ComputerApprovalRevoke { .. }
            | Op::ComputerOpenPrivacy { .. }
            | Op::ComputerCaptureWindowQuick { .. }
            | Op::ComputerActionLogQuery
            | Op::ComputerDoctor
            | Op::ComputerListApps
            | Op::ComputerLaunchApp { .. }
            | Op::ComputerSnapshot { .. }
            | Op::ComputerAct { .. }
            | Op::ComputerBatch { .. }
            | Op::ComputerScreenshot { .. }
            | Op::ComputerClose { .. }
            | Op::BotComputerToolCall { .. }
            | Op::ComputerDecide { .. }) => self.computer_request(origin, id, op).await?,
            op @ (Op::BrowserConfigGet
            | Op::BrowserConfigSet { .. }
            | Op::BrowserRelayToken
            | Op::BrowserRelayRotateToken
            | Op::BrowserRelayExport
            | Op::BrowserRelayLaunch
            | Op::BrowserOpen { .. }
            | Op::BrowserSnapshot { .. }
            | Op::BrowserAct { .. }
            | Op::BrowserBatch { .. }
            | Op::BrowserScreenshot { .. }
            | Op::BrowserClose { .. }
            | Op::BotBrowserToolCall { .. }
            | Op::BrowserDecide { .. }) => self.browser_request(origin, id, op).await?,
            Op::SshAuthReply { prompt_id, secret } => {
                core.auth.reply(origin, prompt_id, secret)?;
                core.bus.approvals.remove(&prompt_id.to_string());
                Op::Ack
            }
            op @ (Op::SftpScanScope { .. }
            | Op::SftpRemoveTree { .. }
            | Op::SftpTransferEnqueue { .. }
            | Op::SftpTransferCancel { .. }
            | Op::SftpQueueQuery) => self.transfer_op(origin, op).await?,
            Op::TokenSavingsReset => {
                ensure!(origin == Origin::Local, "local operator required");
                Op::TokenSavingsState {
                    snapshot: core.savings.reset().await?,
                }
            }
            Op::TokenPreviewCompress {
                kind,
                target,
                content,
                budget_tokens,
            } => {
                tokio::task::spawn_blocking(move || {
                    savings::preview_compress(&kind, &target, &content, budget_tokens)
                })
                .await??
            }
            Op::TokenSavingsQuery => Op::TokenSavingsState {
                snapshot: core.savings.snapshot(None),
            },
            Op::SessionTokenSavingsQuery { session_id } => Op::TokenSavingsState {
                snapshot: core.savings.snapshot(Some(session_id)),
            },
            Op::NodePolicy { security_mode } => {
                ensure!(
                    origin == Origin::Local,
                    "only a local operator can change node policy"
                );
                self.set_policy(id, security_mode);
                Op::Ack
            }
            Op::NodeList => Op::NodePresence {
                nodes: vec![self.summary("local".into())],
            },
            Op::NodePing { timestamp_ms } => Op::NodePong { timestamp_ms },
            Op::AgentNativeCatalog
            | Op::AgentNativeSpawn { .. }
            | Op::AgentStateList
            | Op::AgentNativeDecide { .. } => self.native_request(origin, id, op).await?,
            Op::CliAccountsList
            | Op::CliAccountSave { .. }
            | Op::CliAccountActivate { .. }
            | Op::CliAccountRemove { .. }
            | Op::CliQuotaProbe => {
                ensure!(origin == Origin::Local, "CLI accounts are local only");
                self.cli_accounts_request(op)?
            }
            Op::PtyOpen {
                cwd,
                program,
                args,
                rows,
                cols,
                ssh_host_id,
                shell_integration,
                env,
            } => {
                for (k, v) in &env {
                    ensure!(
                        !k.is_empty()
                            && !k.contains(['=', '\0'])
                            && !k.chars().any(char::is_control)
                            && !v.contains('\0'),
                        "invalid pty environment variable"
                    );
                }
                if let Some(ssh_id) = ssh_host_id {
                    let profile = self.resolve_ssh_host(&ssh_id)?;
                    if origin == Origin::Hub {
                        self.confirm_program(
                            &format!("ssh terminal {}", profile.host),
                            std::path::Path::new(&cwd),
                        )
                        .await?;
                        self.authorize(origin)?;
                    }
                    let (ssh_prog, ssh_args) = ssh::interactive_terminal_args(&profile, &cwd)?;
                    let session_id = core
                        .ptys
                        .scoped(origin)
                        .open_ssh(ssh_id, cwd, ssh_prog, ssh_args, (rows, cols), id.into())
                        .await?;
                    Op::PtyOpened { session_id }
                } else {
                    let cwd = self.cwd(&cwd)?;
                    if core.cloud_workspace {
                        let session_id = core
                            .ptys
                            .scoped(origin)
                            .open_confined(
                                &core.config.allowed_roots[0],
                                cwd,
                                program,
                                args,
                                (rows, cols),
                                id.into(),
                            )
                            .await?;
                        return Ok(Packet::control(id, Op::PtyOpened { session_id }));
                    }
                    if origin == Origin::Hub {
                        self.confirm_program(program.as_deref().unwrap_or("default shell"), &cwd)
                            .await?;
                        self.authorize(origin)?;
                    }
                    let session_id = core
                        .ptys
                        .scoped(origin)
                        .open_with(
                            Some(cwd),
                            program,
                            args,
                            (rows, cols),
                            id.into(),
                            pty_manager::PtyOpenOptions {
                                shell_integration,
                                extra_env: env.into_iter().collect(),
                                ..Default::default()
                            },
                        )
                        .await?;
                    Op::PtyOpened { session_id }
                }
            }
            Op::PtyBlockQuery {
                session_id,
                block_id,
                max_bytes,
            } => core.ptys.query(session_id, origin, block_id, max_bytes)?,
            Op::PtyList => Op::PtyEntries {
                sessions: core
                    .ptys
                    .list_for(origin)
                    .into_iter()
                    .map(|mut session| {
                        core.bus.native.decorate(&mut session);
                        session
                    })
                    .collect(),
            },
            Op::PtySetMeta {
                session_id,
                title,
                pinned,
            } => {
                core.ptys.set_meta(session_id, origin, id, title, pinned)?;
                Op::Ack
            }
            Op::PtyPaste { session_id, text } => {
                core.ptys.paste(session_id, origin, &text).await?;
                Op::Ack
            }
            Op::PtyResize {
                session_id,
                rows,
                cols,
            } => {
                if origin == Origin::Hub {
                    core.ptys.live_cwd(session_id, origin)?;
                }
                core.ptys.resize(session_id, rows, cols)?;
                core.bus.native.resize(session_id, rows, cols);
                Op::Ack
            }
            Op::PtyClose { session_id } => {
                if origin == Origin::Hub {
                    core.ptys.live_cwd(session_id, origin)?;
                }
                core.ptys.close(session_id)?;
                Op::Ack
            }
            Op::PtySnapshotRequest { session_id } => {
                return Ok(core.ptys.snapshot(session_id, origin, None)?.0);
            }
            Op::PtyForegroundQuery { session_id } => {
                let ptys = core.ptys.clone();
                let live_cwd = ptys.live_cwd(session_id, origin)?;
                let foreground_program =
                    tokio::task::spawn_blocking(move || ptys.foreground(session_id)).await??;
                Op::PtyForegroundState {
                    live_cwd,
                    session_id,
                    foreground_program,
                }
            }
            Op::SshHostList => self.ssh_host_entries(),
            Op::SshHostUpsert { host } => {
                ensure!(
                    origin == Origin::Local
                        || (host.sftp_command_override.is_none()
                            && host.monitor_command_override.is_none()),
                    "SSH command overrides are local only"
                );
                ssh::validate_profile(&host)?;
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!("save SSH host {} ({})", host.label, host.host),
                        std::path::Path::new(&host.host),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                let mut list = core.ssh_hosts.lock().unwrap();
                let mut next = list.clone();
                if let Some(existing) = next.iter_mut().find(|h| h.id == host.id) {
                    *existing = host;
                } else {
                    next.push(host);
                }
                if let Some(paths) = &core.config.paths {
                    paths.save_ssh_hosts(&next)?;
                }
                *list = next;
                drop(list);
                self.ssh_host_entries()
            }
            Op::SshHostRemove { host_id } => {
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!("remove SSH host {host_id}"),
                        std::path::Path::new(&host_id),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                let mut list = core.ssh_hosts.lock().unwrap();
                let mut next = list.clone();
                let before = next.len();
                next.retain(|h| h.id != host_id);
                ensure!(next.len() != before, "unknown SSH host");
                if let Some(paths) = &core.config.paths {
                    paths.save_ssh_hosts(&next)?;
                }
                *list = next;
                drop(list);
                core.remote_monitors.lock().unwrap().remove(&host_id);
                self.ssh_host_entries()
            }
            Op::SftpListDir { ssh_host_id, path } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                let (resolved, entries) = sftp::list_dir(profile, path).await?;
                Op::SftpEntries {
                    path: resolved,
                    entries,
                }
            }
            Op::SftpReadFile {
                ssh_host_id,
                path,
                max_bytes,
            } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                let (content, truncated) = sftp::read_file(profile, path, max_bytes).await?;
                Op::LocalFsContent { content, truncated }
            }
            Op::SftpWriteFile {
                ssh_host_id,
                path,
                content,
            } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!("sftp write {}:{}", profile.host, path),
                        std::path::Path::new(&path),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                let sha256 = sftp::write_file_atomic(profile, path, content).await?;
                Op::LocalFsSaved { sha256 }
            }
            Op::SftpMkdir { ssh_host_id, path } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!("sftp mkdir {}:{}", profile.host, path),
                        std::path::Path::new(&path),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                sftp::mkdir(profile, path).await?;
                Op::Ack
            }
            Op::SftpRename {
                ssh_host_id,
                from_path,
                to_path,
            } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!("sftp rename {}:{} -> {}", profile.host, from_path, to_path),
                        std::path::Path::new(&to_path),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                sftp::rename(profile, from_path, to_path).await?;
                Op::Ack
            }
            Op::SftpRemove { ssh_host_id, path } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!("sftp remove {}:{}", profile.host, path),
                        std::path::Path::new(&path),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                sftp::remove(profile, path).await?;
                Op::Ack
            }
            Op::SftpDiff {
                ssh_host_id,
                path,
                content,
            } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                let (revision, unified_diff) =
                    sftp::diff_preview(profile, path.clone(), content).await?;
                Op::LocalFsDiffPreview {
                    path,
                    unified_diff,
                    revision,
                }
            }
            Op::SshGitStatus { ssh_host_id, cwd } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                ssh::ssh_git_status(&profile, &cwd).await?
            }
            Op::SshGitDiff {
                ssh_host_id,
                cwd,
                path,
            } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                ssh::ssh_git_diff(&profile, &cwd, path.as_deref()).await?
            }
            Op::SshExec {
                ssh_host_id,
                cwd,
                command,
                timeout_ms,
            } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!("ssh exec {}: {}", profile.host, command),
                        std::path::Path::new(&cwd),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                ssh::ssh_exec(&profile, &cwd, &command, timeout_ms).await?
            }
            Op::MonitorQuery {
                ssh_host_id,
                include_disk,
            } => {
                let snapshot = if let Some(ssh_id) = ssh_host_id {
                    let profile = self.resolve_ssh_host(&ssh_id)?;
                    let target = ssh::monitor_target(&profile)?;
                    let monitor = {
                        let mut map = core.remote_monitors.lock().unwrap();
                        let needs_new = map
                            .get(&profile.id)
                            .is_none_or(|m| m.lock().unwrap().target() != &target);
                        if needs_new {
                            let created = Arc::new(Mutex::new(RemoteMonitor::new(target)));
                            map.insert(profile.id.clone(), created.clone());
                            created
                        } else {
                            map.get(&profile.id).unwrap().clone()
                        }
                    };
                    tokio::task::spawn_blocking(move || {
                        monitor.lock().unwrap().sample(include_disk)
                    })
                    .await??
                } else {
                    let monitor = core.local_monitor.clone();
                    tokio::task::spawn_blocking(move || {
                        monitor.lock().unwrap().sample(include_disk)
                    })
                    .await??
                };
                Op::MonitorSnapshot(MonitorData {
                    cpu_percent: snapshot.cpu_percent,
                    cores: snapshot.cores,
                    mem_used_bytes: snapshot.mem_used_bytes,
                    mem_total_bytes: snapshot.mem_total_bytes,
                    disk_used_bytes: snapshot.disk_used_bytes,
                    disk_total_bytes: snapshot.disk_total_bytes,
                    disk_mount: snapshot.disk_mount,
                    net_down_bps: snapshot.net_down_bps,
                    net_up_bps: snapshot.net_up_bps,
                    top_processes: snapshot
                        .top_processes
                        .into_iter()
                        .map(|p| ProcessMetric {
                            pid: p.pid,
                            name: p.name,
                            cpu_percent: p.cpu_percent,
                            memory_bytes: p.memory_bytes,
                        })
                        .collect(),
                    latency_ms: snapshot.latency_ms,
                    sampled_at_ms: snapshot.sampled_at_ms,
                })
            }
            Op::AcpSpawn {
                agent,
                cwd,
                resume_session,
                ssh_host_id,
            } => {
                let (config, mcp_servers) = {
                    let defs = core.definitions.lock().unwrap();
                    let config = defs
                        .acp_agents
                        .get(&agent)
                        .context("unknown agent")?
                        .clone();
                    (config, defs.mcp_servers.clone())
                };
                let (launch_cwd, ssh_host, remote_cwd) = if let Some(ssh_id) = ssh_host_id {
                    let profile = self.resolve_ssh_host(&ssh_id)?;
                    if origin == Origin::Hub {
                        self.confirm_program(
                            &format!("ssh harness {} on {}", agent, profile.host),
                            std::path::Path::new(&cwd),
                        )
                        .await?;
                        self.authorize(origin)?;
                    }
                    (std::path::PathBuf::from(&cwd), Some(profile), Some(cwd))
                } else {
                    (self.cwd(&cwd)?, None, None)
                };
                core.acp
                    .spawn(
                        Launch {
                            agent,
                            cwd: launch_cwd,
                            ssh_host,
                            remote_cwd,
                            bus: core.bus.scoped(origin),
                            origin,
                            policy: core.policy.subscribe(),
                            resume: resume_session,
                            mcp_servers,
                        },
                        config,
                        id.into(),
                    )
                    .await?
            }
            Op::SubagentSpawn {
                parent_session_id,
                agent,
                cwd,
                prompt,
                isolate_worktree,
                worktree_name,
            } => {
                self.spawn_subagent(
                    origin,
                    id,
                    parent_session_id,
                    agent,
                    cwd,
                    prompt,
                    isolate_worktree,
                    worktree_name,
                )
                .await?
            }
            Op::AcpPrompt {
                session_id,
                blocks,
                delivery,
            } => {
                core.acp.prompt(session_id, id.into(), blocks, delivery)?;
                Op::Ack
            }
            Op::AcpSetMode {
                session_id,
                mode_id,
            } => {
                core.acp.control(session_id, id, Control::Mode(mode_id))?;
                Op::Ack
            }
            Op::AcpSetConfig {
                session_id,
                option_id,
                value_id,
            } => {
                core.acp
                    .control(session_id, id, Control::Config(option_id, value_id))?;
                Op::Ack
            }
            Op::AcpSetModel {
                session_id,
                model_id,
                provider,
            } => {
                core.acp
                    .control(session_id, id, Control::Model(model_id, provider))?;
                Op::Ack
            }
            Op::AcpSetThinking { session_id, level } => {
                core.acp.control(session_id, id, Control::Thinking(level))?;
                Op::Ack
            }
            Op::AcpCompact {
                session_id,
                instructions,
            } => {
                core.acp
                    .control(session_id, id, Control::Compact(instructions))?;
                Op::Ack
            }
            Op::AcpDecide {
                session_id,
                request_id,
                chosen_option_id,
            } => {
                core.acp
                    .decide(session_id, &request_id, &chosen_option_id, origin)?;
                core.bus.approvals.remove(&request_id);
                Op::Ack
            }
            Op::AcpClose { session_id } => {
                core.acp.close(session_id)?;
                core.bus.approvals.clear_session(session_id);
                Op::Ack
            }
            Op::AcpCancel { session_id } => {
                core.acp.cancel(session_id)?;
                core.bus.approvals.clear_session(session_id);
                Op::Ack
            }
            Op::BotTurnStart {
                thread_id,
                provider_id,
                model,
                messages,
                max_output_tokens,
                parse_think_tags,
                tools,
                system_prompt,
                temperature,
                reasoning_effort,
                thinking_budget_tokens,
            } => {
                ensure!(
                    origin == Origin::Local,
                    "local providers are not exposed to the hub"
                );
                let (provider, fallbacks) = {
                    ensure!(
                        model.fallback_targets.len() <= 16,
                        "too many fallback targets"
                    );
                    let providers = core.providers.lock().unwrap();
                    let find = |id: &str| providers.iter().find(|p| p.provider_id == id).cloned();
                    (
                        find(&provider_id).context("unknown local provider")?,
                        model
                            .fallback_targets
                            .into_iter()
                            .filter_map(|t| Some((find(&t.provider_id)?, t.model)))
                            .collect::<Vec<_>>(),
                    )
                };
                let mut thread = CanonicalThread {
                    id: thread_id,
                    title: String::new(),
                    messages,
                };
                let client = core.client.clone();
                let savings = core.savings.clone();
                let turns = core.turns.clone();
                let (tx, rx) = oneshot::channel();
                {
                    let mut active = turns.lock().unwrap();
                    ensure!(!active.contains_key(&thread_id), "turn already active");
                    active.insert(thread_id, Some(tx));
                }
                let bus = core.bus.scoped(origin);
                let id = id.to_owned();
                tokio::spawn(async move {
                    let emit = |event| bus.emit(&id, Op::BotEvent { thread_id, event });
                    let stream = async {
                        let ledger = negiko_toksave::TokenSavingsLedger::default();
                        ledger.merge(negiko_toksave::project_observations(&mut thread.messages));
                        let started = std::time::Instant::now();
                        let (tools, schema_saved) =
                            negiko_toksave::project_tools(tools, &thread.messages);
                        if schema_saved > 0 {
                            ledger.record_source(
                                "lazy_schema",
                                schema_saved,
                                0,
                                false,
                                started.elapsed().as_micros() as u64,
                            );
                        }
                        let mut delta = ledger.snapshot();
                        let mut req = LlmRequest::new(&model.model, &thread);
                        req.previous_response_id = model.previous_response_id.as_deref();
                        req.max_output_tokens = max_output_tokens;
                        req.parse_think_tags = parse_think_tags;
                        req.tools = tools.into_iter().map(Into::into).collect();
                        req.system_prompt = system_prompt;
                        req.temperature = temperature;
                        req.reasoning_effort = reasoning_effort;
                        req.thinking_budget_tokens = thinking_budget_tokens;
                        let primary = negiko_llm::TurnTarget {
                            provider: &provider,
                            model: req.model,
                            cap: None,
                        };
                        let targets: Vec<_> = fallbacks
                            .iter()
                            .map(|(provider, model)| negiko_llm::TurnTarget {
                                provider,
                                model,
                                cap: None,
                            })
                            .collect();
                        let (selected, events) = client
                            .stream_turn_with_fallbacks(&req, primary, &targets)
                            .await;
                        let mut events = events?;
                        while let Some(mut event) = events.try_next().await? {
                            if let UnifiedEvent::TurnCompleted { usage, .. } = &mut event {
                                if let Some(u) = usage {
                                    u.saved_input_tokens = delta.total_saved_tokens();
                                    delta.provider_cache_read_tokens = u.cache_read_input_tokens;
                                    delta.provider_cache_write_tokens =
                                        u.cache_creation_input_tokens;
                                    delta.provider_uncached_input_tokens =
                                        if selected.provider.protocol
                                            == negiko_protocol::WireProtocol::AnthropicMessages
                                        {
                                            u.input_tokens
                                        } else {
                                            u.input_tokens.saturating_sub(u.cache_read_input_tokens)
                                        };
                                }
                                savings.record(Some(thread_id), delta.clone()).await;
                            }
                            emit(event);
                        }
                        Ok::<_, negiko_llm::LlmError>(())
                    };
                    tokio::select! {
                        result=stream=>if let Err(e)=result {emit(UnifiedEvent::Error{code:"llm".into(),message:e.to_string()});},
                        _=rx=>emit(UnifiedEvent::TurnCompleted{response_id:None,usage:None,stop_reason:"cancelled".into()}),
                    }
                    turns.lock().unwrap().remove(&thread_id);
                });
                Op::Ack
            }
            Op::BotTurnCancel { thread_id } => {
                if origin != Origin::Local {
                    bail!("not a local client");
                }
                let mut turns = core.turns.lock().unwrap();
                let sender = turns
                    .get_mut(&thread_id)
                    .and_then(Option::take)
                    .context("no active turn")?;
                let _ = sender.send(());
                Op::Ack
            }
            Op::LocalStudioSessionsList
            | Op::LocalStudioSessionGet { .. }
            | Op::LocalStudioSessionUpsert { .. }
            | Op::LocalStudioSessionDelete { .. } => {
                ensure!(origin == Origin::Local, "studio history is local only");
                let dir = core
                    .config
                    .paths
                    .as_ref()
                    .context("studio history requires a config directory")?
                    .directory
                    .clone();
                tokio::task::spawn_blocking(move || studio::dispatch(&dir, op)).await??
            }
            Op::LocalConfigGet => self.config_state(),
            Op::LocalAgentUpsert { .. }
            | Op::LocalAgentRemove { .. }
            | Op::LocalRecipeUpsert { .. }
            | Op::LocalRecipeRemove { .. }
            | Op::LocalMcpUpsert { .. }
            | Op::LocalMcpRemove { .. } => {
                if origin == Origin::Hub {
                    self.check_vault_edit(&op)?;
                }
                self.edit_definitions(origin, op).await?
            }
            op @ (Op::LocalMcpResourcesList { .. }
            | Op::LocalMcpResourceRead { .. }
            | Op::LocalMcpPromptsList { .. }
            | Op::LocalMcpPromptGet { .. }
            | Op::LocalMcpProbe { .. }) => self.mcp_extra(origin, op).await?,
            Op::LocalMcpToolsList { server_id } => {
                let servers: Vec<_> = {
                    let defs = core.definitions.lock().unwrap();
                    if let Some(ref sid) = server_id {
                        let s = defs
                            .mcp_servers
                            .iter()
                            .find(|m| &m.id == sid && m.enabled)
                            .context("unknown MCP server")?
                            .clone();
                        vec![s]
                    } else {
                        defs.mcp_servers
                            .iter()
                            .filter(|m| m.enabled)
                            .cloned()
                            .collect()
                    }
                };
                let mut tools = Vec::new();
                for server in &servers {
                    tools.extend(mcp::list_tools(core.mcp.slot(origin, &server.id), server).await?);
                }
                Op::LocalMcpTools { tools }
            }
            Op::LocalMcpToolCall {
                server_id,
                tool_name,
                arguments,
            } => {
                ensure!(
                    tool_name != "computer_decide",
                    "computer decisions require a local operator"
                );
                if origin == Origin::Hub && tool_name.starts_with("computer_") {
                    ensure!(
                        self.security_mode() == SecurityMode::FullTrust,
                        "computer tools require FullTrust"
                    );
                }
                let server = core
                    .definitions
                    .lock()
                    .unwrap()
                    .mcp_servers
                    .iter()
                    .find(|m| m.id == server_id && m.enabled)
                    .context("unknown or disabled MCP server")?
                    .clone();
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!("MCP call {server_id}:{tool_name}"),
                        std::path::Path::new(&server_id),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                let (content, is_error) = mcp::call_tool(
                    core.mcp.slot(origin, &server.id),
                    &server,
                    &tool_name,
                    arguments,
                    &core.savings,
                )
                .await?;
                Op::LocalMcpToolResult { content, is_error }
            }
            Op::LocalWebFetch { url } => {
                let page = core.web.fetch_url(&url).await?;
                Op::LocalWebFetched {
                    url: page.url,
                    title: page.title,
                    content: page.content,
                    truncated: page.truncated,
                }
            }
            Op::LocalWebSearch { query, max_results } => {
                let results = self
                    .web_search(&query, max_results, None, None, None)
                    .await?;
                Op::LocalWebSearchResults { results }
            }
            other => self.local(other, id, origin).await?,
        };
        Ok(Packet::control(id, reply))
    }
}
