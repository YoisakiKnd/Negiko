//! Catalog input is independent of ACP command/args. The pool supplies the
//! definitions with tui_command set, never the ACP sidecar command.
use super::notify::{Listener, inject_hooks};
use futures_util::{StreamExt, stream};
use std::{collections::BTreeMap, ffi::OsStr, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

#[derive(Debug, Clone)]
pub struct Tui {
    pub id: String,
    pub label: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
}

impl Tui {
    pub fn default_native(&self) -> bool {
        matches!(self.id.as_str(), "claude" | "claude-code" | "codex")
    }

    /// Spawn preparation for the pool. Pass listener.env only to this local
    /// PTY, and keep the listener alive until PTY exit. SSH gets neither.
    pub async fn prepare(
        &self,
        session: uuid::Uuid,
        remote: bool,
        negikod: &str,
    ) -> anyhow::Result<(Vec<String>, Option<Listener>)> {
        let mut args = self.args.clone();
        if remote {
            return Ok((args, None));
        }
        let listener = Listener::bind(session).await?;
        inject_hooks(&self.id, &mut args, negikod);
        Ok((args, Some(listener)))
    }
}

pub fn definitions(custom: impl IntoIterator<Item = Tui>) -> BTreeMap<String, Tui> {
    let builtins = [
        ("claude", "Claude Code"),
        ("codex", "Codex"),
        ("gemini", "Gemini CLI"),
    ]
    .map(|(command, label)| Tui {
        id: command.into(),
        label: label.into(),
        command: command.into(),
        args: vec![],
        env: BTreeMap::new(),
    });
    builtins
        .into_iter()
        .chain(custom)
        .map(|tui| (tui.id.clone(), tui))
        .collect()
}

#[derive(Debug)]
pub struct Probe {
    pub tui: Tui,
    pub available: bool,
    pub version: Option<String>,
}

pub async fn catalog(custom: impl IntoIterator<Item = Tui>) -> Vec<Probe> {
    catalog_with_path(custom, &crate::config::enriched_path()).await
}

pub async fn catalog_with_path(custom: impl IntoIterator<Item = Tui>, path: &OsStr) -> Vec<Probe> {
    stream::iter(definitions(custom).into_values())
        .map(|tui| probe(tui, path, Duration::from_secs(5)))
        .buffered(4)
        .collect()
        .await
}

fn command(program: &str, path: &OsStr) -> Command {
    let mut cmd = Command::new(program);
    cmd.env("PATH", path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    cmd
}

pub async fn probe(tui: Tui, path: &OsStr, limit: Duration) -> Probe {
    let program = &tui.command;
    #[cfg(unix)]
    let mut lookup = command("/bin/sh", path);
    #[cfg(unix)]
    lookup.args(["-c", r#"command -v "$1""#, "negiko", program]);
    #[cfg(windows)]
    let mut lookup = command("where.exe", path);
    #[cfg(windows)]
    lookup.arg(program);
    let available = !program.is_empty()
        && !program.starts_with('-')
        && matches!(timeout(limit,lookup.status()).await, Ok(Ok(s)) if s.success());
    let version = if available {
        timeout(limit, version(program, path)).await.ok().flatten()
    } else {
        None
    };
    Probe {
        tui,
        available,
        version,
    }
}

async fn version(program: &str, path: &OsStr) -> Option<String> {
    let mut child = command(program, path)
        .arg("--version")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?.take(4096);
    let mut err = child.stderr.take()?.take(4096);
    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    let (status, _, _) = tokio::try_join!(
        child.wait(),
        out.read_to_end(&mut stdout),
        err.read_to_end(&mut stderr)
    )
    .ok()?;
    if !status.success() {
        return None;
    }
    let bytes = if stdout.is_empty() { stderr } else { stdout };
    let version: String = String::from_utf8_lossy(&bytes)
        .trim()
        .lines()
        .next()?
        .chars()
        .filter(|c| !c.is_control())
        .take(256)
        .collect();
    (!version.is_empty()).then_some(version)
}
