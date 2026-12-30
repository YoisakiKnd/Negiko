use crate::{NodeHandle, Origin, config::Recipe};
use anyhow::{Context, Result, ensure};
use async_trait::async_trait;
use negiko_protocol::{ControlOp as Op, FsEntry, GitChange, SecurityMode};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};
use uuid::Uuid;

#[async_trait]
pub trait LocalConfirmation: Send + Sync {
    /// Invoked in the local process only. Never forward this decision to the hub.
    async fn confirm(&self, program: &str, target: &Path) -> bool;
}
pub struct DenyUnlisted;
#[async_trait]
impl LocalConfirmation for DenyUnlisted {
    async fn confirm(&self, _: &str, _: &Path) -> bool {
        false
    }
}

/// Normalize the editor name before both policy checks and execution.
fn editor_command(app: &str) -> Option<(&'static str, &'static str)> {
    match app {
        "vscode" | "code" => Some(("code", "Visual Studio Code")),
        "cursor" => Some(("cursor", "Cursor")),
        "zed" => Some(("zed", "Zed")),
        _ => None,
    }
}

fn launch(cmd: &mut Command) -> std::io::Result<tokio::process::Child> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

pub(crate) fn canonical_dir(path: &Path) -> Result<PathBuf> {
    let path = path.canonicalize()?;
    ensure!(path.is_dir(), "not a directory");
    Ok(path)
}

impl NodeHandle {
    pub(crate) fn checked(&self, path: impl AsRef<Path>) -> Result<PathBuf> {
        let path = path.as_ref().canonicalize()?;
        ensure!(
            self.0
                .config
                .allowed_roots
                .iter()
                .any(|root| path.starts_with(root)),
            "outside allowed roots"
        );
        Ok(path)
    }
    pub(crate) fn cwd(&self, path: &str) -> Result<PathBuf> {
        let path = self.checked(path)?;
        ensure!(path.is_dir(), "not a directory");
        Ok(path)
    }
    pub(crate) async fn confirm_program(&self, program: &str, target: &Path) -> Result<()> {
        if self.security_mode() == SecurityMode::PromptHighRisk {
            ensure!(
                self.0.confirm.confirm(program, target).await,
                "local approval required"
            );
        }
        Ok(())
    }
    pub(crate) async fn local(&self, op: Op, id: &str, origin: Origin) -> Result<Op> {
        match op {
            Op::LocalFsTree { path } => {
                let mut dir = fs::read_dir(self.cwd(&path)?).await?;
                let mut entries = vec![];
                while let Some(entry) = dir.next_entry().await? {
                    let meta = entry.metadata().await?;
                    if meta.is_symlink() && self.checked(entry.path()).is_err() {
                        continue;
                    }
                    entries.push(FsEntry {
                        name: entry.file_name().to_string_lossy().into_owned(),
                        is_dir: meta.is_dir(),
                        size_bytes: meta.is_file().then_some(meta.len()),
                    });
                }
                entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
                Ok(Op::LocalFsEntries { entries })
            }
            Op::LocalFsRead { path, max_bytes } => {
                let path = self.checked(path)?;
                ensure!(path.is_file(), "not a file");
                let limit = max_bytes.unwrap_or(65536).min(1024 * 1024);
                let mut data = Vec::new();
                fs::File::open(path)
                    .await?
                    .take(limit + 1)
                    .read_to_end(&mut data)
                    .await?;
                let truncated = data.len() > limit as usize;
                data.truncate(limit as usize);
                if let Err(e) = std::str::from_utf8(&data)
                    && truncated
                    && e.error_len().is_none()
                {
                    data.truncate(e.valid_up_to());
                }
                Ok(Op::LocalFsContent {
                    content: String::from_utf8(data).context("invalid UTF-8")?,
                    truncated,
                })
            }
            Op::LocalGitStatus { cwd } => git_status(&self.cwd(&cwd)?).await,
            Op::LocalOpenApp {
                app,
                target,
                line,
                column,
            } => {
                let target = self.checked(target)?;
                let editor = editor_command(&app);
                if editor.is_none() && !matches!(app.as_str(), "finder" | "open") {
                    self.confirm_program(&app, &target).await?;
                    self.authorize(origin)?;
                }
                let program = editor.map(|(cli, _)| cli).unwrap_or(if app == "finder" {
                    "open"
                } else {
                    &app
                });
                let mut cmd = Command::new(program);
                if app == "finder" {
                    cmd.arg("-R");
                }
                if let Some(line) = line.filter(|_| editor.is_some()) {
                    if app != "zed" {
                        cmd.arg("--goto");
                    }
                    cmd.arg(format!(
                        "{}:{line}:{}",
                        target.display(),
                        column.unwrap_or(1)
                    ));
                } else {
                    cmd.arg(&target);
                }
                let mut child = match (launch(&mut cmd), editor) {
                    (Err(e), Some((_, bundle)))
                        if cfg!(target_os = "macos")
                            && e.kind() == std::io::ErrorKind::NotFound =>
                    {
                        launch(Command::new("open").args(["-a", bundle]).arg(&target))?
                    }
                    (result, _) => result?,
                };
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
                Ok(Op::Ack)
            }
            Op::LocalRunRecipe { recipe_id, cwd } => {
                let recipe = self
                    .0
                    .definitions
                    .lock()
                    .unwrap()
                    .recipes
                    .iter()
                    .find(|r| r.id == recipe_id)
                    .context("unknown recipe")?
                    .clone();
                self.recipe(&recipe, self.cwd(&cwd)?, id, origin).await
            }
            other => self.workspace_op(origin, other).await,
        }
    }

