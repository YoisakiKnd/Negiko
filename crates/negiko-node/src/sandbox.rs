//! Bot operations use a second, narrower capability than the Node's allowed roots.
//! Model arguments never select an ambient path, shell executable or environment.
use crate::{NodeHandle, Origin};
use anyhow::{Context, Result, bail, ensure};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use negiko_protocol::{ControlOp as Op, FsEntry};
use sha2::{Digest, Sha256};
use std::{
    io::{ErrorKind, Read, Write},
    path::{Component, Path},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};
use uuid::Uuid;
const LIMIT: usize = 256 * 1024;
pub(super) fn relative<'a>(root: &Path, path: &'a str) -> Result<&'a Path> {
    let p = Path::new(path);
    let p = if p.is_absolute() {
        p.strip_prefix(root).context("outside workspace")?
    } else {
        p
    };
    ensure!(
        p.components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir)),
        "outside workspace"
    );
    Ok(if p.as_os_str().is_empty() {
        Path::new(".")
    } else {
        p
    })
}
pub(super) fn check_path(dir: &Dir, path: &Path) -> Result<()> {
    let mut prefix = std::path::PathBuf::new();
    for part in path.components() {
        prefix.push(part);
        match dir.symlink_metadata(&prefix) {
            Ok(m) => ensure!(!m.is_symlink(), "workspace symlink denied"),
            Err(e) if e.kind() == ErrorKind::NotFound => break,
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}
pub(super) fn read(dir: &Dir, path: &Path) -> Result<Option<(String, bool)>> {
    read_limited(dir, path, LIMIT)
}
pub(super) fn read_limited(dir: &Dir, path: &Path, limit: usize) -> Result<Option<(String, bool)>> {
    check_path(dir, path)?;
    if !dir.try_exists(path)? {
        return Ok(None);
    }
    ensure!(dir.metadata(path)?.is_file(), "not a regular file");
    let file = dir.open(path)?;
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    let truncated = bytes.len() > limit;
    bytes.truncate(limit);
    if let Err(e) = std::str::from_utf8(&bytes)
        && truncated
        && e.error_len().is_none()
    {
        bytes.truncate(e.valid_up_to());
    }
    Ok(Some((
        String::from_utf8(bytes).context("not UTF-8")?,
        truncated,
    )))
}
fn base_revision(dir: &Dir, path: &Path) -> Result<(String, String)> {
    let Some((text, truncated)) = read(dir, path)? else {
        return Ok((String::new(), "absent".into()));
    };
    ensure!(!truncated, "file too large");
    let revision = format!("{:x}", Sha256::digest(text.as_bytes()));
    Ok((text, revision))
}
fn write(dir: &Dir, path: &Path, content: &str) -> Result<()> {
    write_with_limit(dir, path, content, LIMIT)
}
pub(super) fn write_with_limit(
    dir: &Dir,
    path: &Path,
    content: &str,
    max_bytes: usize,
) -> Result<()> {
    ensure!(content.len() <= max_bytes, "file too large");
    check_path(dir, path)?;
    let name = path.file_name().context("missing filename")?;
    let parent = path.parent().context("missing parent")?;
    let folder = if parent.as_os_str().is_empty() {
        dir.try_clone()?
    } else {
        dir.create_dir_all(parent)?;
        dir.open_dir(parent)?
    };
    let temp = format!(".negiko-{}", Uuid::new_v4());
    let mut file = folder.open_with(&temp, OpenOptions::new().write(true).create_new(true))?;
    let result = (|| -> Result<()> {
        if folder.try_exists(name)? {
            let m = folder.symlink_metadata(name)?;
            ensure!(m.is_file(), "not a regular file");
            file.set_permissions(m.permissions())?;
        }
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        folder.rename(&temp, &folder, name)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = folder.remove_file(&temp);
    }
    result
}
impl NodeHandle {
    pub(crate) async fn workspace_op(&self, origin: Origin, op: Op) -> Result<Op> {
        let workspace = match &op {
            Op::LocalMkdir { path } => {
                let root = self
                    .0
                    .config
                    .allowed_roots
                    .iter()
                    .filter(|root| Path::new(path).starts_with(root))
                    .max_by_key(|root| root.components().count())
                    .context("outside allowed roots")?;
                let dir = Dir::open_ambient_dir(root, ambient_authority())?;
                let target = relative(root, path)?;
                check_path(&dir, target)?;
                dir.create_dir_all(target)?;
                return Ok(Op::Ack);
            }
            Op::LocalWorkspaceTree { workspace, .. }
            | Op::LocalWorkspaceRead { workspace, .. }
            | Op::LocalWorkspaceGit { workspace }
            | Op::LocalWorkspaceRules { workspace }
            | Op::LocalFsDiff { workspace, .. }
            | Op::LocalFsWrite { workspace, .. }
            | Op::LocalExec { workspace, .. } => workspace,
            _ => bail!("unsupported node request"),
        };
        let root = self.cwd(workspace)?;
        let parent = self
            .0
            .config
            .allowed_roots
            .iter()
            .find(|r| root.starts_with(r))
            .context("outside roots")?;
        // Reject a workspace replaced with a link to a sibling between turns.
        ensure!(
            Path::new(workspace) == root,
            "choose the canonical workspace directory"
        );
        let base = Dir::open_ambient_dir(parent, ambient_authority())?;
        // Never bind-mount a tenant-replaceable subdirectory. Enter the
        // requested cwd only after the stable tenant root has been isolated.
        let boundary = if self.0.cloud_workspace {
            parent
        } else {
            &root
        };
        let dir = if parent == &root {
            base
        } else {
            base.open_dir(root.strip_prefix(parent)?)?
        };
        match op {
            Op::LocalWorkspaceTree { path, .. } => {
                let p = relative(&root, &path)?;
                check_path(&dir, p)?;
                let mut entries = vec![];
                for e in dir.read_dir(p)?.take(2048) {
                    let e = e?;
                    let kind = e.file_type()?;
                    if kind.is_symlink() {
                        continue;
                    }
                    entries.push(FsEntry {
                        name: e.file_name().to_string_lossy().into_owned(),
                        is_dir: kind.is_dir(),
                        size_bytes: if kind.is_file() {
                            Some(e.metadata()?.len())
                        } else {
                            None
                        },
                    });
                }
                entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
                Ok(Op::LocalFsEntries { entries })
            }
            Op::LocalWorkspaceRead { path, .. } => {
                let (content, truncated) =
                    read(&dir, relative(&root, &path)?)?.context("file not found")?;
                Ok(Op::LocalFsContent { content, truncated })
            }
            Op::LocalFsDiff { path, content, .. } => {
                ensure!(content.len() <= LIMIT, "file too large");
                let p = relative(&root, &path)?;
                let (before, revision) = base_revision(&dir, p)?;
                let diff = similar::TextDiff::configure()
                    .timeout(Duration::from_secs(1))
                    .diff_lines(&before, &content)
                    .unified_diff()
                    .header(&format!("a/{}", p.display()), &format!("b/{}", p.display()))
                    .to_string();
                Ok(Op::LocalFsDiffPreview {
                    path,
                    unified_diff: diff,
                    revision,
                })
            }
            Op::LocalFsWrite {
                path,
                content,
                revision,
                ..
            } => {
                let p = relative(&root, &path)?;
                if origin == Origin::Hub {
                    self.confirm_program("Bot: replace file", &root.join(p))
                        .await?;
                    self.authorize(origin)?;
                }
                ensure!(
                    base_revision(&dir, p)?.1 == revision,
                    "file changed since preview; request a new diff"
                );
                write(&dir, p, &content)?;
                Ok(Op::Ack)
            }
            Op::LocalWorkspaceRules { .. } => {
                const MAX_RULES_BYTES: usize = 64 * 1024;
                let mut files = Vec::new();
                let mut combined = String::new();
                for name in [
                    "SOUL.md",
                    "USER.md",
                    "MEMORY.md",
                    "IDENTITY.md",
                    "AGENTS.md",
                    "CLAUDE.md",
                ] {
                    let rel = Path::new(name);
                    let Ok(Some((text, _))) = read(&dir, rel) else {
                        continue;
                    };
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let section = format!("# {name}\n\n{trimmed}\n");
                    let remaining = MAX_RULES_BYTES.saturating_sub(combined.len());
                    if remaining == 0 {
                        break;
                    }
                    if !combined.is_empty() {
                        if remaining <= 1 {
                            break;
                        }
                        combined.push('\n');
                    }
                    let rem = MAX_RULES_BYTES.saturating_sub(combined.len());
                    if section.len() <= rem {
                        combined.push_str(&section);
                    } else {
                        let end = section.floor_char_boundary(rem);
                        combined.push_str(&section[..end]);
                    }
                    files.push(name.to_owned());
                }
                Ok(Op::LocalWorkspaceRulesLoaded {
                    files,
                    combined_prompt: combined,
                })
            }
            Op::LocalWorkspaceGit { .. } => {
                execute(
                    boundary,
                    &root,
                    "git --no-optional-locks -c core.fsmonitor=false status --short --branch",
                    Some(10000),
                )
                .await
            }
            Op::LocalExec {
                command,
                timeout_ms,
                ..
            } => {
                if origin == Origin::Hub {
                    self.confirm_program(&format!("Bot command: {command:?}"), &root)
                        .await?;
                    self.authorize(origin)?;
                }
                let mut result = execute(boundary, &root, &command, timeout_ms).await?;
                if let Op::LocalExecOutput { stdout, stderr, .. } = &mut result {
                    *stdout = self.0.savings.compress(Some(&command), stdout).await;
                    *stderr = self.0.savings.compress(Some(&command), stderr).await;
                }
                Ok(result)
            }
            _ => bail!("unsupported workspace operation"),
        }
    }
}
// A cwd is not a sandbox. All three launch paths fail closed without the OS
// sandbox. Only the fixed Git clone command may open network connections.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Process {
    Shell,
    Terminal,
    Clone,
}
fn shell(root: &Path) -> Result<Command> {
    let mut cmd = confined(root, Process::Shell)?;
    cmd.arg("/bin/sh");
    Ok(cmd)
}
#[cfg(target_os = "macos")]
pub(super) fn confined(root: &Path, purpose: Process) -> Result<Command> {
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    let mut policy = String::from(
        r#"(version 1)
 (deny default)
 (allow process-exec process-fork sysctl-read)
 (allow file-read* (literal "/") (literal "/private/var/select/sh") (literal "/dev/null")
 (subpath "/opt/homebrew") (subpath "/usr/local") (literal "/dev/urandom") (literal "/dev/random")
 (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/lib") (subpath "/System/Library")
 (subpath "/private/preboot") (subpath "/Library/Developer/CommandLineTools/usr")
 (subpath "/Applications/Xcode.app/Contents/Developer/usr") (subpath (param "ROOT")))
 (allow file-write* (literal "/dev/null") (subpath (param "ROOT")))"#,
    );
    if purpose == Process::Terminal {
        policy.push_str(r#"(allow file-read* file-write* file-ioctl (literal "/dev/tty"))"#);
    }
    // Shell cd and Git ref locks stat ancestors of the absolute path.
    // Permit stat on those exact directories only, never listing or sibling reads.
    for (index, ancestor) in root.ancestors().skip(1).enumerate() {
        cmd.arg("-D")
            .arg(format!("P{index}={}", ancestor.display()));
        policy.push_str(&format!(
            r#"(allow file-read-metadata (literal (param "P{index}")))"#
        ));
    }
    if purpose == Process::Clone {
        policy.push_str(r#"(allow network-outbound (remote tcp) (remote udp))
        (allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")
            (global-name "com.apple.mDNSResponder") (global-name "com.apple.SystemConfiguration.configd")
            (global-name "com.apple.trustd.agent"))
        (allow file-read* (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf")
            (subpath "/private/etc/ssl") (subpath "/private/etc/ssh") (subpath "/Library/Keychains"))"#);
    }
    cmd.arg("-D")
        .arg(format!("ROOT={}", root.to_str().context("invalid path")?))
        .arg("-p")
        .arg(policy);
    Ok(cmd)
}
#[cfg(target_os = "linux")]
pub(super) fn confined(root: &Path, purpose: Process) -> Result<Command> {
    let mut cmd = Command::new("/usr/bin/bwrap");
    cmd.args([
        "--die-with-parent",
        "--unshare-all",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
    ]);
    if purpose != Process::Terminal {
        cmd.arg("--new-session");
    }
    if purpose == Process::Clone {
        cmd.arg("--share-net");
        for path in [
            "/etc/resolv.conf",
            "/etc/hosts",
            "/etc/nsswitch.conf",
            "/etc/ssl/certs",
            "/usr/share/ca-certificates",
            "/usr/libexec/git-core",
        ] {
            if Path::new(path).exists() {
                cmd.args(["--ro-bind", path, path]);
            }
        }
    }
    for path in ["/bin", "/usr/bin", "/usr/lib", "/lib", "/lib64"] {
        if Path::new(path).exists() {
            cmd.args(["--ro-bind", path, path]);
        }
    }
    cmd.arg("--bind")
        .arg(root)
        .arg(root)
        .arg("--chdir")
        .arg(root)
        .arg("--");
    Ok(cmd)
}
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(super) fn confined(_: &Path, _: Process) -> Result<Command> {
    bail!("no supported shell sandbox on this OS")
}
#[cfg(unix)]
struct Group(rustix::process::Pid);
#[cfg(unix)]
impl Drop for Group {
    fn drop(&mut self) {
        let _ = rustix::process::kill_process_group(self.0, rustix::process::Signal::KILL);
    }
}
async fn drain(mut pipe: impl AsyncRead + Unpin, buf: &mut Vec<u8>) -> std::io::Result<()> {
    (&mut pipe).take(LIMIT as u64).read_to_end(buf).await?;
    tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await?;
    Ok(())
}
fn bounded(data: Vec<u8>, limit: usize) -> String {
    let mut s = String::from_utf8_lossy(&data).into_owned();
    s.truncate(s.floor_char_boundary(limit));
    s
}
async fn execute(boundary: &Path, root: &Path, command: &str, timeout: Option<u64>) -> Result<Op> {
    let mut cmd = shell(boundary)?;
    if boundary != root {
        cmd.args(["-c", r#"cd "$1" || exit 1; exec /bin/sh -c "$2""#, "negiko"])
            .arg(root)
            .arg(command);
    } else {
        cmd.args(["-c", command]);
    }
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(target_os = "macos")]
    let path = "/opt/homebrew/bin:/usr/local/bin:/Library/Developer/CommandLineTools/usr/bin:/Applications/Xcode.app/Contents/Developer/usr/bin:/usr/bin:/bin";
    #[cfg(not(target_os = "macos"))]
    let path = "/usr/bin:/bin";
    let mut child = cmd
        .current_dir(boundary)
        .env_clear()
        .env("PATH", path)
        .env("HOME", root)
        .env("TMPDIR", root)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CEILING_DIRECTORIES", root.parent().unwrap_or(root))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("cannot launch confined shell")?;
    #[cfg(unix)]
    let _group = Group(
        rustix::process::Pid::from_raw(child.id().context("no pid")? as i32)
            .context("invalid pid")?,
    );
    let mut out = vec![];
    let mut err = vec![];
    let stdout = child.stdout.take().context("missing stdout")?;
    let stderr = child.stderr.take().context("missing stderr")?;
    let result = tokio::time::timeout(
        Duration::from_millis(timeout.unwrap_or(30000).clamp(1, 120000)),
        async {
            tokio::try_join!(
                child.wait(),
                drain(stdout, &mut out),
                drain(stderr, &mut err)
            )
        },
    )
    .await;
    let timed_out = result.is_err();
    let exit_code = result.ok().transpose()?.and_then(|(s, _, _)| s.code());
    // A flood on stdout must not consume the space for the failure on stderr.
    let stderr = bounded(err, LIMIT);
    let stdout = bounded(out, LIMIT - stderr.len());
    Ok(Op::LocalExecOutput {
        exit_code,
        stdout,
        stderr,
        timed_out,
    })
}
