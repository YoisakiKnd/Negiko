//! Confined Git inspection, staging, commit, branch, and parallel worktree lifecycle.
use crate::{NodeHandle, Origin, sandbox};
use anyhow::{Context, Result, bail, ensure};
use cap_std::{ambient_authority, fs::Dir};
use negiko_protocol::{ControlOp as Op, GitChange, WorktreeInfo};
use similar::TextDiff;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tokio::process::Command;

const MAX_DIFF_BYTES: usize = 512 * 1024;

pub(crate) async fn git(cwd: &Path, args: &[&str]) -> Result<Vec<u8>> {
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

async fn git_output(cwd: &Path, args: &[&str]) -> Result<std::process::Output> {
    Ok(Command::new("git")
        .current_dir(cwd)
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(args)
        .kill_on_drop(true)
        .output()
        .await?)
}

pub(crate) fn validate_git_ref(value: &str) -> Result<&str> {
    let trimmed = value.trim();
    ensure!(
        !trimmed.is_empty()
            && !trimmed.starts_with('-')
            && !trimmed.chars().any(|c| c.is_control() || c.is_whitespace()),
        "invalid git ref"
    );
    Ok(trimmed)
}

fn validate_branch_name(value: &str) -> Result<&str> {
    let trimmed = validate_git_ref(value)?;
    ensure!(
        !trimmed.contains("..") && !trimmed.ends_with('/') && !trimmed.ends_with(".lock"),
        "invalid git branch name"
    );
    Ok(trimmed)
}

pub(crate) fn sanitize_slug(name: &str) -> Result<String> {
    let mut slug = String::with_capacity(name.len());
    let mut prev_dash = false;
    for ch in name.trim().chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || lower == '_' {
            slug.push(lower);
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let slug = slug.trim_matches('-').chars().take(64).collect::<String>();
    ensure!(
        !slug.is_empty() && slug != "." && slug != "..",
        "invalid worktree name"
    );
    Ok(slug)
}

pub(crate) async fn git_status(cwd: &Path) -> Result<Op> {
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

pub(crate) async fn changed_files(cwd: &Path) -> Vec<String> {
    let Ok(raw) = git(cwd, &["status", "--porcelain=v1", "-z"]).await else {
        return vec![];
    };
    let mut files = Vec::new();
    let mut records = raw.split(|b| *b == 0).filter(|r| !r.is_empty());
    while let Some(record) = records.next() {
        if record.len() >= 4 && record[2] == b' ' {
            if record[..2].iter().any(|b| matches!(b, b'R' | b'C')) {
                let _ = records.next();
            }
            files.push(String::from_utf8_lossy(&record[3..]).into_owned());
        }
    }
    files
}

async fn repo_paths(cwd: &Path) -> Result<(PathBuf, PathBuf)> {
    let top = String::from_utf8(git(cwd, &["rev-parse", "--show-toplevel"]).await?)?;
    let repo_root = PathBuf::from(top.trim()).canonicalize()?;
    let common = String::from_utf8(git(cwd, &["rev-parse", "--git-common-dir"]).await?)?;
    let common_path = PathBuf::from(common.trim());
    let common_dir = if common_path.is_absolute() {
        common_path
    } else {
        cwd.join(common_path)
    }
    .canonicalize()?;
    Ok((repo_root, common_dir))
}

fn ensure_negiko_excluded(common_dir: &Path) -> Result<()> {
    let info_dir = common_dir.join("info");
    fs::create_dir_all(&info_dir)?;
    let exclude = info_dir.join("exclude");
    let existing = if exclude.try_exists()? {
        fs::read_to_string(&exclude)?
    } else {
        String::new()
    };
    if existing.lines().any(|l| {
        let trimmed = l.trim();
        trimmed == ".negiko/" || trimmed == ".negiko" || trimmed == "/.negiko/"
    }) {
        return Ok(());
    }
    let mut next = existing;
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    next.push_str(".negiko/\n");
    let mut tmp = tempfile::NamedTempFile::new_in(&info_dir)?;
    tmp.write_all(next.as_bytes())?;
    tmp.as_file().sync_all()?;
    tmp.persist(&exclude)?;
    Ok(())
}

async fn parse_worktrees(cwd: &Path, managed_root: &Path) -> Result<Vec<WorktreeInfo>> {
    let list = git(cwd, &["worktree", "list", "--porcelain", "-z"]).await?;
    let mut out = Vec::new();
    let mut path: Option<String> = None;
    let mut head = String::new();
    let mut branch: Option<String> = None;

    let flush = |out: &mut Vec<WorktreeInfo>,
                 path: &mut Option<String>,
                 head: &mut String,
                 branch: &mut Option<String>| {
        if let Some(p) = path.take() {
            let is_main = out.is_empty();
            let canonical = Path::new(&p)
                .canonicalize()
                .unwrap_or_else(|_| PathBuf::from(&p));
            let is_managed = !is_main && canonical.starts_with(managed_root);
            out.push(WorktreeInfo {
                path: canonical.to_string_lossy().into_owned(),
                branch: branch.take(),
                head: std::mem::take(head),
                is_main,
                is_managed,
            });
        }
    };

    for record in list.split(|b| *b == 0) {
        if record.is_empty() {
            flush(&mut out, &mut path, &mut head, &mut branch);
            continue;
        }
        let text = String::from_utf8_lossy(record);
        if let Some(p) = text.strip_prefix("worktree ") {
            flush(&mut out, &mut path, &mut head, &mut branch);
            path = Some(p.to_owned());
        } else if let Some(h) = text.strip_prefix("HEAD ") {
            head = h.to_owned();
        } else if let Some(b) = text.strip_prefix("branch ") {
            branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).to_owned());
        }
    }
    flush(&mut out, &mut path, &mut head, &mut branch);
    Ok(out)
}

fn bound_diff(bytes: Vec<u8>) -> (String, bool) {
    let mut truncated = bytes.len() > MAX_DIFF_BYTES;
    let slice = if truncated {
        &bytes[..MAX_DIFF_BYTES]
    } else {
        &bytes[..]
    };
    let mut text = String::from_utf8_lossy(slice).into_owned();
    if text.len() > MAX_DIFF_BYTES {
        text.truncate(text.floor_char_boundary(MAX_DIFF_BYTES));
        truncated = true;
    }
    (text, truncated)
}

impl NodeHandle {
    pub(crate) async fn git_diff(
        &self,
        cwd: &str,
        path: Option<String>,
        staged: bool,
        base_ref: Option<String>,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        if let Some(ref base) = base_ref {
            validate_git_ref(base)?;
        }
        let rel = path
            .as_deref()
            .map(|p| sandbox::relative(&cwd, p).map(Path::to_path_buf))
            .transpose()?;

        // Untracked single-file preview via symlink-safe cap_std read.
        if !staged
            && base_ref.is_none()
            && let Some(ref rel_path) = rel
            && let Some(rel_str) = rel_path.to_str()
        {
            let status_raw = git(&cwd, &["status", "--porcelain=v1", "--", rel_str]).await?;
            let status_text = String::from_utf8_lossy(&status_raw);
            if status_text.starts_with("?? ") {
                let dir = Dir::open_ambient_dir(&cwd, ambient_authority())?;
                if let Some((content, read_trunc)) = sandbox::read(&dir, rel_path)? {
                    let diff = TextDiff::from_lines("", &content)
                        .unified_diff()
                        .header("/dev/null", &format!("b/{rel_str}"))
                        .to_string();
                    let (unified_diff, diff_trunc) = bound_diff(diff.into_bytes());
                    return Ok(Op::LocalGitDiffPreview {
                        path,
                        unified_diff,
                        truncated: read_trunc || diff_trunc,
                    });
                }
            }
        }

        let mut args: Vec<String> = vec!["diff".into()];
        if staged {
            args.push("--cached".into());
        }
        if let Some(base) = base_ref {
            args.push(base);
        }
        if let Some(rel_path) = rel {
            args.push("--".into());
            args.push(rel_path.to_string_lossy().into_owned());
        }
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let raw = git(&cwd, &arg_refs).await?;
        let (unified_diff, truncated) = bound_diff(raw);
        Ok(Op::LocalGitDiffPreview {
            path,
            unified_diff,
            truncated,
        })
    }

    pub(crate) async fn git_stage(
        &self,
        origin: Origin,
        cwd: &str,
        paths: Vec<String>,
        stage: bool,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        ensure!(!paths.is_empty(), "no paths specified");
        if origin == Origin::Hub {
            self.confirm_program(if stage { "git add" } else { "git unstage" }, &cwd)
                .await?;
            self.authorize(origin)?;
        }
        let mut rels = Vec::with_capacity(paths.len());
        for p in &paths {
            let rel = sandbox::relative(&cwd, p)?;
            let s = rel.to_string_lossy().into_owned();
            ensure!(!s.is_empty(), "empty git path");
            rels.push(s);
        }
        if stage {
            let mut args = vec!["add", "--"];
            args.extend(rels.iter().map(String::as_str));
            git(&cwd, &args).await?;
        } else {
            let has_head = git_output(&cwd, &["rev-parse", "--verify", "HEAD"])
                .await?
                .status
                .success();
            let mut args = if has_head {
                vec!["reset", "HEAD", "--"]
            } else {
                vec!["rm", "--cached", "--"]
            };
            args.extend(rels.iter().map(String::as_str));
            git(&cwd, &args).await?;
        }
        git_status(&cwd).await
    }

    pub(crate) async fn git_commit(
        &self,
        origin: Origin,
        cwd: &str,
        message: String,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        let msg = message.trim();
        ensure!(!msg.is_empty(), "commit message cannot be empty");
        if origin == Origin::Hub {
            self.confirm_program("git commit", &cwd).await?;
            self.authorize(origin)?;
        }
        git(&cwd, &["commit", "-m", msg]).await?;
        let hash = String::from_utf8(git(&cwd, &["rev-parse", "--short", "HEAD"]).await?)?;
        let summary = String::from_utf8(git(&cwd, &["log", "-1", "--pretty=%s"]).await?)?;
        Ok(Op::LocalGitCommitted {
            commit_hash: hash.trim().to_owned(),
            summary: summary.trim().to_owned(),
        })
    }

    pub(crate) async fn git_branches(&self, cwd: &str) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        let (repo_root, _) = repo_paths(&cwd).await?;
        let managed_root = repo_root.join(".negiko/worktrees");
        let cur_out = git_output(&cwd, &["symbolic-ref", "--short", "HEAD"]).await?;
        let current = if cur_out.status.success() {
            let s = String::from_utf8_lossy(&cur_out.stdout).trim().to_owned();
            (!s.is_empty()).then_some(s)
        } else {
            None
        };
        let raw_branches = git(&cwd, &["branch", "--format=%(refname:short)"]).await?;
        let branches = String::from_utf8_lossy(&raw_branches)
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        let worktrees = parse_worktrees(&cwd, &managed_root).await?;
        Ok(Op::LocalGitBranchList {
            current,
            branches,
            worktrees,
        })
    }

    pub(crate) async fn git_checkout(
        &self,
        origin: Origin,
        cwd: &str,
        branch: String,
        create: bool,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        let branch = validate_branch_name(&branch)?;
        if origin == Origin::Hub {
            self.confirm_program(&format!("git checkout {branch}"), &cwd)
                .await?;
            self.authorize(origin)?;
        }
        if create {
            git(&cwd, &["checkout", "-b", branch]).await?;
        } else {
            git(&cwd, &["checkout", branch]).await?;
        }
        git_status(&cwd).await
    }

    pub(crate) async fn create_worktree_info(
        &self,
        origin: Origin,
        cwd: &str,
        name: &str,
        base_ref: Option<String>,
    ) -> Result<WorktreeInfo> {
        let cwd = self.cwd(cwd)?;
        let (repo_root, common_dir) = repo_paths(&cwd).await?;
        // Ensure repo_root itself is within allowed_roots.
        self.cwd(&repo_root.to_string_lossy())?;
        let slug = sanitize_slug(name)?;
        if let Some(ref base) = base_ref {
            validate_git_ref(base)?;
        }
        if origin == Origin::Hub {
            self.confirm_program(&format!("git worktree create negiko/{slug}"), &repo_root)
                .await?;
            self.authorize(origin)?;
        }
        ensure_negiko_excluded(&common_dir)?;
        let managed_root = repo_root.join(".negiko/worktrees");
        fs::create_dir_all(&managed_root)?;
        let wt_path = managed_root.join(&slug);
        ensure!(!wt_path.try_exists()?, "worktree path already exists");
        let branch = format!("negiko/{slug}");
        let wt_str = wt_path.to_string_lossy().into_owned();
        let mut args = vec!["worktree", "add", "-b", &branch, &wt_str];
        if let Some(ref base) = base_ref {
            args.push(base);
        }
        git(&cwd, &args).await?;
        let canonical_wt = wt_path.canonicalize()?;
        let head = String::from_utf8(git(&canonical_wt, &["rev-parse", "HEAD"]).await?)?
            .trim()
            .to_owned();
        Ok(WorktreeInfo {
            path: canonical_wt.to_string_lossy().into_owned(),
            branch: Some(branch),
            head,
            is_main: false,
            is_managed: true,
        })
    }

    pub(crate) async fn worktree_create(
        &self,
        origin: Origin,
        cwd: &str,
        name: String,
        base_ref: Option<String>,
    ) -> Result<Op> {
        let worktree = self
            .create_worktree_info(origin, cwd, &name, base_ref)
            .await?;
        Ok(Op::LocalWorktreeCreated { worktree })
    }

    pub(crate) async fn worktree_merge(
        &self,
        origin: Origin,
        cwd: &str,
        worktree_path: String,
        remove_after: bool,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        let wt_path = self.cwd(&worktree_path)?;
        let (repo_root, _) = repo_paths(&cwd).await?;
        let managed_root = repo_root.join(".negiko/worktrees");
        let worktrees = parse_worktrees(&cwd, &managed_root).await?;
        let wt_str = wt_path.to_string_lossy();
        let entry = worktrees
            .into_iter()
            .find(|w| w.path == wt_str)
            .context("unknown git worktree")?;
        ensure!(!entry.is_main, "cannot merge main worktree into itself");
        let branch = entry
            .branch
            .context("worktree is detached and has no branch to merge")?;
        if origin == Origin::Hub {
            self.confirm_program(&format!("git merge {branch}"), &cwd)
                .await?;
            self.authorize(origin)?;
        }
        let dirty = git(&wt_path, &["status", "--porcelain"]).await?;
        ensure!(
            dirty.iter().all(|b| b.is_ascii_whitespace()),
            "worktree has uncommitted changes"
        );
        git(&cwd, &["merge", "--no-edit", &branch]).await?;
        let commit_hash = String::from_utf8(git(&cwd, &["rev-parse", "--short", "HEAD"]).await?)?
            .trim()
            .to_owned();
        let mut removed = false;
        if remove_after {
            git(&cwd, &["worktree", "remove", &wt_str]).await?;
            if branch.starts_with("negiko/") {
                let _ = git(&cwd, &["branch", "-d", &branch]).await;
            }
            removed = true;
        }
        Ok(Op::LocalWorktreeMerged {
            commit_hash,
            removed,
        })
    }

    pub(crate) async fn worktree_remove(
        &self,
        origin: Origin,
        cwd: &str,
        worktree_path: String,
        force: bool,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        let wt_path = self.cwd(&worktree_path)?;
        let (repo_root, _) = repo_paths(&cwd).await?;
        let managed_root = repo_root.join(".negiko/worktrees");
        let worktrees = parse_worktrees(&cwd, &managed_root).await?;
        let wt_str = wt_path.to_string_lossy();
        let entry = worktrees
            .into_iter()
            .find(|w| w.path == wt_str)
            .context("unknown git worktree")?;
        if entry.is_main {
            bail!("cannot remove main worktree");
        }
        if origin == Origin::Hub {
            self.confirm_program(&format!("git worktree remove {wt_str}"), &cwd)
                .await?;
            self.authorize(origin)?;
        }
        if force {
            git(&cwd, &["worktree", "remove", "--force", &wt_str]).await?;
        } else {
            git(&cwd, &["worktree", "remove", &wt_str]).await?;
        }
        if let Some(branch) = entry.branch.filter(|b| b.starts_with("negiko/")) {
            let flag = if force { "-D" } else { "-d" };
            let _ = git(&cwd, &["branch", flag, &branch]).await;
        }
        Ok(Op::Ack)
    }
}
