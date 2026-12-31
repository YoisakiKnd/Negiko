//! OpenSSH profile validation, `~/.ssh/config` host discovery, and command builders.
//! Ported from Congminal's strict SSH argument rules (`!host.starts_with('-')`, `--`
//! delimiter, `-oRemoteCommand=none` for non-interactive channels, no shell injection).
use crate::config::AgentConfig;
use anyhow::{Context, Result, bail, ensure};
use negiko_protocol::{ControlOp as Op, GitChange, SshHostProfile};
use std::{collections::HashSet, fs, path::PathBuf, process::Stdio, time::Duration};
use tokio::process::Command;

const MAX_SSH_CONFIG_BYTES: u64 = 256 * 1024;
const MAX_REMOTE_DIFF_BYTES: usize = 512 * 1024;
const MAX_EXEC_OUTPUT_BYTES: usize = 256 * 1024;

#[cfg(windows)]
pub fn askpass_helper() -> Result<()> {
    use std::io::{Read, Write};
    let addr =
        std::net::SocketAddr::from(([127, 0, 0, 1], std::env::var("NEGIKO_AUTH_PORT")?.parse()?));
    let mut socket = std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(2))?;
    socket.set_read_timeout(Some(Duration::from_secs(32)))?;
    write!(
        socket,
        "{}\0{}\0",
        std::env::var("NEGIKO_AUTH_COOKIE")?,
        std::env::args().nth(1).unwrap_or_default()
    )?;
    let mut buf = zeroize::Zeroizing::new(Vec::with_capacity(8200));
    socket.take(8200).read_to_end(&mut buf)?;
    std::io::stdout().write_all(buf.strip_prefix(b"OK\n").context("SSH prompt declined")?)?;
    Ok(())
}
pub fn ssh_program() -> String {
    if let Ok(program) = std::env::var("NEGIKO_TEST_SSH_PROGRAM")
        && !program.trim().is_empty()
    {
        return program;
    }
    if cfg!(windows) {
        "ssh.exe".into()
    } else {
        "ssh".into()
    }
}

fn valid_text(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}

fn valid_forward(spec: &str) -> bool {
    valid_text(spec, 255) && !spec.starts_with('-') && !spec.chars().any(char::is_whitespace)
}

pub fn validate_profile(profile: &SshHostProfile) -> Result<()> {
    ensure!(
        valid_text(&profile.id, 128)
            && !profile.id.starts_with('-')
            && profile
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-:".contains(&b)),
        "invalid SSH host ID"
    );
    ensure!(valid_text(&profile.label, 128), "invalid SSH host label");
    ensure!(
        valid_text(&profile.host, 255)
            && !profile.host.starts_with('-')
            && profile
                .host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-:%".contains(&b)),
        "invalid SSH host"
    );
    if let Some(user) = &profile.user {
        ensure!(
            valid_text(user, 128)
                && !user.starts_with('-')
                && user
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
            "invalid SSH user"
        );
    }
    ensure!(profile.port != Some(0), "invalid SSH port");
    if let Some(identity) = &profile.identity_file {
        ensure!(valid_text(identity, 4096), "invalid SSH identity file");
    }
    if let Some(jump) = &profile.jump_host {
        ensure!(
            valid_text(jump, 4096) && !jump.starts_with('-'),
            "invalid SSH jump host"
        );
    }
    for spec in &profile.local_forwards {
        ensure!(valid_forward(spec), "invalid SSH local forward");
    }
    for spec in &profile.remote_forwards {
        ensure!(valid_forward(spec), "invalid SSH remote forward");
    }
    if let Some(dir) = &profile.default_dir {
        ensure!(valid_text(dir, 4096), "invalid SSH default directory");
    }
    if let Some(cmd) = &profile.sftp_command_override {
        ensure!(
            !cmd.is_empty()
                && !cmd[0].trim().is_empty()
                && !cmd[0].starts_with('-')
                && cmd.iter().all(|part| !part.contains('\0')),
            "invalid SFTP override command"
        );
    }
    if let Some(cmd) = &profile.monitor_command_override {
        ensure!(
            !cmd.is_empty()
                && !cmd[0].trim().is_empty()
                && !cmd[0].starts_with('-')
                && cmd.iter().all(|part| !part.contains('\0')),
            "invalid monitor override command"
        );
    }
    Ok(())
}

pub fn posix_single_quote(value: &str) -> String {
    let mut quoted = String::with_capacity(value.len() + 2);
    quoted.push('\'');
    for ch in value.chars() {
        if ch == '\'' {
            quoted.push_str("'\\''");
        } else {
            quoted.push(ch);
        }
    }
    quoted.push('\'');
    quoted
}

