//! Confined Git inspection, staging, commit, branch, and parallel worktree lifecycle.
use crate::{NodeHandle, Origin, sandbox};
use anyhow::{Context, Result, bail, ensure};
use cap_std::{ambient_authority, fs::Dir};
use negiko_protocol::{
    ControlOp as Op, GitChange, GitCommitEntry, GitStashAction, GitStashEntry, GitSyncAction,
    WorktreeInfo,
};
use similar::TextDiff;
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

const MAX_DIFF_BYTES: usize = 512 * 1024;
const GIT_SYNC_TIMEOUT: Duration = Duration::from_secs(25);

fn repository_name(url: &str) -> Result<String> {
    ensure!(
        url.len() <= 4096
            && !url
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || c == char::from(92)),
        "invalid repository URL"
    );
    let path = if let Some(scp) = url.strip_prefix("git@") {
        let (host, path) = scp.split_once(':').context("expected git@host:path")?;
        ensure!(
            !host.is_empty()
                && !host.starts_with('-')
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b)),
            "invalid Git host"
        );
        path.to_owned()
    } else {
        ensure!(
            ["https://", "http://", "ssh://"]
                .iter()
                .any(|prefix| url.starts_with(prefix)),
            "unsupported Git transport"
        );
        let parsed = reqwest::Url::parse(url)?;
        ensure!(
            parsed.host_str().is_some_and(|h| !h.starts_with('-'))
                && parsed.password().is_none()
                && parsed.query().is_none()
                && parsed.fragment().is_none(),
            "invalid repository URL"
        );
        ensure!(
            parsed.username().is_empty()
                || (parsed.scheme() == "ssh"
                    && !parsed.username().starts_with('-')
                    && parsed
                        .username()
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))),
            "invalid Git username"
        );
        if parsed.scheme() == "ssh" {
            ensure!(!url.contains('%'), "invalid SSH URL");
        }
        parsed.path().to_owned()
    };
    let path = path.trim_matches('/');
    ensure!(
        !path.is_empty()
            && !path.starts_with('-')
            && !path.split('/').any(|p| matches!(p, ".." | ".")),
        "invalid repository path"
    );
    let name = path.rsplit('/').next().unwrap();
    Ok(name
        .strip_suffix(".git")
        .unwrap_or(name)
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "._-".contains(c) {
                c
            } else {
                '-'
            }
        })
        .collect())
}

impl NodeHandle {
    pub(super) async fn git_clone(
        &self,
        origin: Origin,
        url: String,
        directory: Option<String>,
        parent: Option<String>,
    ) -> Result<Op> {
        let fallback = repository_name(&url)?;
        let name = directory.unwrap_or(fallback);
        ensure!(
            !matches!(name.as_str(), "" | "." | ".." | ".git")
                && name.len() <= 255
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
            "invalid clone directory"
        );
        let roots = &self.0.config.allowed_roots;
        let first = roots.first().context("no allowed roots")?;
        let parent = first.join(parent.as_deref().unwrap_or(""));
        let root = roots
            .iter()
            .filter(|r| parent.starts_with(r))
            .max_by_key(|r| r.components().count())
            .context("outside allowed roots")?;
        let relative = sandbox::relative(root, parent.to_str().context("invalid parent")?)?;
        let base = Dir::open_ambient_dir(root, ambient_authority())?;
        sandbox::check_path(&base, relative)?;
        let folder = base.open_dir(relative)?;
        let dest = parent.join(&name);
        if origin == Origin::Hub {
            self.confirm_program("git clone", &dest).await?;
            self.authorize(origin)?;
        }
        // Reserve a new directory (including against dangling symlinks). Do
        // not load hub credentials, URL rewrites, templates or shell hooks.
        folder.create_dir(&name)?;
        let mut cmd = if self.0.cloud_workspace {
            let mut cmd = sandbox::confined(root, sandbox::Process::Clone)?;
            #[cfg(target_os = "macos")]
            let git = [
                "/Library/Developer/CommandLineTools/usr/bin/git",
                "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
                "/usr/bin/git",
            ]
            .into_iter()
            .find(|p| Path::new(p).exists())
            .context("Git unavailable")?;
            #[cfg(not(target_os = "macos"))]
            let git = "/usr/bin/git";
            cmd.arg(git)
                .env_clear()
                .env("PATH", "/usr/bin:/bin")
                .env("HOME", "/var/empty")
                .env("TMPDIR", root)
                .env(
                    "GIT_SSH_COMMAND",
                    "/usr/bin/ssh -F /dev/null -oBatchMode=yes -oStrictHostKeyChecking=yes",
                );
            cmd
        } else {
            Command::new("git")
        };
        cmd.current_dir(root)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ALLOW_PROTOCOL", "http:https:ssh")
            .env("GIT_TERMINAL_PROMPT", "0")
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "http.followRedirects=false",
                "clone",
                "--",
                &url,
            ])
            .arg(&dest)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        let status = tokio::time::timeout(Duration::from_secs(120), cmd.status()).await;
        if !matches!(&status,Ok(Ok(s)) if s.success()) {
            let _ = folder.remove_dir(&name);
            status.context("git clone timed out")??;
            bail!("git clone failed");
        }
        sandbox::check_path(&folder, Path::new(&name))?;
        let path = self.checked(&dest)?;
        Ok(Op::LocalGitCloned {
            path: path.to_string_lossy().into_owned(),
        })
    }
}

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

