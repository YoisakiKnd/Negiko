use crate::{NodeHandle, Origin, config::AgentConfig};
use anyhow::{Result, bail, ensure};
use negiko_protocol::{AgentDefinition, ControlOp as Op, McpTransport};
use std::path::Path;
const MASK: &str = "••••••••";
fn sensitive(header: &str) -> bool {
    let h = header.to_ascii_lowercase();
    matches!(
        h.as_str(),
        "authorization" | "proxy-authorization" | "cookie" | "set-cookie"
    ) || h.ends_with("-key")
        || h.contains("apikey")
        || h.contains("password")
        || h.contains("token")
        || h.contains("secret")
}

impl NodeHandle {
    pub(crate) fn config_state(&self) -> Op {
        let defs = self.0.definitions.lock().unwrap();
        Op::LocalConfigState {
            agents: defs
                .acp_agents
                .iter()
                .map(|(id, a)| AgentDefinition {
                    id: id.clone(),
                    driver: a.driver,
                    label: a.label.clone(),
                    command: a.command.clone(),
                    args: a.args.clone(),
                    tui_command: a.tui_command.clone(),
                    tui_args: a.tui_args.clone(),
                    env: a.env.clone(),
                })
                .collect(),
            recipes: defs.recipes.clone(),
            allowed_roots: self
                .0
                .config
                .allowed_roots
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
            mcp_servers: defs
                .mcp_servers
                .iter()
                .cloned()
                .map(|mut server| {
                    if let McpTransport::Http { headers, .. } = &mut server.transport {
                        for (name, v) in headers {
                            if sensitive(name) {
                                *v = MASK.into();
                            }
                        }
                    }
                    server
                })
                .collect(),
        }
    }
    pub(crate) async fn edit_definitions(&self, origin: Origin, op: Op) -> Result<Op> {
        let description = match &op {
            Op::LocalAgentUpsert { agent: a } => {
                validate(&a.id, &a.label, &a.command, &a.args)?;
                if let Some(command) = &a.tui_command {
                    validate(&a.id, &a.label, command, &a.tui_args)?;
                } else {
                    ensure!(a.tui_args.is_empty(), "TUI arguments require a command");
                }
                ensure!(
                    a.env.iter().all(|(k, v)| !k.is_empty()
                        && !k.contains(['=', '\0'])
                        && !v.contains('\0')),
                    "invalid environment"
                );
                format!(
                    "set agent {:?}: {:?} {:?} (TUI: {:?} {:?}, environment keys: {:?})",
                    a.id,
                    a.command,
                    a.args,
                    a.tui_command,
                    a.tui_args,
                    a.env.keys()
                )
            }
            Op::LocalRecipeUpsert { recipe: r } => {
                validate(&r.id, &r.label, &r.command, &r.args)?;
                format!(
                    "set recipe {:?}: {:?} {:?} (PTY: {})",
                    r.id, r.command, r.args, r.run_in_pty
                )
            }
            Op::LocalMcpUpsert { server: s } => {
                ensure!(
                    !s.id.trim().is_empty()
                        && !s.id.contains(char::is_control)
                        && !s.label.trim().is_empty()
                        && !s.label.contains(char::is_control),
                    "invalid MCP server definition"
                );
                match &s.transport {
                    McpTransport::Stdio { command, args, env } => {
                        validate(&s.id, &s.label, command, args)?;
                        ensure!(
                            env.iter().all(|(k, v)| !k.is_empty()
                                && !k.contains(['=', '\0'])
                                && !v.contains('\0')),
                            "invalid MCP environment"
                        );
                        format!("set MCP stdio server {:?}: {:?} {:?}", s.id, command, args)
                    }
                    McpTransport::Http { url, headers } => {
                        let parsed = reqwest::Url::parse(url)
                            .map_err(|_| anyhow::anyhow!("invalid MCP HTTP URL"))?;
                        ensure!(
                            matches!(parsed.scheme(), "http" | "https"),
                            "MCP URL must be http or https"
                        );
                        ensure!(
                            headers.iter().all(|(k, v)| !k.is_empty()
                                && !k.contains(char::is_control)
                                && !v.contains(['\r', '\n', '\0'])),
                            "invalid MCP headers"
                        );
                        format!("set MCP HTTP server {:?}: {}", s.id, url)
                    }
                }
            }
            Op::LocalAgentRemove { agent_id } => format!("remove agent {agent_id:?}"),
            Op::LocalRecipeRemove { recipe_id } => format!("remove recipe {recipe_id:?}"),
            Op::LocalMcpRemove { server_id } => format!("remove MCP server {server_id:?}"),
            _ => bail!("not a configuration edit"),
        };
        if origin == Origin::Hub {
            let path = self
                .0
                .config
                .paths
                .as_ref()
                .map_or(Path::new("node.toml"), |p| p.node_file.as_path());
            self.confirm_program(&description, path).await?;
            self.authorize(origin)?;
        }
        let mut current = self.0.definitions.lock().unwrap();
        let mut next = current.clone();
        let reset = match &op {
            Op::LocalMcpUpsert { server } => Some(server.id.clone()),
            Op::LocalMcpRemove { server_id } => Some(server_id.clone()),
            _ => None,
        };
        match op {
            Op::LocalAgentUpsert { agent: a } => {
                next.acp_agents.insert(
                    a.id,
                    AgentConfig {
                        driver: a.driver,
                        label: a.label,
                        command: a.command,
                        args: a.args,
                        tui_command: a.tui_command,
                        tui_args: a.tui_args,
                        env: a.env,
                    },
                );
            }
            Op::LocalRecipeUpsert { recipe } => {
                if let Some(old) = next.recipes.iter_mut().find(|r| r.id == recipe.id) {
                    *old = recipe;
                } else {
                    next.recipes.push(recipe);
                }
            }
            Op::LocalMcpUpsert { mut server } => {
                if let McpTransport::Http { url, headers } = &mut server.transport {
                    for (name, v) in headers {
                        if v == MASK && sensitive(name) {
                            // Never transfer a masked credential to a new endpoint.
                            *v = current
                                .mcp_servers
                                .iter()
                                .find(|m| m.id == server.id)
                                .and_then(|m| match &m.transport {
                                    McpTransport::Http { url: old, headers } if old == url => {
                                        headers
                                            .iter()
                                            .find(|(k, _)| k.eq_ignore_ascii_case(name))
                                            .map(|(_, value)| value.clone())
                                    }
                                    _ => None,
                                })
                                .ok_or_else(|| {
                                    anyhow::anyhow!("re-enter credential for changed MCP endpoint")
                                })?;
                        }
                    }
                }
                if let Some(old) = next.mcp_servers.iter_mut().find(|m| m.id == server.id) {
                    *old = server;
                } else {
                    next.mcp_servers.push(server);
                }
            }
            Op::LocalAgentRemove { agent_id } => {
                ensure!(next.acp_agents.remove(&agent_id).is_some(), "unknown agent");
            }
            Op::LocalRecipeRemove { recipe_id } => {
                next.recipes.retain(|r| r.id != recipe_id);
                ensure!(
                    next.recipes.len() != current.recipes.len(),
                    "unknown recipe"
                );
            }
            Op::LocalMcpRemove { server_id } => {
                next.mcp_servers.retain(|m| m.id != server_id);
                ensure!(
                    next.mcp_servers.len() != current.mcp_servers.len(),
                    "unknown MCP server"
                );
            }
            _ => bail!("not a configuration edit"),
        }
        if let Some(paths) = &self.0.config.paths {
            paths.save_definitions(&next)?;
        }
        *current = next;
        if let Some(id) = reset {
            self.0.mcp.reset(&id);
        }
        drop(current);
        // A slow Hub connection needs only the latest catalog, not the full
        // history of edits. Do not put environment values in presence events.
        self.0.catalog_changed.send_replace(());
        self.0.bus.scoped(Origin::Local).emit(
            "",
            Op::NodePresence {
                nodes: vec![self.summary("local".into())],
            },
        );
        Ok(self.config_state())
    }
}
fn validate(id: &str, label: &str, command: &str, args: &[String]) -> Result<()> {
    ensure!(
        [id, label, command]
            .iter()
            .all(|v| !v.trim().is_empty() && !v.contains(char::is_control))
            && args.iter().all(|v| !v.contains('\0')),
        "invalid program definition"
    );
    Ok(())
}
