//! Each ACP connection owns a LocalSet because the official SDK is !Send.
//! Only bounded commands, events and one-shot decisions cross that boundary.
use crate::{Bus, Origin, config::AgentConfig};
use agent_client_protocol::{self as acp, Agent};
use anyhow::{Context, Result, bail, ensure};
use async_trait::async_trait;
use negiko_protocol::{
    ContentBlock, ControlOp as Op, FileLocation, PermissionKind as Kind, PermissionOption,
    ToolStatus, UnifiedEvent as Event,
};
use similar::TextDiff;
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    rc::Rc,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    process::Command,
    sync::{mpsc, oneshot},
    task::LocalSet,
};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};
use uuid::Uuid;

struct Pending {
    options: Vec<PermissionOption>,
    reply: oneshot::Sender<(PermissionOption, Origin)>,
}
type Requests = Arc<Mutex<HashMap<String, Pending>>>;
enum Action {
    Prompt(String, Vec<acp::ContentBlock>),
    Cancel,
}
struct Session {
    tx: mpsc::Sender<Action>,
    requests: Requests,
}
#[derive(Default)]
pub(crate) struct AcpHost {
    sessions: Arc<Mutex<HashMap<Uuid, Session>>>,
}

impl AcpHost {
    pub async fn spawn(
        &self,
        agent: String,
        config: AgentConfig,
        cwd: PathBuf,
        bus: Bus,
        id: String,
    ) -> Result<Uuid> {
        let sid = Uuid::new_v4();
        let (tx, rx) = mpsc::channel(16);
        let (ready, started) = oneshot::channel();
        let requests = Requests::default();
        self.sessions.lock().unwrap().insert(
            sid,
            Session {
                tx,
                requests: requests.clone(),
            },
        );
        let sessions = Arc::downgrade(&self.sessions);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        std::thread::Builder::new()
            .name(format!("acp-{sid}"))
            .spawn(move || {
                let host = Rc::new(Callbacks {
                    sid,
                    cwd,
                    bus: bus.clone(),
                    requests,
                    agent,
                    id: RefCell::new(id.clone()),
                    grants: RefCell::default(),
                    inputs: RefCell::default(),
                    edits: RefCell::default(),
                });
                let result = LocalSet::new().block_on(&runtime, run(host, config, rx, ready));
                if let Some(sessions) = sessions.upgrade() {
                    sessions.lock().unwrap().remove(&sid);
                }
                let reason = result
                    .err()
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "connection closed".into());
                bus.emit(
                    &id,
                    Op::AcpClosed {
                        session_id: sid,
                        reason,
                    },
                );
            })?;
        match tokio::time::timeout(Duration::from_secs(30), started).await {
            Ok(Ok(())) => Ok(sid),
            _ => {
                self.sessions.lock().unwrap().remove(&sid);
                bail!("ACP agent failed to initialize or timed out")
            }
        }
    }
    pub fn prompt(&self, sid: Uuid, id: String, blocks: Vec<ContentBlock>) -> Result<()> {
        let mut prompt = vec![];
        for block in blocks {
            prompt.push(match block {
                ContentBlock::Text { text } => text.into(),
                ContentBlock::Image {
                    mime_type,
                    data_base64,
                } => acp::ContentBlock::Image(acp::ImageContent::new(data_base64, mime_type)),
                _ => bail!("ACP prompt must contain text or images"),
            });
        }
        ensure!(!prompt.is_empty(), "empty ACP prompt");
        self.send(sid, Action::Prompt(id, prompt))
    }
    pub fn cancel(&self, sid: Uuid) -> Result<()> {
        self.send(sid, Action::Cancel)
    }
    fn send(&self, sid: Uuid, action: Action) -> Result<()> {
        self.sessions
            .lock()
            .unwrap()
            .get(&sid)
            .context("unknown ACP session")?
            .tx
            .try_send(action)
            .map_err(|_| anyhow::anyhow!("ACP session busy or closed"))
    }
    pub fn decide(&self, sid: Uuid, key: &str, chosen: &str, origin: Origin) -> Result<()> {
        let sessions = self.sessions.lock().unwrap();
        let mut requests = sessions
            .get(&sid)
            .context("unknown ACP session")?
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
            .context("unknown ACP session")?;
        Ok(())
    }
    pub fn shutdown(&self) {
        self.sessions.lock().unwrap().clear();
    }
}

