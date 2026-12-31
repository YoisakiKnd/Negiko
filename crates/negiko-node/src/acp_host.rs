//! Official ACP client, one connection per CLI session.
use crate::{
    acp_terminal::Terminal,
    cli_host::{Action, Control, Host},
    config::AgentConfig,
};
use agent_client_protocol::{self as acp, Agent};
use anyhow::{Context, Result, bail, ensure};
use async_trait::async_trait;
use negiko_protocol::{
    CliChoice, CliConfigOption, ContentBlock, FileLocation, McpServerDefinition, McpTransport,
    PermissionKind as Kind, PermissionOption, PlanItem, SlashCommand, ToolStatus,
    UnifiedEvent as Event,
};
use similar::TextDiff;
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    rc::Rc,
    time::Duration,
};
use tokio::sync::mpsc;
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};
use uuid::Uuid;

struct Callbacks {
    host: Rc<Host>,
    terminals: RefCell<HashMap<acp::TerminalId, Terminal>>,
    inputs: RefCell<HashSet<String>>,
    edits: RefCell<HashMap<PathBuf, String>>,
}
impl std::ops::Deref for Callbacks {
    type Target = Host;
    fn deref(&self) -> &Host {
        &self.host
    }
}
fn option_kind(o: &CliConfigOption) -> &str {
    match o.category.as_deref().unwrap_or(&o.id) {
        "thought_level" | "thinking" | "thinking_level" | "reasoning" | "reasoning_effort"
        | "effort" => "thinking",
        other => other,
    }
}
fn wire_name(value: impl serde::Serialize) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}
fn select(value: acp::SessionConfigSelectOption, group: Option<String>) -> CliChoice {
    CliChoice {
        id: value.value.to_string(),
        name: value.name,
        description: value.description,
        group,
        ..Default::default()
    }
}
fn config_option(option: acp::SessionConfigOption) -> Option<CliConfigOption> {
    let acp::SessionConfigKind::Select(s) = option.kind else {
        return None;
    };
    let options = match s.options {
        acp::SessionConfigSelectOptions::Ungrouped(items) => {
            items.into_iter().map(|v| select(v, None)).collect()
        }
        acp::SessionConfigSelectOptions::Grouped(groups) => groups
            .into_iter()
            .flat_map(|g| {
                g.options
                    .into_iter()
                    .map(move |v| select(v, Some(g.name.clone())))
            })
            .collect(),
        _ => return None,
    };
    Some(CliConfigOption {
        id: option.id.to_string(),
        name: option.name,
        description: option.description,
        category: option.category.map(wire_name),
        current_value: s.current_value.to_string(),
        options,
    })
}
impl Callbacks {
    fn options(&self, options: Vec<acp::SessionConfigOption>) {
        let mut state = self.state.borrow_mut();
        state.config_options = options.into_iter().filter_map(config_option).collect();
        let state = &mut *state;
        let model = state
            .config_options
            .iter()
            .find(|o| option_kind(o) == "model");
        state.current_model = model.map(|o| o.current_value.clone());
        state.available_models = model.map(|o| o.options.clone()).unwrap_or_default();
        let thought = state
            .config_options
            .iter()
            .find(|o| option_kind(o) == "thinking");
        state.thinking_level = thought.map(|o| o.current_value.clone());
        state.available_thinking_levels = thought
            .into_iter()
            .flat_map(|o| o.options.iter().map(|v| v.id.clone()))
            .collect();
    }
    fn option_id(&self, kind: &str) -> Result<String> {
        self.state
            .borrow()
            .config_options
            .iter()
            .find(|o| option_kind(o) == kind)
            .map(|o| o.id.clone())
            .with_context(|| format!("agent has no {kind} option"))
    }
    async fn control(
        &self,
        connection: &acp::ClientSideConnection,
        session: &acp::SessionId,
        control: Control,
    ) -> Result<()> {
        let (key, value) = match control {
            Control::Mode(mode) => {
                connection
                    .set_session_mode(acp::SetSessionModeRequest::new(
                        session.clone(),
                        mode.clone(),
                    ))
                    .await?;
                let changed = self.state.borrow().current_mode.as_deref() != Some(mode.as_str());
                if changed {
                    self.state.borrow_mut().current_mode = Some(mode);
                    self.publish();
                }
                return Ok(());
            }
            Control::Config(key, value) => (key, value),
            Control::Model(value, _) => (self.option_id("model")?, value),
            Control::Thinking(value) => (self.option_id("thinking")?, value),
            Control::Compact(_) => bail!("agent does not advertise /compact"),
        };
        let response = connection
            .set_session_config_option(acp::SetSessionConfigOptionRequest::new(
                session.clone(),
                key,
                value,
            ))
            .await?;
        let before = self.state.borrow().config_options.clone();
        self.options(response.config_options);
        if self.state.borrow().config_options != before {
            self.publish();
        }
        Ok(())
    }
}