    async fn recipe(&self, r: &Recipe, cwd: PathBuf, id: &str, origin: Origin) -> Result<Op> {
        let run_id = Uuid::new_v4();
        if r.run_in_pty {
            let session = self
                .0
                .ptys
                .scoped(origin)
                .open(
                    cwd,
                    Some(r.command.clone()),
                    r.args.clone(),
                    (24, 80),
                    id.to_owned(),
                    Some(run_id),
                )
                .await?;
            return Ok(Op::LocalRecipeStarted {
                run_id,
                pty_session_id: Some(session),
            });
        }
        let mut child = Command::new(&r.command)
            .args(&r.args)
            .current_dir(cwd)
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let stdout = child.stdout.take().context("no recipe stdout")?;
        let stderr = child.stderr.take().context("no recipe stderr")?;
        let bus = self.0.bus.scoped(origin);
        let id = id.to_owned();
        tokio::spawn(async move {
            let (status, out, err) = tokio::join!(child.wait(), capture(stdout), capture(stderr));
            bus.emit(
                &id,
                Op::LocalRecipeFinished {
                    run_id,
                    exit_code: status.ok().and_then(|s| s.code()),
                    output: out + &err,
                },
            );
        });
        Ok(Op::LocalRecipeStarted {
            run_id,
            pty_session_id: None,
        })
    }
}

async fn capture(mut reader: impl AsyncRead + Unpin) -> String {
    let mut bytes = vec![];
    let _ = (&mut reader).take(512 * 1024).read_to_end(&mut bytes).await;
    // Drain even after the preview fills, so verbose jobs cannot deadlock.
    let _ = tokio::io::copy(&mut reader, &mut tokio::io::sink()).await;
    String::from_utf8_lossy(&bytes).into_owned()
}

async fn git(cwd: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let out = Command::new("git")
        .current_dir(cwd)
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(args)
        .kill_on_drop(true)
        .output()
        .await?;
    ensure!(
        out.status.success(),
        "git: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(out.stdout)
}
async fn git_status(cwd: &Path) -> Result<Op> {
    let raw = git(cwd, &["status", "--porcelain=v1", "-b", "-z"]).await?;
    let mut records = raw.split(|b| *b == 0).filter(|r| !r.is_empty());
    let header = String::from_utf8_lossy(records.next().context("missing git branch")?);
    let branch = header
        .strip_prefix("## ")
        .context("invalid branch header")?;
    let branch = branch
        .strip_prefix("No commits yet on ")
        .or_else(|| branch.strip_prefix("Initial commit on "))
        .unwrap_or(branch);
    let branch = (!branch.starts_with("HEAD ("))
        .then(|| branch.split("...").next().unwrap_or_default().to_owned());
    let mut changes = vec![];
    while let Some(record) = records.next() {
        ensure!(record.len() >= 4 && record[2] == b' ', "invalid git status");
        let original_path = if record[..2].iter().any(|b| matches!(b, b'R' | b'C')) {
            Some(
                String::from_utf8_lossy(records.next().context("missing rename source")?)
                    .into_owned(),
            )
        } else {
            None
        };
        changes.push(GitChange {
            index_status: record[0] as char,
            worktree_status: record[1] as char,
            path: String::from_utf8_lossy(&record[3..]).into_owned(),
            original_path,
        });
    }
    let list = git(cwd, &["worktree", "list", "--porcelain", "-z"]).await?;
    let worktrees = list
        .split(|b| *b == 0)
        .filter_map(|r| r.strip_prefix(b"worktree "))
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .collect();
    Ok(Op::LocalGitState {
        branch,
        changes,
        worktrees,
    })
}