pub(crate) fn parse_branch_header(header: &str) -> (Option<String>, Option<String>, u32, u32) {
    let rest = header.strip_prefix("## ").unwrap_or(header).trim();
    let rest = rest
        .strip_prefix("No commits yet on ")
        .or_else(|| rest.strip_prefix("Initial commit on "))
        .unwrap_or(rest);
    if rest.starts_with("HEAD (") {
        return (None, None, 0, 0);
    }
    let (names, tracking) = match rest.find(" [") {
        Some(idx) => (&rest[..idx], Some(&rest[idx + 2..])),
        None => (rest, None),
    };
    let (branch_raw, upstream_raw) = match names.split_once("...") {
        Some((b, u)) => (b.trim(), Some(u.trim())),
        None => (names.trim(), None),
    };
    let branch = (!branch_raw.is_empty()).then(|| branch_raw.to_owned());
    let upstream = upstream_raw
        .filter(|u| !u.is_empty())
        .map(ToOwned::to_owned);
    let mut ahead = 0u32;
    let mut behind = 0u32;
    if let Some(track) = tracking {
        let inner = track.trim_end_matches(']');
        for part in inner.split(',') {
            let part = part.trim();
            if let Some(n) = part.strip_prefix("ahead ") {
                ahead = n.trim().parse().unwrap_or(0);
            } else if let Some(n) = part.strip_prefix("behind ") {
                behind = n.trim().parse().unwrap_or(0);
            }
        }
    }
    (branch, upstream, ahead, behind)
}

pub(crate) fn is_not_a_git_repo_stderr(stderr: &[u8]) -> bool {
    let lower = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    lower.contains("not a git repository")
}

