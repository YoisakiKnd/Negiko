#![forbid(unsafe_code)]
//! Local middleware shared by the desktop app and headless daemon.
pub mod acp_host;
pub mod config;
pub mod hub_connector;
pub mod local_ops;
pub mod pty_manager;

mod transport;
use acp_host::AcpHost;
use anyhow::{Context, Result, bail, ensure};
use config::NodeConfig;
use futures_util::TryStreamExt;
use local_ops::{DenyUnlisted, LocalConfirmation, canonical_dir};
use negiko_llm::{LlmClient, LlmRequest};
use negiko_protocol::{
    BinaryFrame, CanonicalThread, ControlFrame, ControlOp as Op, FrameKind, NodeSummary,
    SecurityMode, UnifiedEvent,
};
use pty_manager::PtyManager;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::{broadcast, oneshot};
use uuid::Uuid;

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
    fn control(id: &str, payload: Op) -> Self {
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
    fn error(id: &str, error: impl std::fmt::Display) -> Self {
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
    local: broadcast::Sender<Packet>,
    hub: Option<broadcast::Sender<Packet>>,
}
impl Bus {
    /// Local observers may follow remote sessions, never the reverse.
    fn scoped(&self, origin: Origin) -> Self {
        Self {
            local: self.local.clone(),
            hub: match origin {
                Origin::Local => None,
                Origin::Hub => self.hub.clone(),
            },
        }
    }
    fn send(&self, packet: Packet) {
        if let Some(hub) = &self.hub {
            let _ = hub.send(packet.clone());
        }
        let _ = self.local.send(packet);
    }
    fn emit(&self, id: &str, payload: Op) {
        self.send(Packet::control(id, payload));
    }
}

struct Core {
    config: NodeConfig,
    confirm: Arc<dyn LocalConfirmation>,
    bus: Bus,
    ptys: PtyManager,
    acp: AcpHost,
    client: LlmClient,
    turns: Arc<Mutex<HashMap<Uuid, Option<oneshot::Sender<()>>>>>,
}
impl Drop for Core {
    fn drop(&mut self) {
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
        mut config: NodeConfig,
        confirm: Arc<dyn LocalConfirmation>,
    ) -> Result<Self> {
        for root in &mut config.allowed_roots {
            *root = canonical_dir(root)?;
        }
        let bus = Bus {
            local: broadcast::channel(512).0,
            hub: Some(broadcast::channel(512).0),
        };
        Ok(Self(Arc::new(Core {
            config,
            confirm,
            ptys: PtyManager::new(bus.clone()),
            acp: AcpHost::default(),
            bus,
            client: LlmClient::new()?,
            turns: Arc::default(),
        })))
    }
    pub fn subscribe(&self) -> broadcast::Receiver<Packet> {
        self.0.bus.local.subscribe()
    }
    pub fn summary(&self, node_id: String) -> NodeSummary {
        let cfg = &self.0.config;
        NodeSummary {
            node_id,
            display_name: cfg.node_name.clone(),
            os_info: std::env::consts::OS.into(),
            online: true,
            security_mode: cfg.security_mode,
            agents: cfg.acp_agents.keys().cloned().collect(),
            recipes: cfg.recipes.iter().map(|r| r.id.clone()).collect(),
            allowed_roots: cfg
                .allowed_roots
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
        }
    }
    fn authorize(&self, origin: Origin) -> Result<()> {
        ensure!(
            origin == Origin::Local || self.0.config.security_mode != SecurityMode::LocalOnly,
            "node is local only"
        );
        Ok(())
    }
    pub async fn input(&self, origin: Origin, bytes: &[u8]) -> Result<()> {
        self.authorize(origin)?;
        let frame = BinaryFrame::decode(bytes)?;
        ensure!(frame.kind == FrameKind::PtyStdin, "expected PTY stdin");
        self.0.ptys.write(frame.session_id, frame.payload).await
    }
    pub async fn request(&self, origin: Origin, frame: ControlFrame) -> Packet {
        match self.dispatch(origin, &frame.id, frame.payload).await {
            Ok(reply) => reply,
            Err(e) => Packet::error(&frame.id, e),
        }
    }
    async fn dispatch(&self, origin: Origin, id: &str, op: Op) -> Result<Packet> {
        self.authorize(origin)?;
        let core = &self.0;
        let reply = match op {
            Op::NodeList => Op::NodePresence {
                nodes: vec![self.summary("local".into())],
            },
            Op::NodePing { timestamp_ms } => Op::NodePong { timestamp_ms },
            Op::PtyOpen {
                cwd,
                program,
                args,
                rows,
                cols,
            } => {
                let cwd = self.cwd(&cwd)?;
                if origin == Origin::Hub {
                    self.confirm_program(program.as_deref().unwrap_or("default shell"), &cwd)
                        .await?;
                }
                let session_id = core
                    .ptys
                    .scoped(origin)
                    .open(cwd, program, args, (rows, cols), id.into(), None)
                    .await?;
                Op::PtyOpened { session_id }
            }
            Op::PtyResize {
                session_id,
                rows,
                cols,
            } => {
                core.ptys.resize(session_id, rows, cols)?;
                Op::Ack
            }
            Op::PtyClose { session_id } => {
                core.ptys.close(session_id)?;
                Op::Ack
            }
            Op::PtySnapshotRequest { session_id } => {
                return Ok(core.ptys.snapshot(session_id, None)?.0);
            }
            Op::AcpSpawn { agent, cwd } => {
                let config = core
                    .config
                    .acp_agents
                    .get(&agent)
                    .context("unknown agent")?
                    .clone();
                let session_id = core
                    .acp
                    .spawn(
                        agent,
                        config,
                        self.cwd(&cwd)?,
                        core.bus.scoped(origin),
                        id.into(),
                    )
                    .await?;
                Op::AcpSpawned { session_id }
            }
            Op::AcpPrompt { session_id, blocks } => {
                core.acp.prompt(session_id, id.into(), blocks)?;
                Op::Ack
            }
            Op::AcpDecide {
                session_id,
                request_id,
                chosen_option_id,
            } => {
                core.acp
                    .decide(session_id, &request_id, &chosen_option_id, origin)?;
                Op::Ack
            }
            Op::AcpCancel { session_id } => {
                core.acp.cancel(session_id)?;
                Op::Ack
            }
            Op::BotTurnStart {
                thread_id,
                provider_id,
                model,
                messages,
                max_output_tokens,
                parse_think_tags,
            } => {
                ensure!(
                    origin == Origin::Local,
                    "local providers are not exposed to the hub"
                );
                let provider = core
                    .config
                    .providers
                    .iter()
                    .find(|p| p.provider_id == provider_id)
                    .context("unknown local provider")?
                    .clone();
                let thread = CanonicalThread {
                    id: thread_id,
                    title: String::new(),
                    messages,
                };
                let client = core.client.clone();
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
                        let mut req = LlmRequest::new(&model, &thread);
                        req.max_output_tokens = max_output_tokens;
                        req.parse_think_tags = parse_think_tags;
                        let mut events = client
                            .stream_turn(
                                &provider,
                                provider.api_key.as_deref().unwrap_or_default(),
                                &req,
                            )
                            .await?;
                        while let Some(event) = events.try_next().await? {
                            emit(event);
                        }
                        Ok::<_, negiko_llm::LlmError>(())
                    };
                    tokio::select! {
                        result=stream=>if let Err(e)=result {emit(UnifiedEvent::Error{code:"llm".into(),message:e.to_string()});},
                        _=rx=>emit(UnifiedEvent::TurnCompleted{usage:None,stop_reason:"cancelled".into()}),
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
            other => self.local(other, id, origin).await?,
        };
        Ok(Packet::control(id, reply))
    }
}