impl Callbacks {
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
            .map(|s| crate::savings::preview(&s));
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
    async fn create_terminal(
        &self,
        args: acp::CreateTerminalRequest,
    ) -> acp::Result<acp::CreateTerminalResponse> {
        let terminal = Terminal::create(self, args).await.map_err(rpc_error)?;
        let id = acp::TerminalId::new(Uuid::new_v4().to_string());
        self.terminals.borrow_mut().insert(id.clone(), terminal);
        Ok(acp::CreateTerminalResponse::new(id))
    }
    async fn terminal_output(
        &self,
        args: acp::TerminalOutputRequest,
    ) -> acp::Result<acp::TerminalOutputResponse> {
        self.terminals
            .borrow()
            .get(&args.terminal_id)
            .map(Terminal::output)
            .ok_or_else(acp::Error::invalid_params)
    }
    async fn wait_for_terminal_exit(
        &self,
        args: acp::WaitForTerminalExitRequest,
    ) -> acp::Result<acp::WaitForTerminalExitResponse> {
        let mut status = self
            .terminals
            .borrow()
            .get(&args.terminal_id)
            .ok_or_else(acp::Error::invalid_params)?
            .status
            .clone();
        let exit = status
            .wait_for(Option::is_some)
            .await
            .map_err(|_| acp::Error::internal_error())?
            .clone()
            .ok_or_else(acp::Error::internal_error)?;
        Ok(acp::WaitForTerminalExitResponse::new(exit))
    }
    async fn kill_terminal_command(
        &self,
        args: acp::KillTerminalCommandRequest,
    ) -> acp::Result<acp::KillTerminalCommandResponse> {
        self.terminals
            .borrow_mut()
            .get_mut(&args.terminal_id)
            .ok_or_else(acp::Error::invalid_params)?
            .kill();
        Ok(acp::KillTerminalCommandResponse::new())
    }
    async fn release_terminal(
        &self,
        args: acp::ReleaseTerminalRequest,
    ) -> acp::Result<acp::ReleaseTerminalResponse> {
        self.terminals
            .borrow_mut()
            .remove(&args.terminal_id)
            .ok_or_else(acp::Error::invalid_params)?
            .kill();
        Ok(acp::ReleaseTerminalResponse::new())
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
            Plan(plan) => self.event(Event::PlanUpdated {
                entries: plan
                    .entries
                    .into_iter()
                    .map(|e| PlanItem {
                        content: e.content,
                        priority: wire_name(e.priority),
                        status: wire_name(e.status),
                    })
                    .collect(),
            }),
            AvailableCommandsUpdate(update) => {
                self.state.borrow_mut().slash_commands = update
                    .available_commands
                    .into_iter()
                    .map(|cmd| SlashCommand {
                        name: cmd.name,
                        description: cmd.description,
                        input_hint: match cmd.input {
                            Some(acp::AvailableCommandInput::Unstructured(input)) => {
                                Some(input.hint)
                            }
                            _ => None,
                        },
                    })
                    .collect();
                self.publish();
            }
            CurrentModeUpdate(update) => {
                self.state.borrow_mut().current_mode = Some(update.current_mode_id.to_string());
                self.publish();
            }
            ConfigOptionUpdate(update) => {
                self.options(update.config_options);
                self.publish();
            }
            _ => {}
        }
        Ok(())
    }
}

fn acp_mcp_servers(servers: &[McpServerDefinition], allow_http: bool) -> Vec<acp::McpServer> {
    servers
        .iter()
        .filter(|s| s.enabled)
        .filter_map(|s| match &s.transport {
            McpTransport::Stdio { command, args, env } => Some(acp::McpServer::Stdio(
                acp::McpServerStdio::new(s.id.clone(), command.clone())
                    .args(args.clone())
                    .env(
                        env.iter()
                            .map(|(k, v)| acp::EnvVariable::new(k.clone(), v.clone()))
                            .collect(),
                    ),
            )),
            McpTransport::Http { url, headers } if allow_http => Some(acp::McpServer::Http(
                acp::McpServerHttp::new(s.id.clone(), url.clone()).headers(
                    headers
                        .iter()
                        .map(|(k, v)| acp::HttpHeader::new(k.clone(), v.clone()))
                        .collect(),
                ),
            )),
            McpTransport::Http { .. } => None,
        })
        .collect()
}

