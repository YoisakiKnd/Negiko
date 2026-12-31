//! Single-invocation bounded SSH monitor for remote Linux hosts.
//!
//! Runs a single non-interactive `ssh -oBatchMode=yes -oConnectTimeout=5` reading
//! `/proc/stat`, `/proc/meminfo`, `/proc/net/dev`, optional `df -P -k /`, and bounded
//! `ps -eo pid=,pcpu=,rss=,comm=` to compute CPU/network deltas, top 5 processes,
//! and round-trip `latency_ms`.

use crate::{
    MonitorError, ProcessEntry, Snapshot, compute_net_delta, new_monitor_budget, now_epoch_ms,
    parse_net_dev, sanitize_process_name, top_processes,
};
use negiko_term::resources::{Budget, Kind};
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

pub const TIMEOUT: Duration = Duration::from_secs(5);
const OUTPUT_LIMIT: usize = 64 * 1024;
const DF_MARKER: &str = "---NEGIKO_DF---";
const PS_MARKER: &str = "---NEGIKO_PS---";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteTarget {
    pub program: PathBuf,
    pub extra_args: Vec<String>,
    pub host: String,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub jump_host: Option<String>,
}

impl RemoteTarget {
    pub fn build_args(&self, include_disk: bool) -> Vec<String> {
        let mut args = self.extra_args.clone();
        args.extend([
            "-T".into(),
            "-o".into(),
            "BatchMode=yes".into(),
            "-o".into(),
            format!("ConnectTimeout={}", TIMEOUT.as_secs()),
            "-o".into(),
            "LogLevel=ERROR".into(),
            "-o".into(),
            "ServerAliveInterval=15".into(),
            "-o".into(),
            "ForkAfterAuthentication=no".into(),
            "-o".into(),
            "RemoteCommand=none".into(),
        ]);
        if let Some(port) = self.port {
            args.push("-p".into());
            args.push(port.to_string());
        }
        if let Some(user) = &self.user {
            args.push("-l".into());
            args.push(user.clone());
        }
        if let Some(identity) = &self.identity_file {
            args.push("-i".into());
            args.push(identity.clone());
        }
        if let Some(jump) = &self.jump_host {
            args.push("-J".into());
            args.push(jump.clone());
        }
        args.push("--".into());
        args.push(self.host.clone());
        args.push(remote_shell_command(include_disk).into());
        args
    }
}

fn remote_shell_command(include_disk: bool) -> &'static str {
    if include_disk {
        "cat /proc/stat /proc/meminfo /proc/net/dev && printf '\\n---NEGIKO_DF---\\n' && df -P -k / && printf '\\n---NEGIKO_PS---\\n' && (ps -eo pid=,pcpu=,rss=,comm= 2>/dev/null | head -n 512 || true)"
    } else {
        "cat /proc/stat /proc/meminfo /proc/net/dev && printf '\\n---NEGIKO_PS---\\n' && (ps -eo pid=,pcpu=,rss=,comm= 2>/dev/null | head -n 512 || true)"
    }
}

pub struct RemoteMonitor {
    budget: Arc<Budget>,
    target: RemoteTarget,
    previous_cpu: Option<Times>,
    previous_net: Option<(u64, u64, Instant)>,
    disk: Option<(u64, u64, String)>,
}

impl RemoteMonitor {
    pub fn new(target: RemoteTarget) -> Self {
        Self {
            budget: new_monitor_budget(),
            target,
            previous_cpu: None,
            previous_net: None,
            disk: None,
        }
    }

    pub fn target(&self) -> &RemoteTarget {
        &self.target
    }

    /// Run one bounded SSH sample against the remote Linux host and update delta baselines.
    pub fn sample(&mut self, include_disk: bool) -> Result<Snapshot, MonitorError> {
        let started = Instant::now();
        let text = run_bounded(&self.budget, &self.target, include_disk)?;
        let latency_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;

        let (proc_section, df_section, ps_section) = split_sections(&text);

        let times = Times::parse(proc_section)
            .ok_or_else(|| MonitorError::Remote("unable to parse remote /proc/stat".into()))?;
        let (mem_total_bytes, mem_used_bytes) = parse_memory(proc_section)
            .ok_or_else(|| MonitorError::Remote("unable to parse remote /proc/meminfo".into()))?;

        let cpu_percent = self
            .previous_cpu
            .replace(times)
            .map_or(0.0, |prev| times.percent_since(prev));

        if include_disk {
            let df_text = df_section
                .ok_or_else(|| MonitorError::Remote("missing remote df output".into()))?;
            let (used, total, mount) = parse_df(df_text)
                .ok_or_else(|| MonitorError::Remote("unable to parse remote df output".into()))?;
            self.disk = Some((used, total, mount));
        }
        let (disk_used_bytes, disk_total_bytes, disk_mount) = match &self.disk {
            Some((used, total, mount)) => (*used, *total, Some(mount.clone())),
            None => (0, 0, None),
        };

        let net_counters = parse_proc_net_section(proc_section);
        let (net_down_bps, net_up_bps) =
            compute_net_delta(&mut self.previous_net, net_counters, Instant::now());

        let top = ps_section.map(parse_ps_top).unwrap_or_default();

        Ok(Snapshot {
            cpu_percent,
            cores: u32::try_from(times.cores).unwrap_or(u32::MAX),
            mem_used_bytes,
            mem_total_bytes,
            disk_used_bytes,
            disk_total_bytes,
            disk_mount,
            net_down_bps,
            net_up_bps,
            top_processes: top,
            latency_ms: Some(latency_ms),
            sampled_at_ms: now_epoch_ms(),
        })
    }
}