struct Callbacks {
    sid: Uuid,
    cwd: PathBuf,
    bus: Bus,
    requests: Requests,
    agent: String,
    id: RefCell<String>,
    // Never turn an allow-session grant into blanket approval of all tools.
    grants: RefCell<HashSet<String>>,
    inputs: RefCell<HashSet<String>>,
    edits: RefCell<HashMap<PathBuf, String>>,
}
impl Callbacks {
    fn event(&self, event: Event) {
        self.bus.emit(
            &self.id.borrow(),
            Op::AcpEvent {
                session_id: self.sid,
                event,
            },
        );
    }
    async fn ask(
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
    fn file(&self, path: &Path, create: bool) -> Result<PathBuf> {
        let path = self.cwd.join(path);
        let resolved = if create && !path.try_exists()? {
            ensure!(!path.is_symlink(), "dangling symlink");
            path.parent()
                .context("missing parent")?
                .canonicalize()?
                .join(path.file_name().context("missing filename")?)
        } else {
            path.canonicalize()?
        };
        ensure!(resolved.starts_with(&self.cwd), "outside ACP workspace");
        if resolved.try_exists()? {
            ensure!(resolved.is_file(), "not a regular file");
        }
        Ok(resolved)
    }
    async fn edit(&self, path: &Path, content: &str) -> Result<()> {
        let path = self.file(path, true)?;
        let old = read_existing(&path)?;
        let label = path.strip_prefix(&self.cwd)?.to_string_lossy();
        let diff = TextDiff::from_lines(old.as_deref().unwrap_or_default(), content)
            .unified_diff()
            .header(&format!("a/{label}"), &format!("b/{label}"))
            .to_string();
        let name = path.to_string_lossy().into_owned();
        // ACP writeTextFile has no tool ID. Link to a reported edit location
        // when available and give standalone file callbacks a fresh identity.
        let call_id = self
            .edits
            .borrow()
            .get(&path)
            .cloned()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        self.event(Event::DiffGenerated {
            call_id,
            path: name.clone(),
            unified_diff: diff,
        });
        let options = [
            ("once", "Allow once", Kind::AllowOnce),
            ("session", "Allow this file for session", Kind::AllowSession),
            ("deny", "Deny", Kind::Deny),
        ]
        .into_iter()
        .map(|(id, label, kind)| PermissionOption {
            id: id.into(),
            label: label.into(),
            kind,
        })
        .collect();
        let choice = self
            .ask(format!("write:{name}"), "Write file".into(), name, options)
            .await?;
        ensure!(choice.kind != Kind::Deny, "write denied");
        // Never commit against a different target or stale diff after a UI delay.
        ensure!(
            self.file(&path, true)? == path && read_existing(&path)? == old,
            "file changed during approval"
        );
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().context("missing parent")?)?;
        if old.is_some() {
            tmp.as_file()
                .set_permissions(fs::metadata(&path)?.permissions())?;
        }
        tmp.write_all(content.as_bytes())?;
        tmp.as_file().sync_all()?;
        if old.is_some() {
            tmp.persist(path)?;
        } else {
            tmp.persist_noclobber(path)?;
        }
        Ok(())
    }
    fn tool(&self, update: acp::ToolCallUpdate, started: bool) {
        let call_id = update.tool_call_id.to_string();
        let f = update.fields;
        if matches!(f.kind, Some(acp::ToolKind::Edit)) {
            for location in f.locations.iter().flatten() {
                if let Ok(path) = self.file(&location.path, true) {
                    self.edits.borrow_mut().insert(path, call_id.clone());
                }
            }
        }
        if started {
            let name = serde_json::to_value(f.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_else(|| "tool".into());
            self.event(Event::ToolCallStarted {
                call_id: call_id.clone(),
                name,
                title: f.title,
            });
        }
        if let Some(input) = f.raw_input
            && self.inputs.borrow_mut().insert(call_id.clone())
        {
            self.event(Event::ToolCallArgsDelta {
                call_id: call_id.clone(),
                args_chunk: input.to_string(),
            });
        }
        let status = match f.status {
            Some(acp::ToolCallStatus::Completed) => ToolStatus::Completed,
            Some(acp::ToolCallStatus::Failed) => ToolStatus::Failed,
            Some(acp::ToolCallStatus::Pending) => ToolStatus::Pending,
            _ => ToolStatus::Running,
        };
        let locations = f
            .locations
            .unwrap_or_default()
            .into_iter()
            .map(|l| FileLocation {
                path: l.path.to_string_lossy().into_owned(),
                line: l.line,
                column: None,
            })
            .collect();
        let output_preview = f
            .raw_output
            .map(|v| v.to_string())
            .or_else(|| {
                f.content?.into_iter().find_map(|part| match part {
                    acp::ToolCallContent::Content(c) => match c.content {
                        acp::ContentBlock::Text(t) => Some(t.text),
                        _ => None,
                    },
                    _ => None,
                })
            })
            .map(|s| s.chars().take(4096).collect());
        self.event(Event::ToolCallStatus {
            call_id,
            status,
            output_preview,
            locations,
        });
    }
}
fn read_existing(path: &Path) -> Result<Option<String>> {
    if !path.try_exists()? {
        return Ok(None);
    }
    ensure!(
        fs::metadata(path)?.len() <= 8 * 1024 * 1024,
        "ACP text file too large"
    );
    Ok(Some(fs::read_to_string(path)?))
}
fn rpc_error(e: anyhow::Error) -> acp::Error {
    acp::Error::new(-32000, e.to_string())
}

#[async_trait(?Send)]
impl acp::Client for Callbacks {
    async fn request_permission(
        &self,
        args: acp::RequestPermissionRequest,
    ) -> acp::Result<acp::RequestPermissionResponse> {
        let options = args
            .options
            .into_iter()
            .map(|o| PermissionOption {
                id: o.option_id.to_string(),
                label: o.name,
                kind: match o.kind {
                    acp::PermissionOptionKind::AllowOnce => Kind::AllowOnce,
                    acp::PermissionOptionKind::AllowAlways => Kind::AllowSession,
                    _ => Kind::Deny,
                },
            })
            .collect();
        let fields = args.tool_call.fields;
        let detail = serde_json::to_string(&fields).map_err(|_| acp::Error::invalid_params())?;
        let title = fields.title.unwrap_or_else(|| "Tool permission".into());
        let outcome = match self
            .ask(format!("agent:{detail}"), title, detail, options)
            .await
        {
            Ok(o) => acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(
                acp::PermissionOptionId::new(o.id),
            )),
            Err(_) => acp::RequestPermissionOutcome::Cancelled,
        };
        Ok(acp::RequestPermissionResponse::new(outcome))
    }
    async fn read_text_file(
        &self,
        args: acp::ReadTextFileRequest,
    ) -> acp::Result<acp::ReadTextFileResponse> {
        let path = self.file(&args.path, false).map_err(rpc_error)?;
        let content = read_existing(&path)
            .map_err(rpc_error)?
            .ok_or_else(acp::Error::invalid_params)?;
        let start = args.line.unwrap_or(1).saturating_sub(1) as usize;
        let lines = content
            .split_inclusive('\n')
            .skip(start)
            .take(args.limit.unwrap_or(u32::MAX) as usize)
            .collect::<String>();
        Ok(acp::ReadTextFileResponse::new(lines))
    }
    async fn write_text_file(
        &self,
        args: acp::WriteTextFileRequest,
    ) -> acp::Result<acp::WriteTextFileResponse> {
        self.edit(&args.path, &args.content)
            .await
            .map_err(rpc_error)?;
        Ok(acp::WriteTextFileResponse::new())
    }
    async fn session_notification(&self, args: acp::SessionNotification) -> acp::Result<()> {
        use acp::SessionUpdate::*;
        match args.update {
            AgentMessageChunk(chunk) => {
                if let acp::ContentBlock::Text(t) = chunk.content {
                    self.event(Event::TextDelta { text: t.text });
                }
            }
            AgentThoughtChunk(chunk) => {
                if let acp::ContentBlock::Text(t) = chunk.content {
                    self.event(Event::ThinkingDelta {
                        text: t.text,
                        signature_delta: None,
                    });
                }
            }
            ToolCall(call) => self.tool(call.into(), true),
            ToolCallUpdate(update) => self.tool(update, false),
            _ => {}
        }
        Ok(())
    }
}

