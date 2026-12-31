//! Zero-`sysinfo` native & SSH-remote system monitor ported from Congminal.
//!
//! Encapsulates all OS FFI (`libc` on Unix, Win32 APIs on Windows) inside private
//! platform modules and exposes a 100% safe Rust API with a bounded 256 KiB
//! `negiko-term::resources::Budget`.

mod cwd;
#[cfg(any(target_os = "linux", target_os = "macos", windows, test))]
mod disk;
#[cfg(any(target_os = "linux", target_os = "macos", windows, test))]
mod native;
#[cfg(any(target_os = "linux", target_os = "macos", windows, test))]
mod native_process;
#[cfg(any(target_os = "linux", target_os = "macos", windows, test))]
mod process_ids;
pub use cwd::process_cwd;
pub mod remote;

use negiko_term::resources::{Budget, Kind};
use std::fmt;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// Shared memory admission ceiling for monitor working buffers (256 KiB).
pub const MONITOR_BUDGET_BYTES: usize = 256 * 1024;
/// Maximum number of top processes returned per sample.
pub const PROCESS_LIMIT: usize = 5;
/// Upper bound on PIDs scanned in a single local sample.
pub const PROCESS_SCAN_LIMIT: usize = 512;
/// Maximum number of sanitized characters kept per process name.
pub const PROCESS_NAME_CHARS: usize = 24;
/// Temporary working reservation leased during local process scanning.
pub const PROCESS_WORK_BYTES: usize = 64 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct ProcessEntry {
    pub pid: u32,
    pub name: String,
    pub cpu_percent: f32,
    pub memory_bytes: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub cpu_percent: f32,
    pub cores: u32,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub disk_used_bytes: u64,
    pub disk_total_bytes: u64,
    pub disk_mount: Option<String>,
    pub net_down_bps: Option<u64>,
    pub net_up_bps: Option<u64>,
    pub top_processes: Vec<ProcessEntry>,
    pub latency_ms: Option<u32>,
    pub sampled_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MonitorError {
    Budget,
    Unsupported,
    Local,
    Remote(String),
}

impl fmt::Display for MonitorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Budget => f.write_str("monitor memory budget exceeded"),
            Self::Unsupported => f.write_str("local system monitor unsupported on this platform"),
            Self::Local => f.write_str("failed to sample local host metrics"),
            Self::Remote(msg) => write!(f, "remote host monitor failed: {msg}"),
        }
    }
}

impl std::error::Error for MonitorError {}

pub use remote::{RemoteMonitor, RemoteTarget};

pub(crate) fn new_monitor_budget() -> Arc<Budget> {
    Budget::root(MONITOR_BUDGET_BYTES, 0)
        .expect("256 KiB monitor budget accommodates root metadata")
}

pub(crate) fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis().min(i64::MAX as u128) as i64)
}

/// Strip control characters and cap process names to `PROCESS_NAME_CHARS` characters.
pub fn sanitize_process_name(pid: u32, raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(PROCESS_NAME_CHARS)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        format!("#{pid}")
    } else {
        trimmed.to_owned()
    }
}

/// Rank up to `PROCESS_LIMIT` (5) processes descending by CPU % then memory bytes.
pub fn top_processes(entries: impl Iterator<Item = ProcessEntry>) -> Vec<ProcessEntry> {
    let cmp_key = |a: &ProcessEntry, b: &ProcessEntry| {
        let a_cpu = if a.cpu_percent.is_finite() && a.cpu_percent >= 0.0 {
            a.cpu_percent
        } else {
            0.0
        };
        let b_cpu = if b.cpu_percent.is_finite() && b.cpu_percent >= 0.0 {
            b.cpu_percent
        } else {
            0.0
        };
        a_cpu
            .total_cmp(&b_cpu)
            .then_with(|| a.memory_bytes.cmp(&b.memory_bytes))
            .then_with(|| b.pid.cmp(&a.pid))
    };
    let mut top: Vec<ProcessEntry> = Vec::with_capacity(PROCESS_LIMIT);
    for mut entry in entries {
        if !entry.cpu_percent.is_finite() || entry.cpu_percent < 0.0 {
            entry.cpu_percent = 0.0;
        }
        entry.name = sanitize_process_name(entry.pid, &entry.name);
        if top.len() == PROCESS_LIMIT
            && cmp_key(&entry, &top[PROCESS_LIMIT - 1]) != std::cmp::Ordering::Greater
        {
            continue;
        }
        if top.len() == PROCESS_LIMIT {
            top[PROCESS_LIMIT - 1] = entry;
        } else {
            top.push(entry);
        }
        top.sort_unstable_by(|a, b| cmp_key(b, a));
    }
    top
}