fn split_sections(text: &str) -> (&str, Option<&str>, Option<&str>) {
    let (before_ps, ps_part) = match text.split_once(PS_MARKER) {
        Some((head, tail)) => (head, Some(tail)),
        None => (text, None),
    };
    let (proc_part, df_part) = match before_ps.split_once(DF_MARKER) {
        Some((head, tail)) => (head, Some(tail)),
        None => (before_ps, None),
    };
    (proc_part, df_part, ps_part)
}

fn parse_proc_net_section(text: &str) -> Option<(u64, u64)> {
    let start = text.find("Inter-|")?;
    parse_net_dev(&text[start..])
}

fn run_bounded(
    budget: &Arc<Budget>,
    target: &RemoteTarget,
    include_disk: bool,
) -> Result<String, MonitorError> {
    let _lease = budget
        .lease(Kind::Monitor, OUTPUT_LIMIT)
        .map_err(|_| MonitorError::Budget)?;

    let args = target.build_args(include_disk);
    let mut child = Command::new(&target.program)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| MonitorError::Remote(format!("failed to spawn ssh: {err}")))?;

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| MonitorError::Remote("missing ssh stdout pipe".into()))?;

    let (tx, rx) = mpsc::sync_channel::<Result<(Vec<u8>, bool), std::io::Error>>(1);
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::with_capacity(4096);
        let mut chunk = [0u8; 4096];
        let mut truncated = false;
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    if buf.len().saturating_add(n) > OUTPUT_LIMIT {
                        truncated = true;
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    let _ = tx.send(Err(e));
                    return;
                }
            }
        }
        let _ = tx.send(Ok((buf, truncated)));
    });

    let read_result = match rx.recv_timeout(TIMEOUT) {
        Ok(res) => res,
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return Err(MonitorError::Remote("ssh monitor timed out".into()));
        }
    };

    let (bytes, truncated) = match read_result {
        Ok(pair) => pair,
        Err(err) => {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return Err(MonitorError::Remote(format!("ssh read error: {err}")));
        }
    };

    if truncated {
        let _ = child.kill();
        let _ = child.wait();
        let _ = reader.join();
        return Err(MonitorError::Remote(
            "ssh monitor output exceeded 64 KiB cap".into(),
        ));
    }

    let deadline = Instant::now() + Duration::from_millis(500);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err(MonitorError::Remote("ssh did not exit cleanly".into()));
            }
        }
    };
    let _ = reader.join();

    if !status.success() {
        return Err(MonitorError::Remote(format!(
            "ssh exited with status {:?}",
            status.code()
        )));
    }

    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Aggregate CPU jiffies from `/proc/stat`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Times {
    pub busy: u64,
    pub idle: u64,
    pub cores: usize,
}

impl Times {
    pub fn parse(text: &str) -> Option<Self> {
        let mut parsed = None;
        let mut cores = 0usize;
        for line in text.lines() {
            let Some(rest) = line.strip_prefix("cpu") else {
                continue;
            };
            if let Some(first) = rest.as_bytes().first()
                && first.is_ascii_digit()
            {
                cores += 1;
                continue;
            }
            if !rest.starts_with(' ') || parsed.is_some() {
                continue;
            }
            let mut fields = rest.split_ascii_whitespace();
            let mut counters = [0u64; 8];
            for (idx, slot) in counters.iter_mut().enumerate() {
                match fields.next() {
                    Some(val) => *slot = val.parse().ok()?,
                    None if idx >= 4 => break,
                    None => return None,
                }
            }
            let idle = counters[3].checked_add(counters[4])?;
            let busy = counters[..3]
                .iter()
                .chain(&counters[5..])
                .try_fold(0u64, |sum, v| sum.checked_add(*v))?;
            parsed = Some(Self {
                busy,
                idle,
                cores: 0,
            });
        }
        let mut times = parsed?;
        times.cores = cores.max(1);
        Some(times)
    }