fn push_common_options(args: &mut Vec<String>, profile: &SshHostProfile) {
    if let Some(user) = &profile.user {
        args.extend(["-l".into(), user.clone()]);
    }
    if let Some(port) = profile.port {
        args.extend(["-p".into(), port.to_string()]);
    }
    if let Some(identity) = &profile.identity_file {
        args.extend(["-i".into(), identity.clone()]);
    }
    if let Some(jump) = &profile.jump_host {
        args.extend(["-J".into(), jump.clone()]);
    }
}

/// Interactive terminal command (`ssh -tt`) with optional port forwards and initial directory.
pub fn interactive_terminal_args(
    profile: &SshHostProfile,
    cwd: &str,
) -> Result<(String, Vec<String>)> {
    validate_profile(profile)?;
    let mut args = vec!["-tt".into(), "-oForkAfterAuthentication=no".into()];
    push_common_options(&mut args, profile);
    for spec in &profile.local_forwards {
        args.extend(["-L".into(), spec.clone()]);
    }
    for spec in &profile.remote_forwards {
        args.extend(["-R".into(), spec.clone()]);
    }
    args.extend(["--".into(), profile.host.clone()]);
    let dir = cwd.trim();
    if !dir.is_empty() && dir != "~" && dir != "." {
        ensure!(
            !dir.chars().any(char::is_control),
            "invalid remote directory"
        );
        args.push(format!(
            "cd {} && exec \"${{SHELL:-/bin/sh}}\" -l",
            posix_single_quote(dir)
        ));
    }
    Ok((ssh_program(), args))
}

/// Zero-daemon remote Harness command (`ssh -T`) for ACP 0.9.5 and Pi JSON-RPC over stdio.
pub fn remote_harness_args(
    profile: &SshHostProfile,
    cwd: &str,
    agent: &AgentConfig,
) -> Result<(String, Vec<String>)> {
    validate_profile(profile)?;
    let mut args = vec![
        "-T".into(),
        "-oForkAfterAuthentication=no".into(),
        "-oRemoteCommand=none".into(),
    ];
    push_common_options(&mut args, profile);
    args.extend(["--".into(), profile.host.clone()]);

    let mut script = String::new();
    let dir = cwd.trim();
    if !dir.is_empty() && dir != "." {
        ensure!(
            !dir.chars().any(char::is_control),
            "invalid remote directory"
        );
        if dir == "~" {
            script.push_str("cd ~ && ");
        } else {
            script.push_str(&format!("cd {} && ", posix_single_quote(dir)));
        }
    }
    for (k, v) in &agent.env {
        ensure!(
            !k.is_empty()
                && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && !v.contains('\0'),
            "invalid remote agent env"
        );
        script.push_str(&format!("{k}={} ", posix_single_quote(v)));
    }
    script.push_str("exec ");
    script.push_str(&posix_single_quote(&agent.command));
    for arg in &agent.args {
        script.push(' ');
        script.push_str(&posix_single_quote(arg));
    }
    args.push(script);
    Ok((ssh_program(), args))
}

/// Non-interactive SFTP v3 subsystem command (`ssh -T -s ... -- <host> sftp`).
pub fn sftp_subsystem_command(profile: &SshHostProfile) -> Result<(String, Vec<String>)> {
    validate_profile(profile)?;
    if let Some(override_cmd) = &profile.sftp_command_override {
        return Ok((override_cmd[0].clone(), override_cmd[1..].to_vec()));
    }
    let mut args = vec![
        "-T".into(),
        "-s".into(),
        "-oBatchMode=yes".into(),
        "-oForkAfterAuthentication=no".into(),
        "-oRemoteCommand=none".into(),
    ];
    push_common_options(&mut args, profile);
    args.extend(["--".into(), profile.host.clone(), "sftp".into()]);
    Ok((ssh_program(), args))
}

/// Build a bounded `RemoteTarget` for zero-daemon SSH Linux monitoring.
pub fn monitor_target(profile: &SshHostProfile) -> Result<negiko_monitor::RemoteTarget> {
    validate_profile(profile)?;
    let (program, extra_args) = if let Some(override_cmd) = &profile.monitor_command_override {
        (PathBuf::from(&override_cmd[0]), override_cmd[1..].to_vec())
    } else {
        (PathBuf::from(ssh_program()), vec![])
    };
    Ok(negiko_monitor::RemoteTarget {
        program,
        extra_args,
        host: profile.host.clone(),
        user: profile.user.clone(),
        port: profile.port,
        identity_file: profile.identity_file.clone(),
        jump_host: profile.jump_host.clone(),
    })
}

