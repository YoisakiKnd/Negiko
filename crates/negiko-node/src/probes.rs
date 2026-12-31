use crate::{NodeHandle, Op, config::enriched_path, ssh};
use anyhow::{Context, Result, bail, ensure};
use negiko_protocol::ActivePortInfo;
use std::{
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{process::Command, time::timeout};

impl NodeHandle {
    pub(crate) async fn probe(&self, op: Op) -> Result<Op> {
        if matches!(op, Op::ProbeActivePorts) {
            return Ok(Op::ProbePorts {
                ports: ports().await?,
            });
        }
        let start = Instant::now();
        let result = self.diagnose(op).await;
        let latency_ms = start.elapsed().as_millis() as u64;
        Ok(match result {
            Ok((summary, details)) => Op::ProbeResult {
                ok: true,
                latency_ms,
                summary,
                details,
            },
            Err(err) => Op::ProbeResult {
                ok: false,
                latency_ms,
                summary: err.to_string(),
                details: vec![],
            },
        })
    }
    async fn diagnose(&self, op: Op) -> Result<(String, Vec<String>)> {
        match op {
            Op::ProbeCliAgent { agent_id } => {
                let agent = self
                    .0
                    .definitions
                    .lock()
                    .unwrap()
                    .acp_agents
                    .get(&agent_id)
                    .cloned()
                    .context("unknown CLI agent")?;
                ensure!(
                    !agent.command.trim().is_empty()
                        && agent.args.iter().all(|a| !a.contains('\0')),
                    "invalid CLI driver configuration"
                );
                if agent.driver == negiko_protocol::AgentDriver::PiRpc {
                    ensure!(
                        agent.args.windows(2).any(|p| p == ["--mode", "rpc"])
                            || agent.args.iter().any(|a| a == "--mode=rpc"),
                        "Pi driver needs --mode rpc"
                    );
                }
                let mut command = Command::new(&agent.command);
                #[cfg(unix)]
                command.process_group(0);
                let mut child = command
                    .arg("--version")
                    .env("PATH", enriched_path())
                    .envs(&agent.env)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true)
                    .spawn()
                    .context("CLI binary not found or not executable")?;
                #[cfg(unix)]
                let _group = crate::mcp::Group(
                    rustix::process::Pid::from_raw(child.id().context("no PID")? as i32)
                        .context("invalid PID")?,
                );
                let out = child.stdout.take().context("missing stdout")?;
                let err = child.stderr.take().context("missing stderr")?;
                let (status, stdout, stderr) = timeout(Duration::from_secs(5), async {
                    tokio::join!(
                        child.wait(),
                        crate::local_ops::capture(out),
                        crate::local_ops::capture(err)
                    )
                })
                .await
                .context("CLI version check timed out")?;
                let status = status?;
                ensure!(status.success(), "CLI version check failed: {status}");
                let version = if stdout.is_empty() { stderr } else { stdout };
                let version = version.trim().chars().take(512).collect();
                Ok((
                    format!("{} available", agent.label),
                    vec![version, format!("Driver: {:?}", agent.driver)],
                ))
            }
            Op::ProbeSshHost { ssh_host_id } => {
                let host = self.resolve_ssh_host(&ssh_host_id)?;
                let Op::LocalExecOutput {
                    exit_code: Some(0),
                    stdout,
                    ..
                } = ssh::ssh_exec(&host, ".", "echo negiko-ready && uname -sm", Some(5000)).await?
                else {
                    bail!("SSH connection or remote command failed")
                };
                let (_, uname) = stdout
                    .split_once("negiko-ready")
                    .context("missing SSH echo")?;
                Ok((
                    "SSH ready".into(),
                    vec![uname.trim().chars().take(256).collect()],
                ))
            }
            Op::ProbeWebSearch {
                engine,
                query,
                endpoint,
                secret_name,
            } => {
                let hits = self
                    .web_search(
                        &query,
                        Some(3),
                        Some(&engine),
                        endpoint.as_deref(),
                        secret_name.as_deref(),
                    )
                    .await?;
                Ok((
                    format!("{engine}: {} results", hits.len()),
                    hits.into_iter().map(|hit| hit.title).collect(),
                ))
            }
            _ => bail!("not a diagnostic request"),
        }
    }
}

#[cfg(unix)]
async fn ports() -> Result<Vec<ActivePortInfo>> {
    let uid = rustix::process::getuid().as_raw().to_string();
    let output = timeout(
        Duration::from_secs(5),
        Command::new("lsof")
            .env("PATH", enriched_path())
            .args([
                "-nP",
                "-a",
                "-u",
                &uid,
                "-iTCP:3000-9999",
                "-sTCP:LISTEN",
                "-Fpcn",
            ])
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("lsof timed out")??;
    // lsof exits 1 on an empty match set.
    ensure!(matches!(output.status.code(), Some(0 | 1)), "lsof failed");
    let mut ports = std::collections::BTreeMap::new();
    let mut pid = 0;
    let mut process_name = "";
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        if let Some(n) = line.strip_prefix('p') {
            pid = n.parse().unwrap_or_default();
            process_name = "";
        } else if let Some(name) = line.strip_prefix('c') {
            process_name = name;
        } else if let Some((host, number)) = line.strip_prefix('n').and_then(|s| s.rsplit_once(':'))
            && matches!(host, "*" | "127.0.0.1" | "[::1]" | "[::]" | "0.0.0.0")
            && let Ok(port @ 3000..=9999) = number.parse::<u16>()
            && pid > 0
        {
            ports.entry(port).or_insert_with(|| ActivePortInfo {
                port,
                process_name: process_name.into(),
                pid,
                url: format!("http://localhost:{port}"),
            });
        }
    }
    Ok(ports.into_values().collect())
}
#[cfg(not(unix))]
async fn ports() -> Result<Vec<ActivePortInfo>> {
    Ok(vec![])
}