    /// Safe CPU utilization delta (0..=100). Returns `0.0` on counter wrap-around or hotplug.
    pub fn percent_since(self, previous: Self) -> f32 {
        if self.cores != previous.cores {
            return 0.0;
        }
        let (Some(busy), Some(idle)) = (
            self.busy.checked_sub(previous.busy),
            self.idle.checked_sub(previous.idle),
        ) else {
            return 0.0;
        };
        let Some(total) = busy.checked_add(idle).filter(|t| *t > 0) else {
            return 0.0;
        };
        (busy as f64 / total as f64 * 100.0).clamp(0.0, 100.0) as f32
    }
}

/// Parse `(total_bytes, used_bytes)` from `/proc/meminfo`.
pub fn parse_memory(text: &str) -> Option<(u64, u64)> {
    let mut total = None;
    let mut available = None;
    let mut free = None;
    for line in text.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let Some(kib) = value
            .split_whitespace()
            .next()
            .and_then(|v| v.parse::<u64>().ok())
        else {
            continue;
        };
        match key {
            "MemTotal" => total = Some(kib),
            "MemAvailable" => available = Some(kib),
            "MemFree" => free = Some(kib),
            _ => {}
        }
    }
    let total = total?;
    let avail = available.or(free)?;
    let total_bytes = total.checked_mul(1024)?;
    let used_bytes = total.saturating_sub(avail).checked_mul(1024)?;
    Some((total_bytes, used_bytes))
}

/// Parse `(used_bytes, total_bytes, mount)` from `df -P -k /`.
pub fn parse_df(text: &str) -> Option<(u64, u64, String)> {
    for line in text.trim_start().lines().skip(1) {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 3 {
            continue;
        }
        let total_kib: u64 = fields[1].parse().ok()?;
        let used_kib: u64 = fields[2].parse().ok()?;
        if total_kib == 0 {
            return None;
        }
        let mount = fields
            .get(5)
            .map(|s| (*s).to_owned())
            .unwrap_or_else(|| "/".into());
        return Some((
            used_kib.checked_mul(1024)?,
            total_kib.checked_mul(1024)?,
            mount,
        ));
    }
    None
}

/// Parse bounded top-5 processes from `ps -eo pid=,pcpu=,rss=,comm=`.
pub fn parse_ps_top(text: &str) -> Vec<ProcessEntry> {
    let entries = text.lines().take(512).filter_map(|line| {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }
        let (pid_str, rest) = split_ws_head(trimmed)?;
        let (cpu_str, rest) = split_ws_head(rest)?;
        let (rss_str, comm_raw) = split_ws_head(rest)?;
        let pid = pid_str.parse::<u32>().ok()?;
        let cpu_percent = cpu_str.parse::<f32>().ok()?;
        let rss_kib = rss_str.parse::<u64>().ok()?;
        if !cpu_percent.is_finite() || cpu_percent < 0.0 {
            return None;
        }
        Some(ProcessEntry {
            pid,
            name: sanitize_process_name(pid, comm_raw.trim()),
            cpu_percent,
            memory_bytes: rss_kib.saturating_mul(1024),
        })
    });
    top_processes(entries)
}

