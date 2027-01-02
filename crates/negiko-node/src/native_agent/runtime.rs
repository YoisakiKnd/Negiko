//! One task per native PTY serializes observations, hook notices and decisions.
//! It owns neither Core nor an open terminal handle: dropping the node still
//! shuts down the pool, and the pool's exit event tears down the listener.
use super::{
    RunState, Source, Tracker, Transition,
    catalog::{self, Tui},
    notify::{HookState, Listener},
    observer::Observer,
    recognizers::Rules,
};
use crate::{
    Bus, NodeHandle, Origin, Packet,
    pty_manager::{PtyManager, PtyOpenOptions},
    ssh,
};
use anyhow::{Context, Result, bail, ensure};
use negiko_protocol::{
    AgentDriverMode, AgentStateInfo, BinaryFrame, ControlOp as Op, NativeAgentInfo, PtySessionInfo,
    PtySessionKind,
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{broadcast, mpsc, oneshot, watch};
use uuid::Uuid;

#[derive(Clone, Copy)]
enum Lifecycle {
    Size(u16, u16),
    Exit(bool),
}
struct Decision {
    allow: bool,
    revision: u64,
    reply: oneshot::Sender<Result<()>>,
}
struct Entry {
    info: AgentStateInfo,
    origin: Origin,
    ssh_host_id: Option<String>,
    lifecycle: watch::Sender<Lifecycle>,
    decisions: mpsc::Sender<Decision>,
}

#[derive(Default)]
struct Index {
    active: HashMap<Uuid, Entry>,
    versions: HashMap<String, String>,
}
#[derive(Clone, Default)]
pub(crate) struct Registry(Arc<Mutex<Index>>);

impl Registry {
    fn list(&self, origin: Origin) -> Vec<AgentStateInfo> {
        let mut agents: Vec<_> = self
            .0
            .lock()
            .unwrap()
            .active
            .values()
            .filter(|s| {
                s.info.pty_session_id.is_some() && (origin == Origin::Local || s.origin == origin)
            })
            .map(|s| s.info.clone())
            .collect();
        agents.sort_by_key(|s| (s.updated_at_ms, s.agent_session_id));
        agents
    }

    // open_with runs the SSH client locally. Report the remote directory and
    // profile, not the process cwd of the local ssh binary.
    pub(crate) fn decorate(&self, session: &mut PtySessionInfo) {
        if session.kind == PtySessionKind::AgentNative
            && let Some(id) = session.owner_agent_session_id
            && let Some(entry) = self.0.lock().unwrap().active.get(&id)
            && entry.ssh_host_id.is_some()
        {
            session.ssh_host_id.clone_from(&entry.ssh_host_id);
            if session.cwd.is_empty() {
                session.cwd.clone_from(&entry.info.cwd);
            }
        }
    }
    pub(crate) fn observe_pty(&self, session: &mut PtySessionInfo) {
        self.decorate(session);
        if session.exited
            && session.kind == PtySessionKind::AgentNative
            && let Some(id) = session.owner_agent_session_id
            && let Some(entry) = self.0.lock().unwrap().active.get(&id)
        {
            entry
                .lifecycle
                .send_replace(Lifecycle::Exit(session.exit_code == Some(0)));
        }
    }
    pub(crate) fn resize(&self, pty: Uuid, rows: u16, cols: u16) {
        if let Some(entry) = self
            .0
            .lock()
            .unwrap()
            .active
            .values()
            .find(|s| s.info.pty_session_id == Some(pty))
        {
            entry.lifecycle.send_modify(|l| {
                if matches!(l, Lifecycle::Size(..)) {
                    *l = Lifecycle::Size(rows, cols)
                }
            });
        }
    }
}

impl NodeHandle {
    fn native_definitions(&self) -> Vec<Tui> {
        self.0
            .definitions
            .lock()
            .unwrap()
            .acp_agents
            .iter()
            .filter_map(|(id, a)| {
                let (command, args) = if let Some(cmd) = a.tui_command.clone() {
                    (cmd, a.tui_args.clone())
                } else {
                    let builtin_cmd = match id.as_str() {
                        "claude" | "claude-code" => Some("claude"),
                        "codex" => Some("codex"),
                        "gemini" => Some("gemini"),
                        _ => None,
                    }?;
                    (builtin_cmd.to_owned(), Vec::new())
                };
                Some(Tui {
                    id: id.clone(),
                    label: a.label.clone(),
                    command,
                    args,
                    env: a.env.clone(),
                })
            })
            .collect()
    }

    pub(crate) async fn native_decide(
        &self,
        id: Uuid,
        allow: bool,
        signed_at: Option<i64>,
    ) -> Result<()> {
        let (reply, done) = oneshot::channel();
        {
            let index = self.0.bus.native.0.lock().unwrap();
            let entry = index.active.get(&id).context("unknown native agent")?;
            ensure!(
                entry.info.state == RunState::WaitingApproval,
                "no pending agent approval"
            );
            let revision = entry.info.updated_at_ms;
            if let Some(timestamp) = signed_at {
                ensure!(timestamp >= revision as i64, "stale mobile decision");
            }
            entry
                .decisions
                .try_send(Decision {
                    allow,
                    revision,
                    reply,
                })
                .map_err(|_| anyhow::anyhow!("decision busy or expired"))?;
        }
        tokio::time::timeout(Duration::from_secs(2), done)
            .await
            .context("agent decision timed out")?
            .context("agent exited")?
    }

    pub(crate) async fn native_request(&self, origin: Origin, id: &str, op: Op) -> Result<Op> {
        let registry = &self.0.bus.native;
        match op {
            Op::AgentNativeCatalog => {
                let probes = catalog::catalog(self.native_definitions()).await;
                let mut index = registry.0.lock().unwrap();
                index.versions.clear();
                let agents = probes
                    .into_iter()
                    .map(|p| {
                        if let Some(version) = &p.version {
                            index
                                .versions
                                .insert(p.tui.command.clone(), version.clone());
                        }
                        let default_mode = if p.tui.default_native() {
                            AgentDriverMode::NativePty
                        } else {
                            AgentDriverMode::Structured
                        };
                        NativeAgentInfo {
                            id: p.tui.id,
                            label: p.tui.label,
                            available: p.available,
                            version: p.version,
                            default_mode,
                        }
                    })
                    .collect();
                Ok(Op::AgentNativeCatalogState { agents })
            }
            Op::AgentStateList => Ok(Op::AgentStates {
                agents: registry.list(origin),
            }),
            Op::AgentNativeDecide {
                agent_session_id,
                allow,
            } => {
                ensure!(
                    origin == Origin::Local,
                    "native decisions require a local operator or signed mobile approval"
                );
                self.native_decide(agent_session_id, allow, None).await?;
                Ok(Op::Ack)
            }
            Op::AgentNativeSpawn {
                agent,
                mut cwd,
                ssh_host_id,
                rows,
                cols,
                initial_prompt,
                isolate_worktree,
                worktree_name,
            } => {
                let mut definitions = catalog::definitions(self.native_definitions());
                let key = if agent == "claude-code" && !definitions.contains_key(&agent) {
                    "claude"
                } else {
                    &agent
                };
                let tui = definitions.remove(key).context("unknown native agent")?;
                ensure!(
                    !tui.command.trim().is_empty()
                        && !tui.command.starts_with('-')
                        && !tui.command.contains(char::is_control)
                        && tui.args.iter().all(|s| !s.contains('\0')),
                    "invalid native command"
                );
                let initial_prompt = initial_prompt.filter(|p| !p.trim().is_empty());
                if let Some(prompt) = &initial_prompt {
                    ensure!(
                        prompt.len() <= 16384
                            && !prompt.chars().any(|c| c.is_control() && c != '\n'),
                        "invalid initial prompt"
                    );
                }
                ensure!(
                    !isolate_worktree || ssh_host_id.is_none(),
                    "remote worktree isolation is unsupported"
                );
                let screen = Observer::new(rows, cols)?;
                let agent_session_id = Uuid::new_v4();
                let mut local_dir = None;
                let (program, args, listener) = if let Some(host) = &ssh_host_id {
                    let profile = self.resolve_ssh_host(host)?;
                    if origin == Origin::Hub {
                        self.confirm_program(
                            &format!("ssh {}: {}", profile.host, tui.command),
                            Path::new(&cwd),
                        )
                        .await?;
                    }
                    let (program, args) = ssh_command(&profile, &cwd, &tui)?;
                    (program, args, None)
                } else {
                    let mut dir = self.cwd(&cwd)?;
                    if origin == Origin::Hub {
                        self.confirm_program(&tui.command, &dir).await?;
                        self.authorize(origin)?;
                    }
                    if isolate_worktree {
                        let name =
                            worktree_name.unwrap_or_else(|| format!("native-{agent_session_id}"));
                        dir = PathBuf::from(
                            self.create_worktree_info(origin, &cwd, &name, None)
                                .await?
                                .path,
                        );
                    }
                    cwd = dir.to_string_lossy().into_owned();
                    local_dir = Some(dir);
                    let (args, listener) = tui.prepare(agent_session_id, false, &helper()).await?;
                    (tui.command.clone(), args, listener)
                };
                self.authorize(origin)?;
                let version = if ssh_host_id.is_none() {
                    registry
                        .0
                        .lock()
                        .unwrap()
                        .versions
                        .get(&tui.command)
                        .cloned()
                } else {
                    None
                };
                let rules = Rules::load(&agent, version.as_deref())?;
                let (lifecycle, rx) = watch::channel(Lifecycle::Size(rows, cols));
                let (decisions, requests) = mpsc::channel(1);
                let info = AgentStateInfo {
                    agent_session_id,
                    agent,
                    cwd: cwd.clone(),
                    driver: AgentDriverMode::NativePty,
                    source: Source::Screen,
                    ..Default::default()
                };
                let mut extra_env = tui.env.clone();
                if let Some(l) = listener.as_ref() {
                    for (k, v) in &l.env {
                        extra_env.insert(k.clone(), v.clone());
                    }
                }
                let opts = PtyOpenOptions {
                    kind: PtySessionKind::AgentNative,
                    owner_agent_session_id: Some(agent_session_id),
                    title: Some(tui.label),
                    extra_env: extra_env.into_iter().collect(),
                    shell_integration: Some(false),
                };
                let mut worker = Worker {
                    bus: self.0.bus.scoped(origin),
                    ptys: self.0.ptys.scoped(origin),
                    request: id.into(),
                    info: info.clone(),
                    lifecycle: rx,
                    requests,
                    listener,
                    screen,
                    tracker: Tracker::new(rules),
                    initial_prompt,
                };
                // Register before launch: even a very short-lived PTY can emit
                // its exit inside open_with. Do not lose cleanup on disconnect.
                tokio::spawn(async move {
                    worker.bus.native.0.lock().unwrap().active.insert(
                        agent_session_id,
                        Entry {
                            info,
                            origin,
                            ssh_host_id,
                            lifecycle,
                            decisions,
                        },
                    );
                    let pty_session_id = worker
                        .ptys
                        .open_with(
                            local_dir,
                            Some(program),
                            args,
                            (rows, cols),
                            worker.request.clone(),
                            opts,
                        )
                        .await?;
                    worker.info.pty_session_id = Some(pty_session_id);
                    worker.bus.sessions.lock().unwrap().insert(pty_session_id);
                    let output = worker.ptys.subscribe_output(pty_session_id);
                    worker.publish(Transition::new(RunState::Starting, Source::Screen, None));
                    tokio::spawn(worker.run(pty_session_id, output.ok()));
                    Ok(Op::AgentNativeSpawned {
                        agent_session_id,
                        pty_session_id,
                        cwd,
                    })
                })
                .await?
            }
            _ => bail!("not a native agent operation"),
        }
    }
}

fn helper() -> String {
    let name = if cfg!(windows) {
        "negikod.exe"
    } else {
        "negikod"
    };
    std::env::current_exe()
        .ok()
        .map(|p| p.with_file_name(name))
        .filter(|p| p.is_file())
        .and_then(|p| p.into_os_string().into_string().ok())
        .unwrap_or_else(|| name.into())
}

fn ssh_command(
    profile: &negiko_protocol::SshHostProfile,
    cwd: &str,
    tui: &Tui,
) -> Result<(String, Vec<String>)> {
    let (program, mut args) = ssh::interactive_terminal_args(profile, "")?;
    let dir = cwd.trim();
    ensure!(
        !dir.contains(char::is_control) && !dir.starts_with('-'),
        "invalid remote directory"
    );
    let mut script = if matches!(dir, "" | "~" | ".") {
        String::new()
    } else {
        format!("cd {} && ", ssh::posix_single_quote(dir))
    };
    for (k, v) in &tui.env {
        ensure!(
            !k.is_empty()
                && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && !v.contains('\0'),
            "invalid remote native agent env"
        );
        script.push_str(&format!("{k}={} ", ssh::posix_single_quote(v)));
    }
    script.push_str("exec");
    for part in std::iter::once(&tui.command).chain(&tui.args) {
        script.push(' ');
        script.push_str(&ssh::posix_single_quote(part));
    }
    args.push(script);
    Ok((program, args))
}

struct Worker {
    bus: Bus,
    ptys: PtyManager,
    request: String,
    info: AgentStateInfo,
    lifecycle: watch::Receiver<Lifecycle>,
    requests: mpsc::Receiver<Decision>,
    listener: Option<Listener>,
    screen: Observer,
    tracker: Tracker,
    initial_prompt: Option<String>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        let id = self.info.agent_session_id;
        self.bus.native.0.lock().unwrap().active.remove(&id);
        self.bus.approvals.clear_session(id);
        if let Some(pty) = self.info.pty_session_id {
            self.bus.sessions.lock().unwrap().remove(&pty);
        }
    }
}

