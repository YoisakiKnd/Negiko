//! Foreground process detection for PTY close protection.
//! Ported from Congminal's `pty/foreground.rs` using safe `portable-pty` queries
//! (keeping `#![forbid(unsafe_code)]` across `negiko-node`).
use portable_pty::MasterPty;

#[cfg(any(windows, test))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Foreground {
    /// The shell itself owns the foreground process group (idle prompt or background job).
    Shell,
    /// A child foreground command is active.
    Program(String),
}

/// Windows process-tree entry; `created` is FILETIME (100 ns ticks).
#[cfg(any(windows, test))]
pub(crate) struct Proc {
    pub pid: u32,
    pub parent: u32,
    pub created: u64,
    pub name: String,
}

#[cfg(any(windows, test))]
const SETTLE: u64 = 2_500_000;

/// Infer the active foreground program from a Windows job process tree.
#[cfg(any(windows, test))]
pub(crate) fn pick(root: u32, procs: &[Proc], now: u64) -> Option<Foreground> {
    fn child<'a>(procs: &'a [Proc], parent: &Proc, now: u64) -> Option<&'a Proc> {
        procs
            .iter()
            .filter(|p| {
                p.parent == parent.pid
                    && p.pid != parent.pid
                    && p.created >= parent.created
                    && now.saturating_sub(p.created) >= SETTLE
                    && !["conhost", "OpenConsole"]
                        .iter()
                        .any(|n| p.name.eq_ignore_ascii_case(n))
            })
            .max_by_key(|p| p.created)
    }
    fn unwrap<'a>(procs: &'a [Proc], mut p: &'a Proc, now: u64) -> &'a Proc {
        while let Some(c) = child(procs, p, now).filter(|c| c.name.eq_ignore_ascii_case(&p.name)) {
            p = c;
        }
        p
    }
    let shell = unwrap(procs, procs.iter().find(|p| p.pid == root)?, now);
    let Some(command) = child(procs, shell, now) else {
        return Some(Foreground::Shell);
    };
    let mut command = unwrap(procs, command, now);
    while command.name.eq_ignore_ascii_case("cmd")
        && let Some(c) = child(procs, command, now)
    {
        command = unwrap(procs, c, now);
    }
    Some(Foreground::Program(command.name.clone()))
}

/// Normalize ConPTY default console titles (full path to `.exe`) into bare program names.
#[cfg(test)]
pub(crate) fn console_default_title(title: &str) -> Option<&str> {
    let name = title.rsplit(['\\', '/']).next()?;
    let stem = name
        .len()
        .checked_sub(4)
        .filter(|&n| n > 0 && name.is_char_boundary(n))?;
    (name.len() < title.len() && name[stem..].eq_ignore_ascii_case(".exe")).then(|| &name[..stem])
}

/// Query the live foreground process of a PTY master.
/// Returns `None` when the shell itself is in the foreground (idle) or when unavailable.
pub(crate) fn query_foreground(master: &dyn MasterPty, shell_pid: Option<u32>) -> Option<String> {
    #[cfg(unix)]
    {
        let shell = shell_pid?;
        let pgid = master.process_group_leader()?;
        if pgid <= 0 || pgid as u32 == shell {
            return None;
        }
        let name = unix_process_name(pgid).unwrap_or_else(|| format!("pid-{pgid}"));
        Some(name)
    }
    #[cfg(not(unix))]
    {
        let _ = (master, shell_pid);
        None
    }
}

#[cfg(target_os = "linux")]
fn unix_process_name(pid: i32) -> Option<String> {
    let mut name = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
    while name.ends_with(['\n', '\r']) {
        name.pop();
    }
    (!name.is_empty()).then_some(name)
}

#[cfg(all(unix, not(target_os = "linux")))]
fn unix_process_name(pid: i32) -> Option<String> {
    let out = std::process::Command::new("/bin/ps")
        .args(["-p", &pid.to_string(), "-o", "comm="])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let base = trimmed
        .rsplit('/')
        .next()
        .unwrap_or(trimmed)
        .trim_start_matches('-');
    (!base.is_empty()).then(|| base.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_000_000_000;
    fn p(pid: u32, parent: u32, age_ms: u64, name: &str) -> Proc {
        Proc {
            pid,
            parent,
            created: NOW - age_ms * 10_000,
            name: name.into(),
        }
    }

    #[test]
    fn shims_are_skipped_and_the_newest_command_wins() {
        let procs = [
            p(10, 1, 9000, "pwsh"),
            p(11, 10, 8999, "pwsh"),
            p(12, 11, 5000, "nvim"),
            p(13, 12, 4999, "nvim"),
            p(14, 13, 4000, "node"),
            p(15, 13, 3000, "conhost"),
            p(16, 11, 7000, "git"),
        ];
        assert_eq!(
            pick(10, &procs, NOW),
            Some(Foreground::Program("nvim".into()))
        );
    }

    #[test]
    fn idle_shell_and_short_lived_prompt_helpers_are_the_shell() {
        let procs = [
            p(10, 1, 9000, "pwsh"),
            p(11, 10, 8999, "pwsh"),
            p(12, 11, 50, "starship"),
        ];
        assert_eq!(pick(10, &procs, NOW), Some(Foreground::Shell));
        assert_eq!(pick(10, &procs[..2], NOW), Some(Foreground::Shell));
        assert_eq!(pick(99, &procs, NOW), None);
    }

    #[test]
    fn batch_wrappers_resolve_to_their_program() {
        let procs = [
            p(10, 1, 9000, "pwsh"),
            p(11, 10, 5000, "cmd"),
            p(12, 11, 4900, "node"),
        ];
        assert_eq!(
            pick(10, &procs, NOW),
            Some(Foreground::Program("node".into()))
        );
        assert_eq!(
            pick(10, &procs[..2], NOW),
            Some(Foreground::Program("cmd".into()))
        );
    }

    #[test]
    fn console_default_titles_show_the_program_name() {
        assert_eq!(
            console_default_title(r"C:\Users\me\scoop\shims\pwsh.exe"),
            Some("pwsh")
        );
        assert_eq!(console_default_title("me@host: ~/src"), None);
    }
}