pub(crate) fn bytes_per_second(bytes: u64, seconds: f64) -> u64 {
    if !seconds.is_finite() || seconds <= 0.0 {
        return 0;
    }
    let value = (bytes as f64 / seconds).round();
    if !value.is_finite() || value <= 0.0 {
        0
    } else if value >= u64::MAX as f64 {
        u64::MAX
    } else {
        value as u64
    }
}

/// Compute network delta rates (rx, tx) in bytes/sec; returns `(None, None)` on first
/// sample, short intervals (< 100 ms), or counter wrap-around.
pub(crate) fn compute_net_delta(
    previous: &mut Option<(u64, u64, Instant)>,
    counters: Option<(u64, u64)>,
    now: Instant,
) -> (Option<u64>, Option<u64>) {
    let Some((rx, tx)) = counters else {
        return (None, None);
    };
    let prev = previous.replace((rx, tx, now));
    let Some((prev_rx, prev_tx, at)) = prev else {
        return (None, None);
    };
    let seconds = now.saturating_duration_since(at).as_secs_f64();
    if seconds < 0.1 || rx < prev_rx || tx < prev_tx {
        return (None, None);
    }
    (
        Some(bytes_per_second(rx - prev_rx, seconds)),
        Some(bytes_per_second(tx - prev_tx, seconds)),
    )
}

#[cfg(any(target_os = "linux", test))]
const NET_DEV_BYTES: usize = 64 * 1024;