pub(super) async fn run(
    host: Rc<Host>,
    cfg: AgentConfig,
    mut actions: mpsc::Receiver<Action>,
) -> Result<()> {
    let host = Rc::new(Callbacks {
        host,
        inputs: RefCell::default(),
        edits: RefCell::default(),
        terminals: RefCell::default(),
    });
    let mut child = host.command(cfg)?.spawn()?;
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
        .client_capabilities(acp::ClientCapabilities::new().fs(fs).terminal(true));
    let (session, modes, options) = tokio::time::timeout(Duration::from_secs(29), async {
        let init = connection.initialize(init).await?;
        let mcp_servers = acp_mcp_servers(
            &host.mcp_servers,
            init.agent_capabilities.mcp_capabilities.http,
        );
        if let Some(id) = &host.resume {
            ensure!(
                init.agent_capabilities.load_session,
                "ACP agent does not support load_session"
            );
            let sid = acp::SessionId::new(id.clone());
            let response = connection
                .load_session(
                    acp::LoadSessionRequest::new(sid.clone(), &host.cwd).mcp_servers(mcp_servers),
                )
                .await?;
            Ok::<_, anyhow::Error>((sid, response.modes, response.config_options))
        } else {
            let response = connection
                .new_session(acp::NewSessionRequest::new(&host.cwd).mcp_servers(mcp_servers))
                .await?;
            Ok((response.session_id, response.modes, response.config_options))
        }
    })
    .await??;
    host.state.borrow_mut().external_session_id = Some(session.to_string());
    if let Some(modes) = modes {
        let mut state = host.state.borrow_mut();
        state.current_mode = Some(modes.current_mode_id.to_string());
        state.available_modes = modes
            .available_modes
            .into_iter()
            .map(|m| CliChoice {
                id: m.id.to_string(),
                name: m.name,
                description: m.description,
                ..Default::default()
            })
            .collect();
    }
    if let Some(options) = options {
        host.options(options);
    }
    host.initialized()?;
    loop {
        let action =
            tokio::select! {result=&mut io=>{result??;break;},action=actions.recv()=>action};
        let (id, blocks) = match action {
            None => break,
            Some(Action::Cancel) => continue,
            Some(Action::Control(id, Control::Compact(instructions)))
                if host
                    .state
                    .borrow()
                    .slash_commands
                    .iter()
                    .any(|c| c.name.trim_start_matches('/') == "compact") =>
            {
                let text =
                    instructions.map_or_else(|| "/compact".to_owned(), |s| format!("/compact {s}"));
                (id, vec![text.into()])
            }
            Some(Action::Control(id, control)) => {
                *host.id.borrow_mut() = id.clone();
                match tokio::time::timeout(
                    Duration::from_secs(30),
                    host.control(&connection, &session, control),
                )
                .await
                {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => host.reject(&id, e),
                    Err(e) => host.reject(&id, e),
                }
                continue;
            }
            Some(Action::Prompt(id, blocks, _)) => {
                let blocks = blocks
                    .into_iter()
                    .map(|b| match b {
                        ContentBlock::Text { text } => text.into(),
                        ContentBlock::Image {
                            mime_type,
                            data_base64,
                        } => {
                            acp::ContentBlock::Image(acp::ImageContent::new(data_base64, mime_type))
                        }
                        _ => unreachable!("validated CLI prompt"),
                    })
                    .collect();
                (id, blocks)
            }
        };
        *host.id.borrow_mut() = id;
        host.inputs.borrow_mut().clear();
        host.edits.borrow_mut().clear();
        host.start_turn();
        let mut prompt = connection.prompt(acp::PromptRequest::new(session.clone(), blocks));
        let result = loop {
            tokio::select! {
                result=&mut prompt=>break result,
                result=&mut io=>{result??;return Ok(());},
                action=actions.recv()=>match action {
                    None=>return Ok(()),
                    Some(Action::Cancel)=>{host.clear_requests();connection.cancel(acp::CancelNotification::new(session.clone())).await?;},
                    Some(Action::Prompt(id,_,_)|Action::Control(id,_))=>host.reject(&id,"prompt already running"),
                }
            }
        };
        host.clear_requests();
        match result {
            Ok(response) => host.event(Event::TurnCompleted {
                response_id: None,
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