fn split_ws_head(input: &str) -> Option<(&str, &str)> {
    let trimmed = input.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.find(char::is_whitespace) {
        Some(idx) => Some((&trimmed[..idx], trimmed[idx..].trim_start())),
        None => Some((trimmed, "")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STAT_1: &str = "cpu  120 30 60 800 10 0 5 0 0 0\ncpu0 60 15 30 400 5 0 2 0 0 0\ncpu1 60 15 30 400 5 0 3 0 0 0\n";
    const STAT_2: &str = "cpu  170 30 60 850 10 0 5 0 0 0\ncpu0 85 15 30 425 5 0 2 0 0 0\ncpu1 85 15 30 425 5 0 3 0 0 0\n";
    const MEMINFO: &str =
        "MemTotal:        8000000 kB\nMemFree:         1000000 kB\nMemAvailable:    3000000 kB\n";
    const DF: &str = "Filesystem     1024-blocks    Used Available Capacity Mounted on\n/dev/root         10000000 4000000   6000000      40% /\n";
    const PS: &str = "\
  101  42.5  512000 python3-very-long-training-process-name-here
  102   1.2   12000 sshd
  103  88.0 1048576 cargo\x07build
  104  15.0  200000 node
  105  15.0  400000 postgres
  106   0.5    4096 bash
  107  25.0   64000 rust-analyzer
";

    #[test]
    fn parses_proc_stat_meminfo_df_and_ps_top5() {
        let t1 = Times::parse(&format!("{STAT_1}{MEMINFO}")).unwrap();
        assert_eq!(t1.cores, 2);
        let t2 = Times::parse(STAT_2).unwrap();
        // +50 busy, +50 idle -> 50.0%
        assert!((t2.percent_since(t1) - 50.0).abs() < 0.01);
        // Counter wrap-around must return 0.0%, never 100%
        assert_eq!(t1.percent_since(t2), 0.0);
        assert_eq!(t2.percent_since(t2), 0.0);

        let (total, used) = parse_memory(MEMINFO).unwrap();
        assert_eq!(total, 8_000_000 * 1024);
        assert_eq!(used, 5_000_000 * 1024);

        let (d_used, d_total, mount) = parse_df(DF).unwrap();
        assert_eq!(
            (d_used, d_total, mount.as_str()),
            (4_000_000 * 1024, 10_000_000 * 1024, "/")
        );

        let top = parse_ps_top(PS);
        assert_eq!(top.len(), 5);
        assert_eq!(top[0].pid, 103);
        assert_eq!(top[0].name, "cargobuild");
        assert_eq!(top[0].memory_bytes, 1_048_576 * 1024);
        assert_eq!(top[1].pid, 101);
        assert_eq!(top[1].name.chars().count(), 24);
        assert_eq!(top[2].pid, 107);
        assert_eq!(top[3].pid, 105);
        assert_eq!(top[4].pid, 104);
    }

    #[cfg(unix)]
    #[test]
    fn remote_monitor_fake_ssh_computes_deltas_disk_ps_and_latency() {
        use std::os::unix::fs::PermissionsExt;
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "negiko-monitor-remote-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let state_file = dir.join("tick");
        let script = format!(
            r#"#!/bin/sh
cmd=""
for arg in "$@"; do cmd="$arg"; done
if [ -f "{state}" ]; then
  STAT='{stat2}'
  RX=4000000
  TX=2000000
else
  : > "{state}"
  STAT='{stat1}'
  RX=2000000
  TX=1000000
fi
printf '%s' "$STAT"
cat <<'MEM'
{mem}
MEM
printf 'Inter-|   Receive |  Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n    lo: 999999 10 0 0 0 0 0 0 999999 10 0 0 0 0 0 0\n  eth0: %s 100 0 0 0 0 0 0 %s 100 0 0 0 0 0 0\n' "$RX" "$TX"
case "$cmd" in
  *NEGIKO_DF*)
    printf '\n---NEGIKO_DF---\n'
    cat <<'DF'
{df}
DF
    ;;
esac
printf '\n---NEGIKO_PS---\n'
cat <<'PS'
{ps}
PS
"#,
            state = state_file.display(),
            stat1 = STAT_1,
            stat2 = STAT_2,
            mem = MEMINFO,
            df = DF,
            ps = PS,
        );
        let prog = dir.join("fake-ssh");
        std::fs::write(&prog, script).unwrap();
        std::fs::set_permissions(&prog, std::fs::Permissions::from_mode(0o755)).unwrap();

        let target = RemoteTarget {
            program: prog,
            extra_args: vec![],
            host: "gpu.internal".into(),
            user: Some("ubuntu".into()),
            port: Some(2222),
            identity_file: None,
            jump_host: Some("bastion:2200".into()),
        };
        let mut monitor = RemoteMonitor::new(target);

        // First sample without disk
        let s1 = monitor.sample(false).unwrap();
        assert_eq!(s1.cores, 2);
        assert_eq!(s1.cpu_percent, 0.0);
        assert_eq!(s1.mem_total_bytes, 8_000_000 * 1024);
        assert_eq!(s1.mem_used_bytes, 5_000_000 * 1024);
        assert_eq!(s1.disk_total_bytes, 0);
        assert_eq!(s1.disk_mount, None);
        assert_eq!((s1.net_down_bps, s1.net_up_bps), (None, None));
        assert_eq!(s1.top_processes.len(), 5);
        assert_eq!(s1.top_processes[0].pid, 103);
        assert!(s1.latency_ms.is_some());

        std::thread::sleep(Duration::from_millis(120));

        // Second sample with disk -> CPU delta 50%, net deltas > 0, disk populated
        let s2 = monitor.sample(true).unwrap();
        assert!(
            (s2.cpu_percent - 50.0).abs() < 0.01,
            "got {}",
            s2.cpu_percent
        );
        assert_eq!(s2.disk_total_bytes, 10_000_000 * 1024);
        assert_eq!(s2.disk_used_bytes, 4_000_000 * 1024);
        assert_eq!(s2.disk_mount.as_deref(), Some("/"));
        assert!(s2.net_down_bps.unwrap() > 0);
        assert!(s2.net_up_bps.unwrap() > 0);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
