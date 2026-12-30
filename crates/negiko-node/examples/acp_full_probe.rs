//! Full-capability ACP 0.9.5 probe agent for Stage 1 integration tests.
//! Exercises terminal/create, terminal/output, terminal/wait_for_exit,
//! terminal/kill, terminal/release, modes, config_options, commands, plan,
//! and load_session resume.
use agent_client_protocol::*;
use std::{
    cell::{OnceCell, RefCell},
    path::PathBuf,
    rc::Rc,
};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

#[derive(Default)]
struct FullProbe {
    client: OnceCell<AgentSideConnection>,
    cwd: OnceCell<PathBuf>,
    resumed: RefCell<Option<String>>,
    mode: RefCell<String>,
    model: RefCell<String>,
    thinking: RefCell<String>,
    mcp_servers: RefCell<Vec<String>>,
}

impl FullProbe {
    fn modes(&self) -> SessionModeState {
        let current = self.mode.borrow().clone();
        SessionModeState::new(
            SessionModeId::new(current),
            vec![
                SessionMode::new(SessionModeId::new("code"), "Code")
                    .description("Implement changes"),
                SessionMode::new(SessionModeId::new("architect"), "Architect")
                    .description("Plan architecture"),
            ],
        )
    }

    fn config_options(&self) -> Vec<SessionConfigOption> {
        vec![
            SessionConfigOption::select(
                "model",
                "Model",
                self.model.borrow().clone(),
                vec![
                    SessionConfigSelectOption::new("alpha-1", "Alpha 1"),
                    SessionConfigSelectOption::new("beta-2", "Beta 2"),
                ],
            )
            .category(SessionConfigOptionCategory::Model),
            SessionConfigOption::select(
                "reasoning_effort",
                "Thinking",
                self.thinking.borrow().clone(),
                vec![
                    SessionConfigSelectOption::new("low", "Low"),
                    SessionConfigSelectOption::new("high", "High"),
                ],
            )
            .category(SessionConfigOptionCategory::ThoughtLevel),
        ]
    }
}

#[async_trait::async_trait(?Send)]
impl Agent for FullProbe {
    async fn initialize(&self, req: InitializeRequest) -> Result<InitializeResponse> {
        if !req.client_capabilities.fs.write_text_file
            || !req.client_capabilities.fs.read_text_file
            || !req.client_capabilities.terminal
        {
            return Err(Error::invalid_params());
        }
        *self.mode.borrow_mut() = "code".into();
        *self.model.borrow_mut() = "alpha-1".into();
        *self.thinking.borrow_mut() = "low".into();
        Ok(
            InitializeResponse::new(req.protocol_version).agent_capabilities(
                AgentCapabilities::new()
                    .load_session(true)
                    .mcp_capabilities(McpCapabilities::new().http(true)),
            ),
        )
    }

    async fn authenticate(&self, _: AuthenticateRequest) -> Result<AuthenticateResponse> {
        Err(Error::method_not_found())
    }

    async fn new_session(&self, req: NewSessionRequest) -> Result<NewSessionResponse> {
        let _ = self.cwd.set(req.cwd);
        *self.mcp_servers.borrow_mut() = req
            .mcp_servers
            .into_iter()
            .map(|m| match m {
                McpServer::Stdio(s) => format!("stdio:{}", s.name),
                McpServer::Http(h) => format!("http:{}", h.name),
                McpServer::Sse(s) => format!("sse:{}", s.name),
                _ => "other".into(),
            })
            .collect();
        Ok(NewSessionResponse::new(SessionId::new("acp-sess-1"))
            .modes(self.modes())
            .config_options(self.config_options()))
    }

    async fn load_session(&self, req: LoadSessionRequest) -> Result<LoadSessionResponse> {
        let _ = self.cwd.set(req.cwd);
        *self.resumed.borrow_mut() = Some(req.session_id.to_string());
        *self.mode.borrow_mut() = "architect".into();
        *self.model.borrow_mut() = "beta-2".into();
        *self.thinking.borrow_mut() = "high".into();
        Ok(LoadSessionResponse::new()
            .modes(self.modes())
            .config_options(self.config_options()))
    }

    async fn set_session_mode(&self, req: SetSessionModeRequest) -> Result<SetSessionModeResponse> {
        *self.mode.borrow_mut() = req.mode_id.to_string();
        if let Some(client) = self.client.get() {
            let _ = client
                .session_notification(SessionNotification::new(
                    req.session_id,
                    SessionUpdate::CurrentModeUpdate(CurrentModeUpdate::new(req.mode_id)),
                ))
                .await;
        }
        Ok(SetSessionModeResponse::new())
    }

    async fn set_session_config_option(
        &self,
        req: SetSessionConfigOptionRequest,
    ) -> Result<SetSessionConfigOptionResponse> {
        match req.config_id.to_string().as_str() {
            "model" => *self.model.borrow_mut() = req.value.to_string(),
            "reasoning_effort" => *self.thinking.borrow_mut() = req.value.to_string(),
            _ => return Err(Error::invalid_params()),
        }
        let options = self.config_options();
        if let Some(client) = self.client.get() {
            let _ = client
                .session_notification(SessionNotification::new(
                    req.session_id,
                    SessionUpdate::ConfigOptionUpdate(ConfigOptionUpdate::new(options.clone())),
                ))
                .await;
        }
        Ok(SetSessionConfigOptionResponse::new(options))
    }

    async fn cancel(&self, _: CancelNotification) -> Result<()> {
        Ok(())
    }

