//! Common CLI session registry. A LocalSet per process keeps the !Send ACP SDK
//! and Pi JSONL state isolated; no session lock is held across an await.
use crate::{
    Bus, Origin, Policy,
    config::{AgentConfig, enriched_path},
};
use anyhow::{Context, Result, ensure};
use negiko_protocol::{
    AgentDriver, CliSessionState, ContentBlock, ControlOp as Op, McpServerDefinition,
    PermissionKind as Kind, PermissionOption, PromptDelivery, SshHostProfile,
    UnifiedEvent as Event,
};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    path::PathBuf,
    process::Stdio,
    rc::Rc,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    process::Command,
    sync::{mpsc, oneshot, watch},
    task::LocalSet,
};
use uuid::Uuid;

struct Pending {
    options: Vec<PermissionOption>,
    reply: oneshot::Sender<(PermissionOption, Origin)>,
}
type Requests = Arc<Mutex<HashMap<String, Pending>>>;
pub(super) enum Action {
    Prompt(String, Vec<ContentBlock>, PromptDelivery),
    Control(String, Control),
    Cancel,
}
pub(super) enum Control {
    Mode(String),
    Model(String, Option<String>),
    Thinking(String),
    Config(String, String),
    Compact(Option<String>),
}
pub(super) struct Launch {
    pub agent: String,
    pub cwd: PathBuf,
    pub ssh_host: Option<SshHostProfile>,
    pub remote_cwd: Option<String>,
    pub bus: Bus,
    pub origin: Origin,
    pub policy: watch::Receiver<Policy>,
    pub resume: Option<String>,
    pub mcp_servers: Vec<McpServerDefinition>,
}
struct Session {
    tx: mpsc::Sender<Action>,
    requests: Requests,
}
pub(super) struct CliHost {
    ptys: crate::PtyManager,
    sessions: Arc<Mutex<HashMap<Uuid, Session>>>,
}
impl CliHost {
    pub fn new(ptys: crate::PtyManager) -> Self {
        Self {
            ptys,
            sessions: Default::default(),
        }
    }
    pub async fn spawn(&self, launch: Launch, config: AgentConfig, id: String) -> Result<Op> {
        let ptys = self.ptys.scoped(launch.origin);
        let sid = Uuid::new_v4();
        let driver = config.driver;
        let (tx, rx) = mpsc::channel(16);
        let (ready, started) = oneshot::channel();
        let requests = Requests::default();
        let auth = crate::askpass::current();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        {
            let mut registry = self.sessions.lock().unwrap();
            let sessions = Arc::downgrade(&self.sessions);
            let session = Session {
                tx,
                requests: requests.clone(),
            };
            std::thread::Builder::new()
                .name(format!("cli-{sid}"))
                .spawn(move || {
                    let host = Rc::new(Host {
                        ptys,
                        auth,
                        askpass: RefCell::default(),
                        sid,
                        launch,
                        requests,
                        id: RefCell::new(id.clone()),
                        grants: RefCell::default(),
                        state: RefCell::new(CliSessionState {
                            driver,
                            ..Default::default()
                        }),
                        ready: RefCell::new(Some(ready)),
                    });
                    let result = LocalSet::new().block_on(&runtime, async {
                        match driver {
                            AgentDriver::Acp => {
                                crate::acp_host::run(host.clone(), config, rx).await
                            }
                            AgentDriver::PiRpc => {
                                crate::pi_host::run(host.clone(), config, rx).await
                            }
                        }
                    });
                    if let Some(sessions) = sessions.upgrade() {
                        sessions.lock().unwrap().remove(&sid);
                    }
                    let reason = result
                        .err()
                        .map(|e| format!("{e:#}"))
                        .unwrap_or_else(|| "connection closed".into());
                    if let Some(ready) = host.ready.take() {
                        let _ = ready.send(Err(anyhow::anyhow!(reason)));
                    } else {
                        host.bus.emit(
                            &id,
                            Op::AcpClosed {
                                session_id: sid,
                                reason,
                            },
                        );
                    }
                })?;
            registry.insert(sid, session);
        }
        match tokio::time::timeout(Duration::from_secs(30), started).await {
            Ok(Ok(result)) => Ok(Op::AcpSpawned {
                session_id: sid,
                driver,
                external_session_id: result?,
            }),
            _ => {
                self.sessions.lock().unwrap().remove(&sid);
                anyhow::bail!("CLI agent failed to initialize or timed out")
            }
        }
    }
    pub fn prompt(
        &self,
        sid: Uuid,
        id: String,
        blocks: Vec<ContentBlock>,
        delivery: PromptDelivery,
    ) -> Result<()> {
        ensure!(
            !blocks.is_empty()
                && blocks
                    .iter()
                    .all(|b| matches!(b, ContentBlock::Text { .. } | ContentBlock::Image { .. })),
            "CLI prompt must contain text or images"
        );
        self.send(sid, Action::Prompt(id, blocks, delivery))
    }
    pub fn control(&self, sid: Uuid, id: &str, control: Control) -> Result<()> {
        self.send(sid, Action::Control(id.into(), control))
    }
    pub fn cancel(&self, sid: Uuid) -> Result<()> {
        self.send(sid, Action::Cancel)
    }
    fn send(&self, sid: Uuid, action: Action) -> Result<()> {
        self.sessions
            .lock()
            .unwrap()
            .get(&sid)
            .context("unknown CLI session")?
            .tx
            .try_send(action)
            .map_err(|_| anyhow::anyhow!("CLI session busy or closed"))
    }
    pub fn decide(&self, sid: Uuid, key: &str, chosen: &str, origin: Origin) -> Result<()> {
        let sessions = self.sessions.lock().unwrap();
        let mut requests = sessions
            .get(&sid)
            .context("unknown CLI session")?
            .requests
            .lock()
            .unwrap();
        let pending = requests.get(key).context("decision no longer pending")?;
        let option = pending
            .options
            .iter()
            .find(|o| o.id == chosen)
            .context("invalid permission option")?
            .clone();
        let pending = requests.remove(key).context("already decided")?;
        pending
            .reply
            .send((option, origin))
            .map_err(|_| anyhow::anyhow!("permission cancelled"))
    }
    pub fn close(&self, sid: Uuid) -> Result<()> {
        // Drop the last sender: run() exits even if blocked on an outstanding permission.
        self.sessions
            .lock()
            .unwrap()
            .remove(&sid)
            .context("unknown CLI session")?;
        Ok(())
    }
    pub fn shutdown(&self) {
        self.sessions.lock().unwrap().clear();
    }
}