/// Non-interactive single-command execution over `ssh -T` (for remote Git & Bot tools).
pub fn exec_command_args(
    profile: &SshHostProfile,
    cwd: &str,
    remote_cmd: &str,
) -> Result<(String, Vec<String>)> {
    validate_profile(profile)?;
    ensure!(
        !remote_cmd.trim().is_empty() && !remote_cmd.contains('\0'),
        "invalid remote command"
    );
    let mut args = vec![
        "-T".into(),
        "-oBatchMode=yes".into(),
        "-oForkAfterAuthentication=no".into(),
        "-oRemoteCommand=none".into(),
    ];
    push_common_options(&mut args, profile);
    args.extend(["--".into(), profile.host.clone()]);
    let dir = cwd.trim();
    let full = if !dir.is_empty() && dir != "." {
        ensure!(
            !dir.chars().any(char::is_control),
            "invalid remote directory"
        );
        if dir == "~" {
            format!("cd ~ && {remote_cmd}")
        } else {
            format!("cd {} && {remote_cmd}", posix_single_quote(dir))
        }
    } else {
        remote_cmd.to_owned()
    };
    args.push(full);
    Ok((ssh_program(), args))
}

pub async fn ssh_exec(
    profile: &SshHostProfile,
    cwd: &str,
    command: &str,
    timeout_ms: Option<u64>,
) -> Result<Op> {
    let (program, mut args) = exec_command_args(profile, cwd, command)?;
    let mut cmd = Command::new(&program);
    let _auth = crate::askpass::install(
        cmd.as_std_mut(),
        &mut args,
        &profile.id,
        crate::askpass::current(),
    )?;
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(30_000).clamp(500, 120_000));
    let child = cmd
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("failed to spawn {program}"))?;

    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(out)) => Ok(Op::LocalExecOutput {
            exit_code: out.status.code(),
            stdout: truncate_utf8(&out.stdout, MAX_EXEC_OUTPUT_BYTES),
            stderr: truncate_utf8(&out.stderr, MAX_EXEC_OUTPUT_BYTES),
            timed_out: false,
        }),
        Ok(Err(err)) => Err(err.into()),
        Err(_) => Ok(Op::LocalExecOutput {
            exit_code: None,
            stdout: String::new(),
            stderr: "remote command timed out".into(),
            timed_out: true,
        }),
    }
}

