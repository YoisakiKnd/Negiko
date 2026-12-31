//! Parent-child CLI sub-agent orchestration with optional Git worktree isolation
//! and automatic completion rollup (`SubagentCompleted`).
use crate::{NodeHandle, Origin, Packet, cli_host::Launch, git_ops};
use anyhow::{Context, Result, ensure};
use negiko_protocol::{
    ContentBlock, ControlOp as Op, PromptDelivery, SubagentReport, UnifiedEvent as Event,
};
use std::time::Instant;
use tokio::sync::broadcast::error::RecvError;
use uuid::Uuid;

const MAX_SUMMARY_BYTES: usize = 64 * 1024;

impl NodeHandle {
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn spawn_subagent(
        &self,
        origin: Origin,
        id: &str,
        parent_session_id: Option<String>,
        agent: String,
        cwd: String,
        prompt: String,
        isolate_worktree: bool,
        worktree_name: Option<String>,
    ) -> Result<Op> {
        ensure!(!prompt.trim().is_empty(), "subagent prompt cannot be empty");
        let base_cwd = self.cwd(&cwd)?;
        let (config, mcp_servers) = {
            let defs = self.0.definitions.lock().unwrap();
            let config = defs
                .acp_agents
                .get(&agent)
                .context("unknown agent")?
                .clone();
            (config, defs.mcp_servers.clone())
        };

        let (effective_cwd, worktree_path, branch) = if isolate_worktree {
            let wt_name = worktree_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("subagent-{}", &Uuid::new_v4().to_string()[..8]));
            let wt = self
                .create_worktree_info(origin, &base_cwd.to_string_lossy(), &wt_name, None)
                .await?;
            let path = std::path::PathBuf::from(&wt.path);
            (path, Some(wt.path), wt.branch)
        } else {
            (base_cwd, None, None)
        };

        // Subscribe before spawning/prompting so completion events cannot be missed.
        let mut rx = self.0.bus.local.subscribe();
        let scoped_bus = self.0.bus.scoped(origin);
        let spawned = self
            .0
            .acp
            .spawn(
                Launch {
                    agent: agent.clone(),
                    cwd: effective_cwd.clone(),
                    ssh_host: None,
                    remote_cwd: None,
                    bus: scoped_bus.clone(),
                    origin,
                    policy: self.0.policy.subscribe(),
                    resume: None,
                    mcp_servers,
                },
                config,
                id.into(),
            )
            .await?;

        let Op::AcpSpawned {
            session_id: child_session_id,
            driver,
            external_session_id,
        } = spawned
        else {
            anyhow::bail!("unexpected subagent spawn response");
        };

        if let Err(err) = self.0.acp.prompt(
            child_session_id,
            id.into(),
            vec![ContentBlock::Text { text: prompt }],
            PromptDelivery::Immediate,
        ) {
            let _ = self.0.acp.close(child_session_id);
            return Err(err);
        }

        let cwd_str = effective_cwd.to_string_lossy().into_owned();
        let report_cwd = cwd_str.clone();
        let report_wt = worktree_path.clone();
        let report_branch = branch.clone();
        let frame_id = id.to_owned();
        let started = Instant::now();

        tokio::spawn(async move {
            let mut summary_text = String::new();
            let (status, usage) = loop {
                match rx.recv().await {
                    Ok(Packet::Control(frame)) => match frame.payload {
                        Op::AcpEvent { session_id, event } if session_id == child_session_id => {
                            match event {
                                Event::TextDelta { text } => {
                                    let remaining =
                                        MAX_SUMMARY_BYTES.saturating_sub(summary_text.len());
                                    if remaining > 0 {
                                        if text.len() <= remaining {
                                            summary_text.push_str(&text);
                                        } else {
                                            let end = text.floor_char_boundary(remaining);
                                            summary_text.push_str(&text[..end]);
                                        }
                                    }
                                }
                                Event::TurnCompleted {
                                    usage, stop_reason, ..
                                } => {
                                    break (stop_reason, usage);
                                }
                                Event::Error { message, .. } => {
                                    if summary_text.is_empty() {
                                        summary_text = message;
                                    }
                                    break ("error".into(), None);
                                }
                                _ => {}
                            }
                        }
                        Op::AcpClosed { session_id, reason } if session_id == child_session_id => {
                            if summary_text.is_empty() {
                                summary_text = reason;
                            }
                            break ("closed".into(), None);
                        }
                        _ => {}
                    },
                    Ok(Packet::Binary(_)) | Err(RecvError::Lagged(_)) => continue,
                    Err(RecvError::Closed) => break ("closed".into(), None),
                }
            };
            let changed_files = git_ops::changed_files(&effective_cwd).await;
            let report = SubagentReport {
                child_session_id,
                parent_session_id,
                agent,
                cwd: report_cwd,
                worktree_path: report_wt,
                branch: report_branch,
                status,
                summary_text,
                changed_files,
                usage,
                duration_ms: started.elapsed().as_millis() as u64,
            };
            scoped_bus.emit(
                &frame_id,
                Op::SubagentCompleted {
                    report: Box::new(report),
                },
            );
        });

        Ok(Op::SubagentSpawned {
            child_session_id,
            driver,
            external_session_id,
            cwd: cwd_str,
            worktree_path,
            branch,
        })
    }
}