#[cfg(any(target_os = "linux", test))]
fn read_net_dev(mut reader: impl std::io::Read) -> Option<(u64, u64)> {
    let mut bytes = [0u8; NET_DEV_BYTES + 1];
    let mut length = 0;
    loop {
        match reader.read(&mut bytes[length..]) {
            Ok(0) => return parse_net_dev(std::str::from_utf8(&bytes[..length]).ok()?),
            Ok(count) => {
                length += count;
                if length > NET_DEV_BYTES {
                    return None;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
}

/// Sum non-loopback RX/TX byte counters from `/proc/net/dev`.
pub fn parse_net_dev(text: &str) -> Option<(u64, u64)> {
    let mut rx = 0u64;
    let mut tx = 0u64;
    let mut seen = false;
    for line in text.lines().skip(2) {
        let Some((name, rest)) = line.split_once(':') else {
            continue;
        };
        let name = name.trim();
        if name.is_empty() || name == "lo" {
            continue;
        }
        let mut fields = rest.split_whitespace();
        let Some(rx_bytes) = fields.next().and_then(|v| v.parse::<u64>().ok()) else {
            continue;
        };
        let Some(tx_bytes) = fields.nth(7).and_then(|v| v.parse::<u64>().ok()) else {
            continue;
        };
        rx = rx.saturating_add(rx_bytes);
        tx = tx.saturating_add(tx_bytes);
        seen = true;
    }
    seen.then_some((rx, tx))
}

#[cfg(target_os = "linux")]
fn local_net_counters() -> Option<(u64, u64)> {
    read_net_dev(std::fs::File::open("/proc/net/dev").ok()?)
}

#[cfg(target_os = "macos")]
fn local_net_counters() -> Option<(u64, u64)> {
    let mut addrs: *mut libc::ifaddrs = std::ptr::null_mut();
    if unsafe { libc::getifaddrs(&mut addrs) } != 0 || addrs.is_null() {
        return None;
    }
    struct Guard(*mut libc::ifaddrs);
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe { libc::freeifaddrs(self.0) };
        }
    }
    let _guard = Guard(addrs);
    let mut rx = 0u64;
    let mut tx = 0u64;
    let mut seen = false;
    let mut cur = addrs;
    while !cur.is_null() {
        let ifa = unsafe { &*cur };
        cur = ifa.ifa_next;
        if ifa.ifa_addr.is_null() || ifa.ifa_data.is_null() {
            continue;
        }
        if (ifa.ifa_flags & libc::IFF_LOOPBACK as u32) != 0 {
            continue;
        }
        let family = i32::from(unsafe { (*ifa.ifa_addr).sa_family });
        if family != libc::AF_LINK {
            continue;
        }
        let data = unsafe { &*(ifa.ifa_data.cast::<libc::if_data>()) };
        rx = rx.saturating_add(u64::from(data.ifi_ibytes));
        tx = tx.saturating_add(u64::from(data.ifi_obytes));
        seen = true;
    }
    seen.then_some((rx, tx))
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn local_net_counters() -> Option<(u64, u64)> {
    None
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
pub struct LocalMonitor {
    budget: Arc<Budget>,
    metrics: native::Source,
    disk: Option<(u64, u64, String)>,
    net: Option<(u64, u64, Instant)>,
    previous_processes: Vec<(u32, u64, u64)>,
    process_at: Option<Instant>,
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
impl LocalMonitor {
    pub fn new() -> Self {
        Self {
            budget: new_monitor_budget(),
            metrics: native::Source::default(),
            disk: None,
            net: None,
            previous_processes: Vec::with_capacity(PROCESS_SCAN_LIMIT),
            process_at: None,
        }
    }

    /// Sample local host metrics on demand. Never spawns background polling threads.
    pub fn sample(&mut self, include_disk: bool) -> Result<Snapshot, MonitorError> {
        let reading = self.metrics.sample().ok_or(MonitorError::Local)?;
        if include_disk {
            match disk::sample(&self.budget) {
                Ok(Some(sample)) => {
                    self.disk = Some((sample.used, sample.total, sample.label.data.clone()));
                }
                Ok(None) | Err(disk::Error::Read | disk::Error::Limit) => {
                    if let Some(fallback) = disk::root_fallback() {
                        self.disk = Some(fallback);
                    }
                }
                Err(disk::Error::Budget) => return Err(MonitorError::Budget),
            }
        }
        let (disk_used_bytes, disk_total_bytes, disk_mount) = match &self.disk {
            Some((used, total, mount)) => (*used, *total, Some(mount.clone())),
            None => (0, 0, None),
        };
        let (net_down_bps, net_up_bps) =
            compute_net_delta(&mut self.net, local_net_counters(), Instant::now());
        let top_processes = self.sample_processes();
        Ok(Snapshot {
            cpu_percent: reading.cpu,
            cores: u32::try_from(reading.cores).unwrap_or(u32::MAX),
            mem_used_bytes: reading.used,
            mem_total_bytes: reading.total,
            disk_used_bytes,
            disk_total_bytes,
            disk_mount,
            net_down_bps,
            net_up_bps,
            top_processes,
            latency_ms: None,
            sampled_at_ms: now_epoch_ms(),
        })
    }

    fn sample_processes(&mut self) -> Vec<ProcessEntry> {
        let Ok(_work) = self.budget.lease(Kind::Monitor, PROCESS_WORK_BYTES) else {
            return Vec::new();
        };
        let Some(clock) = native_process::Clock::new() else {
            return Vec::new();
        };
        let (pids, _limited) = process_ids::list();
        let now = Instant::now();
        let elapsed_ms = self
            .process_at
            .map(|at| now.saturating_duration_since(at).as_secs_f64() * 1000.0);
        let mut next = Vec::with_capacity(PROCESS_SCAN_LIMIT);
        let rows = pids.iter().filter_map(|pid| {
            let mut record = native_process::read(*pid, &clock)?;
            let id = record.row.pid;
            if let Some((old, ms)) = self
                .previous_processes
                .binary_search_by_key(&id, |row| row.0)
                .ok()
                .filter(|&i| self.previous_processes[i].1 == record.start)
                .zip(elapsed_ms)
                .filter(|(_, ms)| *ms > 0.0)
            {
                let delta_ms = record
                    .milliseconds
                    .saturating_sub(self.previous_processes[old].2);
                record.row.cpu_percent = (delta_ms as f64 / ms * 100.0) as f32;
            }
            next.push((id, record.start, record.milliseconds));
            Some(record.row)
        });
        let top = top_processes(rows);
        next.sort_unstable_by_key(|row| row.0);
        self.previous_processes = next;
        self.process_at = Some(now);
        top
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
impl Default for LocalMonitor {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
#[derive(Default)]
pub struct LocalMonitor;

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
impl LocalMonitor {
    pub fn new() -> Self {
        Self
    }

    pub fn sample(&mut self, _include_disk: bool) -> Result<Snapshot, MonitorError> {
        Err(MonitorError::Unsupported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn process_ranking_and_sanitization_are_bounded() {
        let input = [
            ProcessEntry {
                pid: 1,
                name: "idle".into(),
                cpu_percent: 0.5,
                memory_bytes: 100,
            },
            ProcessEntry {
                pid: 2,
                name: "\x1b[31mvery_long_process_name_exceeding_twenty_four_chars\n".into(),
                cpu_percent: 45.2,
                memory_bytes: 500,
            },
            ProcessEntry {
                pid: 3,
                name: "\x00\x07\n".into(),
                cpu_percent: 80.0,
                memory_bytes: 200,
            },
            ProcessEntry {
                pid: 4,
                name: "tie-low-mem".into(),
                cpu_percent: 12.0,
                memory_bytes: 1000,
            },
            ProcessEntry {
                pid: 5,
                name: "tie-high-mem".into(),
                cpu_percent: 12.0,
                memory_bytes: 2000,
            },
            ProcessEntry {
                pid: 6,
                name: "mid".into(),
                cpu_percent: 20.0,
                memory_bytes: 100,
            },
            ProcessEntry {
                pid: 7,
                name: "nan-proc".into(),
                cpu_percent: f32::NAN,
                memory_bytes: 99999,
            },
        ];
        let ranked = top_processes(input.into_iter());
        assert_eq!(ranked.len(), PROCESS_LIMIT);
        assert_eq!(ranked[0].pid, 3);
        assert_eq!(ranked[0].name, "#3");
        assert_eq!(ranked[1].pid, 2);
        assert!(!ranked[1].name.chars().any(char::is_control));
        assert!(ranked[1].name.chars().count() <= PROCESS_NAME_CHARS);
        assert_eq!(ranked[2].pid, 6);
        assert_eq!(ranked[3].pid, 5);
        assert_eq!(ranked[4].pid, 4);
    }

    #[test]
    fn net_dev_parser_skips_loopback_and_handles_wraparound() {
        let sample = "\
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999999    1000    0    0    0     0          0         0  9999999    1000    0    0    0     0       0          0
  eth0: 2000000    2000    0    0    0     0          0         0  1000000    1000    0    0    0     0       0          0
 wlan0:  500000     500    0    0    0     0          0         0   250000     250    0    0    0     0       0          0
";
        assert_eq!(parse_net_dev(sample), Some((2_500_000, 1_250_000)));
        assert_eq!(
            read_net_dev(sample.as_bytes()),
            Some((2_500_000, 1_250_000))
        );
        assert_eq!(read_net_dev(std::io::repeat(b'x')), None);
        assert_eq!(
            parse_net_dev("Inter-|\n face |\n lo: 1 0 0 0 0 0 0 0 2 0 0 0 0 0 0 0\n"),
            None
        );

        let mut prev = None;
        let t0 = Instant::now();
        assert_eq!(
            compute_net_delta(&mut prev, Some((1000, 500)), t0),
            (None, None)
        );
        // Normal delta over 1 second
        let t1 = t0 + Duration::from_secs(1);
        assert_eq!(
            compute_net_delta(&mut prev, Some((3000, 1500)), t1),
            (Some(2000), Some(1000))
        );
        // Counter wrap-around must not spike
        let t2 = t1 + Duration::from_secs(1);
        assert_eq!(
            compute_net_delta(&mut prev, Some((100, 1500)), t2),
            (None, None)
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    #[test]
    fn live_local_monitor_smoke_test() {
        let mut monitor = LocalMonitor::new();
        let first = monitor.sample(true).expect("first local sample");
        assert!(first.cores > 0, "expected cores > 0");
        assert!(first.mem_total_bytes > 0, "expected mem_total_bytes > 0");
        assert!(first.mem_used_bytes <= first.mem_total_bytes);
        assert!(first.disk_total_bytes > 0, "expected disk_total_bytes > 0");
        assert!(first.disk_used_bytes <= first.disk_total_bytes);
        assert!(first.disk_mount.is_some());
        assert!(first.top_processes.len() <= PROCESS_LIMIT);
        assert_eq!(first.latency_ms, None);
        assert!(first.sampled_at_ms > 0);
        assert_eq!(first.cpu_percent, 0.0);

        let second = monitor.sample(false).expect("second local sample");
        assert!((0.0..=100.0).contains(&second.cpu_percent));
        assert_eq!(second.disk_total_bytes, first.disk_total_bytes);
        assert!(second.top_processes.len() <= PROCESS_LIMIT);
    }
}