impl Worker {
    fn publish(&mut self, event: Transition) {
        self.info.state = event.state;
        self.info.source = event.source;
        self.info.prompt_excerpt = event.prompt_excerpt;
        self.info.updated_at_ms =
            (chrono::Utc::now().timestamp_millis() as u64).max(self.info.updated_at_ms + 1);
        if let Some(entry) = self
            .bus
            .native
            .0
            .lock()
            .unwrap()
            .active
            .get_mut(&self.info.agent_session_id)
        {
            entry.info.clone_from(&self.info);
        }
        self.bus.emit(
            &self.request,
            Op::AgentStateEvent {
                info: self.info.clone(),
            },
        );
    }

    async fn decide(&mut self, pty: Uuid, decision: &Decision) -> Result<()> {
        ensure!(
            decision.revision == self.info.updated_at_ms && !decision.reply.is_closed(),
            "expired agent decision"
        );
        let keys = self
            .tracker
            .decision_keys(&self.screen, decision.allow)
            .context("no matching live permission dialog")?;
        self.ptys.write(pty, keys).await?;
        let next = self.tracker.decided();
        self.publish(next);
        Ok(())
    }

    fn restore(&mut self, pty: Uuid, output: &broadcast::Receiver<Arc<[u8]>>) -> Result<()> {
        let (Packet::Binary(data), _) = self.ptys.snapshot(pty, Origin::Local, None)? else {
            bail!("no PTY snapshot")
        };
        // The tap publishes before the pool processes each chunk. Never
        // replay queued bytes over a snapshot that may already contain them.
        if output.is_empty() {
            self.screen.restore(BinaryFrame::decode(&data)?.payload)?;
        }
        Ok(())
    }

