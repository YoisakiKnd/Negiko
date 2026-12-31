use crate::{NodeHandle, Origin, config::Recipe, git_ops, sandbox};
use anyhow::{Context, Result, ensure};
use async_trait::async_trait;
use cap_std::{ambient_authority, fs::Dir};
use negiko_protocol::{ControlOp as Op, FsEntry, SecurityMode};
use sha2::{Digest, Sha256};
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

const MAX_SAVE_BYTES: usize = 2 * 1024 * 1024;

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
        if self.0.cloud_workspace {
            let root = &self.0.config.allowed_roots[0];
            let relative = sandbox::relative(root, path)?;
            let dir = Dir::open_ambient_dir(root, ambient_authority())?;
            sandbox::check_path(&dir, relative)?;
            dir.open_dir(relative)?;
            return Ok(if relative == Path::new(".") {
                root.clone()
            } else {
                root.join(relative)
            });
        }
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
            Op::LocalFsSave {
                path,
                content,
                expected_sha256,
            } => self.fs_save(origin, &path, &content, expected_sha256).await,
            Op::LocalFsRename { from_path, to_path } => {
                self.fs_rename(origin, &from_path, &to_path).await
            }
            Op::LocalFsDelete { path } => self.fs_delete(origin, &path).await,
            Op::LocalGitStatus { cwd } => git_ops::git_status(&self.cwd(&cwd)?).await,
            Op::LocalGitClone {
                url,
                directory_name,
                target_parent,
            } => {
                self.git_clone(origin, url, directory_name, target_parent)
                    .await
            }
            Op::LocalGitDiff {
                cwd,
                path,
                staged,
                base_ref,
                commit,
            } => self.git_diff(&cwd, path, staged, base_ref, commit).await,
            Op::LocalGitInit { cwd } => self.git_init(origin, &cwd).await,
            Op::LocalGitDiscard { cwd, paths } => self.git_discard(origin, &cwd, paths).await,
            Op::LocalGitSync { cwd, action } => self.git_sync(origin, &cwd, action).await,
            Op::LocalGitLog { cwd, limit } => self.git_log(&cwd, limit).await,
            Op::LocalGitStash { cwd, action } => self.git_stash(origin, &cwd, action).await,
            Op::LocalGitStage { cwd, paths, stage } => {
                self.git_stage(origin, &cwd, paths, stage).await
            }
            Op::LocalGitCommit { cwd, message } => self.git_commit(origin, &cwd, message).await,
            Op::LocalGitBranches { cwd } => self.git_branches(&cwd).await,
            Op::LocalGitCheckout {
                cwd,
                branch,
                create,
            } => self.git_checkout(origin, &cwd, branch, create).await,
            Op::LocalWorktreeCreate {
                cwd,
                name,
                base_ref,
            } => self.worktree_create(origin, &cwd, name, base_ref).await,
            Op::LocalWorktreeMerge {
                cwd,
                worktree_path,
                remove_after,
            } => {
                self.worktree_merge(origin, &cwd, worktree_path, remove_after)
                    .await
            }
            Op::LocalWorktreeRemove {
                cwd,
                worktree_path,
                force,
            } => {
                self.worktree_remove(origin, &cwd, worktree_path, force)
                    .await
            }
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
        let (env, mask) = self.recipe_env(&r.id, origin)?;
        if r.run_in_pty {
            ensure!(
                env.is_empty(),
                "recipe environments require captured output, not PTY"
            );
            let session = self
                .0
                .ptys
                .scoped(origin)
                .open(
                    Some(cwd),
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
            .envs(env)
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
            let mut output = out + &err;
            mask.clean(&mut output);
            bus.emit(
                &id,
                Op::LocalRecipeFinished {
                    run_id,
                    exit_code: status.ok().and_then(|s| s.code()),
                    output,
                },
            );
        });
        Ok(Op::LocalRecipeStarted {
            run_id,
            pty_session_id: None,
        })
    }
    fn root_and_relative(&self, raw: &str) -> Result<(PathBuf, PathBuf)> {
        if self.0.cloud_workspace {
            let root = &self.0.config.allowed_roots[0];
            return Ok((root.clone(), sandbox::relative(root, raw)?.to_owned()));
        }
        let candidate = Path::new(raw);
        let resolved = if candidate.try_exists().unwrap_or(false) {
            if candidate.symlink_metadata().is_ok_and(|m| m.is_symlink()) {
                anyhow::bail!("symlinks are not allowed");
            }
            candidate.canonicalize()?
        } else {
            let mut ancestor = candidate;
            let mut tail = Vec::new();
            loop {
                if ancestor.try_exists().unwrap_or(false) {
                    let mut base = ancestor.canonicalize()?;
                    for part in tail.into_iter().rev() {
                        base.push(part);
                    }
                    break base;
                }
                let name = ancestor.file_name().context("path parent does not exist")?;
                tail.push(name.to_os_string());
                ancestor = ancestor.parent().context("outside allowed roots")?;
            }
        };
        let root = self
            .0
            .config
            .allowed_roots
            .iter()
            .filter(|r| resolved.starts_with(r))
            .max_by_key(|r| r.components().count())
            .cloned()
            .context("outside allowed roots")?;
        let rel = sandbox::relative(&root, resolved.to_str().context("invalid UTF-8 path")?)?
            .to_path_buf();
        Ok((root, rel))
    }

    async fn fs_save(
        &self,
        origin: Origin,
        path: &str,
        content: &str,
        expected_sha256: Option<String>,
    ) -> Result<Op> {
        ensure!(content.len() <= MAX_SAVE_BYTES, "file too large");
        let (root, rel) = self.root_and_relative(path)?;
        ensure!(rel != Path::new("."), "cannot overwrite workspace root");
        if origin == Origin::Hub {
            self.confirm_program("Save file", &root.join(&rel)).await?;
            self.authorize(origin)?;
        }
        let dir = Dir::open_ambient_dir(&root, ambient_authority())?;
        sandbox::check_path(&dir, &rel)?;
        if let Some(expected) = expected_sha256 {
            let current_hash = if dir.try_exists(&rel)? {
                ensure!(dir.metadata(&rel)?.is_file(), "not a regular file");
                let mut existing = Vec::new();
                let mut reader = std::io::Read::take(dir.open(&rel)?, MAX_SAVE_BYTES as u64 + 1);
                std::io::Read::read_to_end(&mut reader, &mut existing)?;
                ensure!(existing.len() <= MAX_SAVE_BYTES, "file too large");
                format!("{:x}", Sha256::digest(&existing))
            } else {
                "absent".into()
            };
            ensure!(
                current_hash == expected,
                "file changed since last read (sha256 mismatch)"
            );
        }
        sandbox::write_with_limit(&dir, &rel, content, MAX_SAVE_BYTES)?;
        let sha256 = format!("{:x}", Sha256::digest(content.as_bytes()));
        Ok(Op::LocalFsSaved { sha256 })
    }

    async fn fs_rename(&self, origin: Origin, from_path: &str, to_path: &str) -> Result<Op> {
        let (from_root, from_rel) = self.root_and_relative(from_path)?;
        let (to_root, to_rel) = self.root_and_relative(to_path)?;
        ensure!(
            from_rel != Path::new(".") && to_rel != Path::new("."),
            "cannot rename an allowed root"
        );
        if origin == Origin::Hub {
            self.confirm_program("Rename path", &from_root.join(&from_rel))
                .await?;
            self.authorize(origin)?;
        }
        let from_dir = Dir::open_ambient_dir(&from_root, ambient_authority())?;
        let to_dir = Dir::open_ambient_dir(&to_root, ambient_authority())?;
        sandbox::check_path(&from_dir, &from_rel)?;
        sandbox::check_path(&to_dir, &to_rel)?;
        ensure!(from_dir.try_exists(&from_rel)?, "source path not found");
        if let Some(parent) = to_rel.parent().filter(|p| !p.as_os_str().is_empty()) {
            to_dir.create_dir_all(parent)?;
        }
        from_dir.rename(&from_rel, &to_dir, &to_rel)?;
        Ok(Op::Ack)
    }

    async fn fs_delete(&self, origin: Origin, path: &str) -> Result<Op> {
        let (root, rel) = self.root_and_relative(path)?;
        ensure!(rel != Path::new("."), "cannot delete an allowed root");
        if origin == Origin::Hub {
            self.confirm_program("Delete path", &root.join(&rel))
                .await?;
            self.authorize(origin)?;
        }
        let dir = Dir::open_ambient_dir(&root, ambient_authority())?;
        sandbox::check_path(&dir, &rel)?;
        let meta = dir.symlink_metadata(&rel).context("path not found")?;
        ensure!(!meta.is_symlink(), "refusing to delete symlink");
        if meta.is_dir() {
            dir.remove_dir(&rel)?;
        } else {
            dir.remove_file(&rel)?;
        }
        Ok(Op::Ack)
    }
}

pub(crate) async fn capture(mut reader: impl AsyncRead + Unpin) -> String {
    let mut bytes = vec![];
    let _ = (&mut reader).take(512 * 1024).read_to_end(&mut bytes).await;
    // Drain even after the preview fills, so verbose jobs cannot deadlock.
    let _ = tokio::io::copy(&mut reader, &mut tokio::io::sink()).await;
    String::from_utf8_lossy(&bytes).into_owned()
}