pub async fn ssh_git_status(profile: &SshHostProfile, cwd: &str) -> Result<Op> {
    let dir = cwd.trim();
    ensure!(
        !dir.is_empty() && !dir.chars().any(char::is_control),
        "invalid remote git directory"
    );
    let remote_cmd = format!(
        "git -C {} --no-optional-locks status --porcelain=v1 -b -z",
        posix_single_quote(dir)
    );
    let (program, mut args) = exec_command_args(profile, ".", &remote_cmd)?;
    let mut cmd = Command::new(&program);
    let _auth = crate::askpass::install(
        cmd.as_std_mut(),
        &mut args,
        &profile.id,
        crate::askpass::current(),
    )?;
    let out = tokio::time::timeout(
        Duration::from_secs(35),
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("remote git status timed out")??;
    if !out.status.success() {
        if crate::git_ops::is_not_a_git_repo_stderr(&out.stderr) {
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
        bail!(
            "remote git: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    parse_porcelain_status(&out.stdout)
}

pub async fn ssh_git_diff(profile: &SshHostProfile, cwd: &str, path: Option<&str>) -> Result<Op> {
    let dir = cwd.trim();
    ensure!(
        !dir.is_empty() && !dir.chars().any(char::is_control),
        "invalid remote git directory"
    );
    let mut remote_cmd = format!(
        "git -C {} --no-optional-locks diff --no-color",
        posix_single_quote(dir)
    );
    if let Some(p) = path.map(str::trim).filter(|p| !p.is_empty()) {
        ensure!(
            !p.starts_with('-') && !p.chars().any(char::is_control),
            "invalid remote diff path"
        );
        remote_cmd.push_str(" -- ");
        remote_cmd.push_str(&posix_single_quote(p));
    }
    let (program, mut args) = exec_command_args(profile, ".", &remote_cmd)?;
    let mut cmd = Command::new(&program);
    let _auth = crate::askpass::install(
        cmd.as_std_mut(),
        &mut args,
        &profile.id,
        crate::askpass::current(),
    )?;
    let out = tokio::time::timeout(
        Duration::from_secs(35),
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("remote git diff timed out")??;
    ensure!(
        out.status.success(),
        "remote git diff: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    let truncated = out.stdout.len() > MAX_REMOTE_DIFF_BYTES;
    let unified_diff = truncate_utf8(&out.stdout, MAX_REMOTE_DIFF_BYTES);
    Ok(Op::LocalGitDiffPreview {
        path: path.map(str::to_owned),
        unified_diff,
        truncated,
    })
}

fn truncate_utf8(bytes: &[u8], limit: usize) -> String {
    let slice = &bytes[..bytes.len().min(limit)];
    match std::str::from_utf8(slice) {
        Ok(s) => s.to_owned(),
        Err(err) => {
            if bytes.len() > limit && err.error_len().is_none() {
                String::from_utf8_lossy(&slice[..err.valid_up_to()]).into_owned()
            } else {
                String::from_utf8_lossy(slice).into_owned()
            }
        }
    }
}

pub fn parse_porcelain_status(raw: &[u8]) -> Result<Op> {
    let mut records = raw.split(|b| *b == 0).filter(|r| !r.is_empty());
    let Some(first) = records.next() else {
        bail!("missing git branch header");
    };
    let header = String::from_utf8_lossy(first);
    ensure!(header.starts_with("## "), "invalid branch header");
    let (branch, upstream, ahead, behind) = crate::git_ops::parse_branch_header(&header);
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
    Ok(Op::LocalGitState {
        is_repo: true,
        branch,
        upstream,
        ahead,
        behind,
        changes,
        worktrees: vec![],
    })
}

/// Discover concrete `Host` entries from `~/.ssh/config` (wildcards `*`/`?`/`!` skipped).
pub fn discover_ssh_config_hosts() -> Vec<SshHostProfile> {
    let Some(home) = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
    else {
        return vec![];
    };
    let path = home.join(".ssh/config");
    let Ok(meta) = fs::metadata(&path) else {
        return vec![];
    };
    if !meta.is_file() || meta.len() > MAX_SSH_CONFIG_BYTES {
        return vec![];
    }
    let Ok(text) = fs::read_to_string(&path) else {
        return vec![];
    };
    parse_ssh_config(&text)
}

pub fn parse_ssh_config(text: &str) -> Vec<SshHostProfile> {
    let mut blocks: Vec<(Vec<String>, SshHostProfile)> = Vec::new();
    let mut current: Option<(Vec<String>, SshHostProfile)> = None;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, rest)) = split_kv(line) else {
            continue;
        };
        if key.eq_ignore_ascii_case("Host") {
            if let Some(done) = current.take() {
                blocks.push(done);
            }
            let aliases: Vec<String> = rest
                .split_whitespace()
                .filter(|pat| {
                    !pat.is_empty() && !pat.contains(['*', '?', '!']) && !pat.starts_with('-')
                })
                .map(str::to_owned)
                .collect();
            if aliases.is_empty() {
                current = None;
            } else {
                let first = aliases[0].clone();
                current = Some((
                    aliases,
                    SshHostProfile {
                        id: format!("sshcfg:{first}"),
                        label: first.clone(),
                        host: first,
                        user: None,
                        port: None,
                        identity_file: None,
                        jump_host: None,
                        local_forwards: vec![],
                        remote_forwards: vec![],
                        default_dir: None,
                        sftp_command_override: None,
                        monitor_command_override: None,
                    },
                ));
            }
            continue;
        }
        if key.eq_ignore_ascii_case("Match") {
            if let Some(done) = current.take() {
                blocks.push(done);
            }
            continue;
        }
        let Some((_, ref mut prof)) = current else {
            continue;
        };
        let value = rest.trim().trim_matches('"');
        if value.is_empty() {
            continue;
        }
        if key.eq_ignore_ascii_case("User") && prof.user.is_none() {
            prof.user = Some(value.to_owned());
        } else if key.eq_ignore_ascii_case("Port") && prof.port.is_none() {
            if let Ok(port) = value.parse::<u16>()
                && port > 0
            {
                prof.port = Some(port);
            }
        } else if key.eq_ignore_ascii_case("IdentityFile") && prof.identity_file.is_none() {
            prof.identity_file = Some(value.to_owned());
        } else if key.eq_ignore_ascii_case("ProxyJump") && prof.jump_host.is_none() {
            prof.jump_host = Some(value.to_owned());
        } else if key.eq_ignore_ascii_case("LocalForward")
            && let Some(spec) = normalize_config_forward(value)
        {
            prof.local_forwards.push(spec);
        } else if key.eq_ignore_ascii_case("RemoteForward")
            && let Some(spec) = normalize_config_forward(value)
        {
            prof.remote_forwards.push(spec);
        }
    }
    if let Some(done) = current.take() {
        blocks.push(done);
    }

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (aliases, template) in blocks {
        for alias in aliases {
            if !seen.insert(alias.clone()) {
                continue;
            }
            let profile = SshHostProfile {
                id: format!("sshcfg:{alias}"),
                label: alias.clone(),
                host: alias,
                ..template.clone()
            };
            if validate_profile(&profile).is_ok() {
                out.push(profile);
            }
        }
    }
    out
}

fn split_kv(line: &str) -> Option<(&str, &str)> {
    let idx = line.find(|c: char| c.is_whitespace() || c == '=')?;
    let key = line[..idx].trim();
    let rest = line[idx..].trim_start_matches(|c: char| c.is_whitespace() || c == '=');
    (!key.is_empty()).then_some((key, rest))
}

fn normalize_config_forward(value: &str) -> Option<String> {
    let mut parts = value.split_whitespace();
    let bind = parts.next()?;
    let target = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let spec = format!("{bind}:{target}");
    valid_forward(&spec).then_some(spec)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> SshHostProfile {
        SshHostProfile {
            id: "gpu-box".into(),
            label: "GPU Box".into(),
            host: "gpu.internal".into(),
            user: Some("alice".into()),
            port: Some(2222),
            identity_file: Some("~/.ssh/id_ed25519".into()),
            jump_host: Some("bastion:2200".into()),
            local_forwards: vec!["8080:127.0.0.1:80".into()],
            remote_forwards: vec!["9000:localhost:3000".into()],
            default_dir: Some("~/train".into()),
            sftp_command_override: None,
            monitor_command_override: None,
        }
    }

    #[test]
    fn rejects_option_injection_and_control_characters() {
        assert!(validate_profile(&sample()).is_ok());
        let bad_host = SshHostProfile {
            host: "-oProxyCommand=evil".into(),
            ..sample()
        };
        assert!(validate_profile(&bad_host).is_err());

        let bad_user = SshHostProfile {
            user: Some("-root".into()),
            ..sample()
        };
        assert!(validate_profile(&bad_user).is_err());

        let bad_jump = SshHostProfile {
            jump_host: Some("-oProxyCommand=x".into()),
            ..sample()
        };
        assert!(validate_profile(&bad_jump).is_err());

        let bad_port = SshHostProfile {
            port: Some(0),
            ..sample()
        };
        assert!(validate_profile(&bad_port).is_err());
    }

    #[test]
    fn builds_structured_terminal_harness_and_sftp_args() {
        let p = sample();
        let (_, term) = interactive_terminal_args(&p, "/srv/my app").unwrap();
        assert_eq!(term[0], "-tt");
        assert!(term.contains(&"-L".into()));
        assert!(term.contains(&"8080:127.0.0.1:80".into()));
        assert!(term.contains(&"-R".into()));
        assert!(term.contains(&"9000:localhost:3000".into()));
        let dash = term.iter().position(|a| a == "--").unwrap();
        assert_eq!(term[dash + 1], "gpu.internal");
        assert!(term[dash + 2].contains("cd '/srv/my app'"));

        let (_, sftp) = sftp_subsystem_command(&p).unwrap();
        assert_eq!(sftp[0], "-T");
        assert_eq!(sftp[1], "-s");
        assert!(sftp.contains(&"-oRemoteCommand=none".into()));
        let dash = sftp.iter().position(|a| a == "--").unwrap();
        assert_eq!(sftp[dash + 1], "gpu.internal");
        assert_eq!(sftp[dash + 2], "sftp");
    }

    #[test]
    fn parses_ssh_config_skipping_wildcards() {
        let cfg = r#"
# comment
Host *
    ServerAliveInterval 60

Host dev-a dev-b
    User ubuntu
    Port 2202
    ProxyJump bastion
    LocalForward 8080 127.0.0.1:80

Host prod-*
    User ops
"#;
        let hosts = parse_ssh_config(cfg);
        assert_eq!(hosts.len(), 2);
        assert_eq!(hosts[0].host, "dev-a");
        assert_eq!(hosts[0].user.as_deref(), Some("ubuntu"));
        assert_eq!(hosts[0].port, Some(2202));
        assert_eq!(hosts[0].jump_host.as_deref(), Some("bastion"));
        assert_eq!(hosts[0].local_forwards, vec!["8080:127.0.0.1:80"]);
        assert_eq!(hosts[1].host, "dev-b");
    }
}