    async fn run(mut self, pty: Uuid, output: Option<broadcast::Receiver<Arc<[u8]>>>) {
        let result = if let Some(mut output) = output {
            self.observe(pty, &mut output).await
        } else {
            Ok(())
        };
        let success = matches!(*self.lifecycle.borrow(), Lifecycle::Exit(true));
        if result.is_err() && !matches!(*self.lifecycle.borrow(), Lifecycle::Exit(_)) {
            let _ = self.ptys.close(pty);
        }
        if let Some(event) = self.tracker.exited(success) {
            self.publish(event);
        }
    }

    async fn observe(
        &mut self,
        pty: Uuid,
        output: &mut broadcast::Receiver<Arc<[u8]>>,
    ) -> Result<()> {
        // Recover an immediate startup banner printed between exec and tap
        // subscription. If the process already exited, the lifecycle carries
        // its actual exit status even when there is no remaining grid.
        if output.is_empty() {
            self.restore(pty, output)?;
        }
        let mut tick = tokio::time::interval(Duration::from_millis(200));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            let mut hook = None;
            tokio::select! {
                biased;
                change = self.lifecycle.changed() => {
                    change?;
                    match *self.lifecycle.borrow_and_update() {
                        Lifecycle::Exit(_) => return Ok(()),
                        Lifecycle::Size(rows, cols) => self.screen.resize(rows, cols)?,
                    }
                },
                notice = async {
                    match &mut self.listener {
                        Some(listener) => listener.notices.recv().await,
                        None => std::future::pending().await,
                    }
                } => {
                    hook = notice;
                    if hook.is_none() { self.listener = None; }
                },
                bytes = output.recv() => match bytes {
                    Ok(chunk) => self.screen.feed(&chunk),
                    Err(broadcast::error::RecvError::Closed) => {
                        // Sender drop and exit notification can race by one tick.
                        if !matches!(*self.lifecycle.borrow(), Lifecycle::Exit(_)) {
                            let _ = tokio::time::timeout(Duration::from_secs(2), self.lifecycle.changed()).await;
                        }
                        return Ok(())
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        // Discard stale permission state and recover from the
                        // pool's authoritative screen, never a partial dialog.
                        self.tracker = Tracker::new(self.tracker.rules.take());
                        self.publish(Transition::new(RunState::Unknown, Source::Screen, None));
                        loop {
                            *output = output.resubscribe();
                            self.restore(pty, output)?;
                            if output.is_empty() { break; }
                            tokio::time::sleep(Duration::from_millis(50)).await;
                        }
                    }
                },
                Some(decision) = self.requests.recv() => {
                    let result = self.decide(pty, &decision).await;
                    let _ = decision.reply.send(result);
                    continue;
                },
                _ = tick.tick() => {},
            }
            if let Some(notice) = &hook
                && matches!(notice.state, HookState::Idle | HookState::Done)
                && let Some(message) = &notice.message
            {
                self.info.last_reply_excerpt = Some(message.chars().take(512).collect());
            }
            if let Some(event) = self.tracker.update(Instant::now(), &mut self.screen, hook) {
                self.publish(event);
            }
            if self.tracker.ready_for_prompt()
                && output.is_empty()
                && let Some(prompt) = self.initial_prompt.take()
            {
                let paste = format!("\x1b[200~{prompt}\x1b[201~\r");
                self.ptys.write(pty, paste.as_bytes()).await?;
            }
        }
    }
}