async fn run(
    host: Rc<Callbacks>,
    cfg: AgentConfig,
    mut actions: mpsc::Receiver<Action>,
    ready: oneshot::Sender<()>,
) -> Result<()> {
    let mut child = Command::new(cfg.command)
        .args(cfg.args)
        .envs(&cfg.env)
        .current_dir(&host.cwd)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let input = child
        .stdin
        .take()
        .context("missing agent stdin")?
        .compat_write();
    let output = child
        .stdout
        .take()
        .context("missing agent stdout")?
        .compat();
    let (connection, io) = acp::ClientSideConnection::new(host.clone(), input, output, |task| {
        tokio::task::spawn_local(task);
    });
    let mut io = tokio::task::spawn_local(io);
    let fs = acp::FileSystemCapability::new()
        .read_text_file(true)
        .write_text_file(true);
    let init = acp::InitializeRequest::new(acp::ProtocolVersion::LATEST)
        .client_capabilities(acp::ClientCapabilities::new().fs(fs));
    let session = tokio::time::timeout(Duration::from_secs(29), async {
        connection.initialize(init).await?;
        connection
            .new_session(acp::NewSessionRequest::new(&host.cwd))
            .await
    })
    .await??
    .session_id;
    ready
        .send(())
        .map_err(|_| anyhow::anyhow!("spawn cancelled"))?;
    loop {
        let action =
            tokio::select! {result=&mut io=>{result??;break;},action=actions.recv()=>action};
        let Some(action) = action else {
            break;
        };
        let Action::Prompt(id, blocks) = action else {
            continue;
        };
        *host.id.borrow_mut() = id;
        host.inputs.borrow_mut().clear();
        host.edits.borrow_mut().clear();
        host.event(Event::TurnStarted {
            turn_id: Uuid::new_v4(),
            provider_or_agent: host.agent.clone(),
        });
        let mut prompt = connection.prompt(acp::PromptRequest::new(session.clone(), blocks));
        let result = loop {
            tokio::select! {
                result=&mut prompt=>break result,
                result=&mut io=>{result??;return Ok(());},
                action=actions.recv()=>match action {
                    None=>return Ok(()),
                    Some(Action::Cancel)=>{host.requests.lock().unwrap().clear();connection.cancel(acp::CancelNotification::new(session.clone())).await?;},
                    Some(Action::Prompt(id,_))=>host.bus.emit(&id,Op::Error{code:"busy".into(),message:"prompt already running".into()}),
                }
            }
        };
        host.requests.lock().unwrap().clear();
        match result {
            Ok(response) => host.event(Event::TurnCompleted {
                usage: None,
                stop_reason: serde_json::to_value(response.stop_reason)?
                    .as_str()
                    .context("invalid stop reason")?
                    .into(),
            }),
            Err(e) => host.event(Event::Error {
                code: "acp".into(),
                message: e.to_string(),
            }),
        }
    }
    Ok(())
}