pub(crate) async fn git_status(cwd: &Path) -> Result<Op> {
    let out = git_output(cwd, &["status", "--porcelain=v1", "-b", "-z"]).await?;
    if !out.status.success() {
        if is_not_a_git_repo_stderr(&out.stderr) {
            return Ok(Op::LocalGitState {
                is_repo: false,
                branch: None,
                upstream: None,
                ahead: 0,
                behind: 0,
                changes: vec![],
                worktrees: vec![],
            });
        }
        bail!("git: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    let raw = out.stdout;
    let mut records = raw.split(|b| *b == 0).filter(|r| !r.is_empty());
    let header = String::from_utf8_lossy(records.next().context("missing git branch")?);
    ensure!(header.starts_with("## "), "invalid branch header");
    let (branch, upstream, ahead, behind) = parse_branch_header(&header);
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
        is_repo: true,
        branch,
        upstream,
        ahead,
        behind,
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
        commit: Option<String>,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        if let Some(ref base) = base_ref {
            validate_git_ref(base)?;
        }
        let rel = path
            .as_deref()
            .map(|p| sandbox::relative(&cwd, p).map(Path::to_path_buf))
            .transpose()?;

        if let Some(ref rev) = commit {
            let rev = validate_git_ref(rev)?;
            let mut args: Vec<String> = vec![
                "show".into(),
                "--format=".into(),
                "--patch".into(),
                "--no-color".into(),
                rev.to_owned(),
            ];
            if let Some(rel_path) = rel {
                args.push("--".into());
                args.push(rel_path.to_string_lossy().into_owned());
            }
            let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
            let raw = git(&cwd, &arg_refs).await?;
            let (unified_diff, truncated) = bound_diff(raw);
            return Ok(Op::LocalGitDiffPreview {
                path: path.or(commit),
                unified_diff,
                truncated,
            });
        }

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

    pub(crate) async fn git_init(&self, origin: Origin, cwd: &str) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        if origin == Origin::Hub {
            self.confirm_program("git init", &cwd).await?;
            self.authorize(origin)?;
        }
        git(&cwd, &["init"]).await?;
        git_status(&cwd).await
    }

    pub(crate) async fn git_discard(
        &self,
        origin: Origin,
        cwd: &str,
        paths: Vec<String>,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        ensure!(!paths.is_empty(), "no paths specified");
        if origin == Origin::Hub {
            self.confirm_program("git discard changes", &cwd).await?;
            self.authorize(origin)?;
        }
        let (repo_root, _) = repo_paths(&cwd).await?;
        // Ensure repo_root is also within allowed_roots so discards stay confined.
        self.cwd(&repo_root.to_string_lossy())?;

        let mut tracked: Vec<String> = Vec::new();
        let mut untracked: Vec<PathBuf> = Vec::new();

        for raw in &paths {
            let trimmed = raw.trim();
            ensure!(
                !trimmed.is_empty() && !trimmed.starts_with('-'),
                "invalid git path"
            );
            let rel = sandbox::relative(&cwd, trimmed)?;
            ensure!(
                !rel.as_os_str().is_empty()
                    && !rel
                        .components()
                        .any(|c| matches!(c, Component::Normal(name) if name == ".git")),
                "invalid git path"
            );
            let rel_str = rel.to_string_lossy().into_owned();
            let status_raw = git(&cwd, &["status", "--porcelain=v1", "--", &rel_str]).await?;
            let status_text = String::from_utf8_lossy(&status_raw);
            if status_text.starts_with("?? ") {
                untracked.push(rel.to_path_buf());
            } else {
                tracked.push(rel_str);
            }
        }

        if !tracked.is_empty() {
            let mut args = vec!["checkout", "--"];
            args.extend(tracked.iter().map(String::as_str));
            git(&cwd, &args).await?;
        }

        if !untracked.is_empty() {
            let dir = Dir::open_ambient_dir(&cwd, ambient_authority())?;
            for rel in untracked {
                if let Ok(meta) = dir.symlink_metadata(&rel) {
                    if meta.is_dir() {
                        dir.remove_dir_all(&rel)?;
                    } else {
                        dir.remove_file(&rel)?;
                    }
                }
            }
        }

        git_status(&cwd).await
    }

    pub(crate) async fn git_sync(
        &self,
        origin: Origin,
        cwd: &str,
        action: GitSyncAction,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        let (label, args): (&str, &[&str]) = match action {
            GitSyncAction::Fetch => ("git fetch", &["fetch", "--prune"]),
            GitSyncAction::Pull => ("git pull", &["pull", "--ff-only"]),
            GitSyncAction::Push => ("git push", &["push"]),
        };
        if origin == Origin::Hub {
            self.confirm_program(label, &cwd).await?;
            self.authorize(origin)?;
        }
        let out = tokio::time::timeout(
            GIT_SYNC_TIMEOUT,
            Command::new("git")
                .current_dir(&cwd)
                .env("GIT_TERMINAL_PROMPT", "0")
                .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
                .args(args)
                .kill_on_drop(true)
                .output(),
        )
        .await
        .context("git sync timed out")??;
        ensure!(
            out.status.success(),
            "git: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
        git_status(&cwd).await
    }

    pub(crate) async fn git_log(&self, cwd: &str, limit: u32) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        let has_head = git_output(&cwd, &["rev-parse", "--verify", "HEAD"])
            .await?
            .status
            .success();
        if !has_head {
            return Ok(Op::LocalGitCommits { commits: vec![] });
        }
        let count = if limit == 0 { 20 } else { limit.clamp(1, 30) };
        let limit_arg = format!("-n{count}");
        let raw = git(
            &cwd,
            &[
                "log",
                &limit_arg,
                "--format=%H%x1f%h%x1f%s%x1f%an%x1f%cr%x1f%D%x1e",
            ],
        )
        .await?;
        let text = String::from_utf8_lossy(&raw);
        let mut commits = Vec::new();
        for record in text.split('\x1e') {
            let trimmed = record.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parts: Vec<&str> = trimmed.split('\x1f').collect();
            if parts.len() < 5 {
                continue;
            }
            let refs = parts
                .get(5)
                .map(|r| {
                    r.split(',')
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .map(|s| s.strip_prefix("HEAD -> ").unwrap_or(s).to_owned())
                        .collect()
                })
                .unwrap_or_default();
            commits.push(GitCommitEntry {
                hash: parts[0].to_owned(),
                short_hash: parts[1].to_owned(),
                subject: parts[2].to_owned(),
                author: parts[3].to_owned(),
                relative_time: parts[4].to_owned(),
                refs,
            });
        }
        Ok(Op::LocalGitCommits { commits })
    }

    pub(crate) async fn git_stash(
        &self,
        origin: Origin,
        cwd: &str,
        action: GitStashAction,
    ) -> Result<Op> {
        let cwd = self.cwd(cwd)?;
        match action {
            GitStashAction::List => {}
            GitStashAction::Push { message } => {
                if origin == Origin::Hub {
                    self.confirm_program("git stash push", &cwd).await?;
                    self.authorize(origin)?;
                }
                let msg = message
                    .as_deref()
                    .map(str::trim)
                    .filter(|m| !m.is_empty() && !m.chars().any(char::is_control));
                if let Some(m) = msg {
                    git(&cwd, &["stash", "push", "-u", "-m", m]).await?;
                } else {
                    git(&cwd, &["stash", "push", "-u"]).await?;
                }
            }
            GitStashAction::Pop { index } => {
                if origin == Origin::Hub {
                    self.confirm_program("git stash pop", &cwd).await?;
                    self.authorize(origin)?;
                }
                let spec = format!("stash@{{{index}}}");
                git(&cwd, &["stash", "pop", &spec]).await?;
            }
            GitStashAction::Drop { index } => {
                if origin == Origin::Hub {
                    self.confirm_program("git stash drop", &cwd).await?;
                    self.authorize(origin)?;
                }
                let spec = format!("stash@{{{index}}}");
                git(&cwd, &["stash", "drop", &spec]).await?;
            }
        }
        let raw = git(&cwd, &["stash", "list", "--format=%gd%x1f%gs%x1f%cr%x1e"]).await?;
        let text = String::from_utf8_lossy(&raw);
        let mut entries = Vec::new();
        for (idx, record) in text
            .split('\x1e')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .enumerate()
        {
            let parts: Vec<&str> = record.split('\x1f').collect();
            if parts.len() < 3 {
                continue;
            }
            let parsed_index = parts[0]
                .strip_prefix("stash@{")
                .and_then(|s| s.strip_suffix('}'))
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(idx as u32);
            entries.push(GitStashEntry {
                index: parsed_index,
                message: parts[1].to_owned(),
                relative_time: parts[2].to_owned(),
            });
        }
        Ok(Op::LocalGitStashes { entries })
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