type Ready = oneshot::Sender<Result<Option<String>>>;
pub(super) struct Host {
    pub ptys: crate::PtyManager,
    auth: Option<crate::askpass::Channel>,
    askpass: RefCell<Option<crate::askpass::Guard>>,
    pub sid: Uuid,
    launch: Launch,
    requests: Requests,
    pub id: RefCell<String>,
    pub state: RefCell<CliSessionState>,
    ready: RefCell<Option<Ready>>,
    grants: RefCell<HashSet<String>>,
}
impl std::ops::Deref for Host {
    type Target = Launch;
    fn deref(&self) -> &Launch {
        &self.launch
    }
}
impl Host {
    pub fn command(&self, cfg: AgentConfig) -> Result<Command> {
        if let Some(profile) = &self.ssh_host {
            let remote_dir = self
                .remote_cwd
                .as_deref()
                .unwrap_or_else(|| self.cwd.to_str().unwrap_or("."));
            let (program, mut args) = crate::ssh::remote_harness_args(profile, remote_dir, &cfg)?;
            let mut cmd = Command::new(program);
            self.askpass.replace(crate::askpass::install(
                cmd.as_std_mut(),
                &mut args,
                &profile.id,
                self.auth.clone(),
            )?);
            cmd.args(args)
                .env("PATH", enriched_path())
                .kill_on_drop(true)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped());
            return Ok(cmd);
        }
        let mut cmd = Command::new(cfg.command);
        cmd.args(cfg.args)
            .env("PATH", enriched_path())
            .envs(cfg.env)
            .current_dir(&self.cwd)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        Ok(cmd)
    }
    pub fn initialized(&self) -> Result<()> {
        self.askpass.take();
        self.publish();
        self.ready
            .take()
            .context("already started")?
            .send(Ok(self.state.borrow().external_session_id.clone()))
            .map_err(|_| anyhow::anyhow!("spawn cancelled"))
    }
    pub fn publish(&self) {
        self.event(Event::SessionState {
            state: Box::new(self.state.borrow().clone()),
        });
    }
    pub fn clear_requests(&self) {
        self.requests.lock().unwrap().clear();
    }
    pub fn start_turn(&self) {
        self.event(Event::TurnStarted {
            turn_id: Uuid::new_v4(),
            provider_or_agent: self.agent.clone(),
        });
    }
    pub fn reject(&self, id: &str, message: impl ToString) {
        self.bus.emit(
            id,
            Op::Error {
                code: "cli".into(),
                message: message.to_string(),
            },
        );
    }
    pub fn event(&self, event: Event) {
        if let Event::TurnCompleted {
            usage: Some(usage), ..
        } = &event
        {
            // Pi reports input, cacheRead and cacheWrite as disjoint buckets.
            let delta = negiko_protocol::TokenSavingsSnapshot {
                provider_uncached_input_tokens: usage.input_tokens,
                provider_cache_read_tokens: usage.cache_read_input_tokens,
                provider_cache_write_tokens: usage.cache_creation_input_tokens,
                ..Default::default()
            };
            self.bus.savings.record_external(self.sid, delta);
        }
        self.bus.emit(
            &self.id.borrow(),
            Op::AcpEvent {
                session_id: self.sid,
                event,
            },
        );
    }
    pub async fn ask(
        &self,
        scope: String,
        title: String,
        detail: String,
        options: Vec<PermissionOption>,
    ) -> Result<PermissionOption> {
        if self.grants.borrow().contains(&scope)
            && let Some(option) = options.iter().find(|o| o.kind == Kind::AllowSession)
        {
            return Ok(option.clone());
        }
        ensure!(!options.is_empty(), "no permission options");
        let request_id = Uuid::new_v4().to_string();
        let (reply, rx) = oneshot::channel();
        self.requests.lock().unwrap().insert(
            request_id.clone(),
            Pending {
                options: options.clone(),
                reply,
            },
        );
        self.event(Event::PermissionRequired {
            request_id: request_id.clone(),
            session_id: self.sid,
            title,
            detail,
            options,
        });
        let (selected, by) = rx.await.context("permission cancelled")?;
        if selected.kind == Kind::AllowSession {
            self.grants.borrow_mut().insert(scope);
        }
        self.event(Event::PermissionResolved {
            request_id,
            chosen_option_id: selected.id.clone(),
            decided_by: by.label().into(),
        });
        Ok(selected)
    }
}