    async fn prompt(&self, req: PromptRequest) -> Result<PromptResponse> {
        let client = self.client.get().ok_or_else(Error::internal_error)?;
        let sid = req.session_id;
        let text = req
            .prompt
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text(t) => Some(t.text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n");

        let send =
            |update| client.session_notification(SessionNotification::new(sid.clone(), update));

        if text == "capabilities" {
            send(SessionUpdate::AvailableCommandsUpdate(
                AvailableCommandsUpdate::new(vec![
                    AvailableCommand::new("compact", "Compact session context").input(
                        AvailableCommandInput::Unstructured(UnstructuredCommandInput::new(
                            "optional instructions",
                        )),
                    ),
                    AvailableCommand::new("review", "Review git diff"),
                ]),
            ))
            .await?;

            send(SessionUpdate::Plan(Plan::new(vec![
                PlanEntry::new(
                    "Inspect workspace",
                    PlanEntryPriority::High,
                    PlanEntryStatus::Completed,
                ),
                PlanEntry::new(
                    "Run terminal test",
                    PlanEntryPriority::Medium,
                    PlanEntryStatus::InProgress,
                ),
            ])))
            .await?;

            // 1. Short command with bounded output truncation + wait_for_exit + output + release
            let created = client
                .create_terminal(
                    CreateTerminalRequest::new(sid.clone(), "/bin/sh")
                        .args(vec![
                            "-c".into(),
                            "printf '0123456789ABCDEF'; printf 'ERR' >&2; exit 0".into(),
                        ])
                        .output_byte_limit(10),
                )
                .await?;
            let wait = client
                .wait_for_terminal_exit(WaitForTerminalExitRequest::new(
                    sid.clone(),
                    created.terminal_id.clone(),
                ))
                .await?;
            let out = client
                .terminal_output(TerminalOutputRequest::new(
                    sid.clone(),
                    created.terminal_id.clone(),
                ))
                .await?;
            client
                .release_terminal(ReleaseTerminalRequest::new(
                    sid.clone(),
                    created.terminal_id.clone(),
                ))
                .await?;
            // Releasing must remove the terminal so a second output call fails.
            let released_err = client
                .terminal_output(TerminalOutputRequest::new(sid.clone(), created.terminal_id))
                .await
                .is_err();

            // 2. Long-running command -> kill_terminal_command -> still inspectable -> release
            let long = client
                .create_terminal(
                    CreateTerminalRequest::new(sid.clone(), "/bin/sh")
                        .args(vec!["-c".into(), "printf 'alive'; sleep 30".into()]),
                )
                .await?;
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
            client
                .kill_terminal_command(KillTerminalCommandRequest::new(
                    sid.clone(),
                    long.terminal_id.clone(),
                ))
                .await?;
            let killed_wait = client
                .wait_for_terminal_exit(WaitForTerminalExitRequest::new(
                    sid.clone(),
                    long.terminal_id.clone(),
                ))
                .await?;
            let killed_out = client
                .terminal_output(TerminalOutputRequest::new(
                    sid.clone(),
                    long.terminal_id.clone(),
                ))
                .await?;
            client
                .release_terminal(ReleaseTerminalRequest::new(sid.clone(), long.terminal_id))
                .await?;

            // 3. Outside-workspace cwd must be rejected
            let outside_rejected = client
                .create_terminal(
                    CreateTerminalRequest::new(sid.clone(), "/bin/true").cwd(PathBuf::from("/")),
                )
                .await
                .is_err();

            let summary = serde_json::json!({
                "exit": wait.exit_status.exit_code,
                "out": out.output,
                "truncated": out.truncated,
                "released_err": released_err,
                "killed_signal": killed_wait.exit_status.signal,
                "killed_out": killed_out.output,
                "outside_rejected": outside_rejected,
            });
            send(SessionUpdate::AgentMessageChunk(ContentChunk::new(
                summary.to_string().into(),
            )))
            .await?;
        } else if text == "status" {
            let summary = serde_json::json!({
                "resumed": *self.resumed.borrow(),
                "mode": *self.mode.borrow(),
                "model": *self.model.borrow(),
                "thinking": *self.thinking.borrow(),
                "mcp_servers": *self.mcp_servers.borrow(),
            });
            send(SessionUpdate::AgentMessageChunk(ContentChunk::new(
                summary.to_string().into(),
            )))
            .await?;
        } else if text == "subagent_edit" {
            let cwd = self.cwd.get().ok_or_else(Error::internal_error)?;
            std::fs::write(cwd.join("subagent_out.txt"), "isolated-worktree-result\n")
                .map_err(|_| Error::internal_error())?;
            send(SessionUpdate::AgentMessageChunk(ContentChunk::new(
                "subagent done".into(),
            )))
            .await?;
        } else if text.starts_with("/compact") {
            send(SessionUpdate::AgentMessageChunk(ContentChunk::new(
                format!("compacted:{text}").into(),
            )))
            .await?;
        }

        Ok(PromptResponse::new(StopReason::EndTurn))
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    tokio::task::LocalSet::new()
        .run_until(async {
            let agent = Rc::new(FullProbe::default());
            let (client, io) = AgentSideConnection::new(
                agent.clone(),
                tokio::io::stdout().compat_write(),
                tokio::io::stdin().compat(),
                |task| {
                    tokio::task::spawn_local(task);
                },
            );
            agent
                .client
                .set(client)
                .map_err(|_| Error::internal_error())?;
            io.await
        })
        .await
}
