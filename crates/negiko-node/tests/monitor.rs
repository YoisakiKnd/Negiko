use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{ControlFrame, ControlOp as Op, SecurityMode, SshHostProfile};
use std::time::Duration;
use tempfile::TempDir;

fn frame(op: Op) -> ControlFrame {
    ControlFrame {
        id: "mon-1".into(),
        target_node_id: None,
        payload: op,
    }
}

async fn call(node: &NodeHandle, op: Op) -> Op {
    match node.request(Origin::Local, frame(op)).await {
        Packet::Control(c) => c.payload,
        Packet::Binary(_) => panic!("unexpected binary packet"),
    }
}

#[tokio::test]
async fn monitor_query_samples_local_host_on_demand() {
    let dir = TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let node = NodeHandle::new(NodeConfig {
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![root],
        ..Default::default()
    })
    .unwrap();

    let first = call(
        &node,
        Op::MonitorQuery {
            ssh_host_id: None,
            include_disk: true,
        },
    )
    .await;
    let Op::MonitorSnapshot(snap1) = first else {
        panic!("expected MonitorSnapshot, got {first:?}");
    };
    assert!(snap1.cores > 0);
    assert!(snap1.mem_total_bytes > 0);
    assert!(snap1.mem_used_bytes <= snap1.mem_total_bytes);
    assert!(snap1.disk_total_bytes > 0);
    assert!(snap1.disk_used_bytes <= snap1.disk_total_bytes);
    assert!(snap1.disk_mount.is_some());
    assert!(snap1.top_processes.len() <= 5);
    assert_eq!(snap1.latency_ms, None);
    assert!(snap1.sampled_at_ms > 0);

    let second = call(
        &node,
        Op::MonitorQuery {
            ssh_host_id: None,
            include_disk: false,
        },
    )
    .await;
    let Op::MonitorSnapshot(snap2) = second else {
        panic!("expected MonitorSnapshot, got {second:?}");
    };
    assert!((0.0..=100.0).contains(&snap2.cpu_percent));
    assert_eq!(snap2.disk_total_bytes, snap1.disk_total_bytes);
}

#[cfg(unix)]
#[tokio::test]
async fn monitor_query_samples_remote_ssh_host_with_deltas_and_top_processes() {
    use std::os::unix::fs::PermissionsExt;
    let dir = TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let tick_file = root.join("remote-tick");
    let fake_ssh = root.join("fake-ssh-monitor");

    let script = format!(
        r#"#!/bin/sh
cmd=""
for arg in "$@"; do cmd="$arg"; done
if [ -f "{tick}" ]; then
  STAT="cpu  200 20 80 700 0 0 0 0 0 0
cpu0 100 10 40 350 0 0 0 0 0 0
cpu1 100 10 40 350 0 0 0 0 0 0
"
  RX=5000000
  TX=2500000
else
  : > "{tick}"
  STAT="cpu  100 20 80 600 0 0 0 0 0 0
cpu0 50 10 40 300 0 0 0 0 0 0
cpu1 50 10 40 300 0 0 0 0 0 0
"
  RX=2000000
  TX=1000000
fi
printf '%s' "$STAT"
cat <<'MEM'
MemTotal:       16000000 kB
MemFree:         2000000 kB
MemAvailable:    4000000 kB
MEM
printf 'Inter-|   Receive |  Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n    lo: 999999 1 0 0 0 0 0 0 999999 1 0 0 0 0 0 0\n  eth0: %s 10 0 0 0 0 0 0 %s 10 0 0 0 0 0 0\n' "$RX" "$TX"
case "$cmd" in
  *NEGIKO_DF*)
    printf '\n---NEGIKO_DF---\n'
    cat <<'DF'
Filesystem     1024-blocks     Used Available Capacity Mounted on
/dev/nvme0n1p1   100000000 92000000   8000000      92% /
DF
    ;;
esac
printf '\n---NEGIKO_PS---\n'
cat <<'PS'
  901 64.5 2048000 python3
  902 12.0  512000 node
  903  1.5   64000 sshd
PS
"#,
        tick = tick_file.display()
    );
    std::fs::write(&fake_ssh, script).unwrap();
    std::fs::set_permissions(&fake_ssh, std::fs::Permissions::from_mode(0o755)).unwrap();

    let node = NodeHandle::new(NodeConfig {
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![root],
        ssh_hosts: vec![SshHostProfile {
            id: "gpu-remote".into(),
            label: "GPU Remote".into(),
            host: "gpu.internal".into(),
            user: Some("ubuntu".into()),
            port: Some(2222),
            identity_file: None,
            jump_host: None,
            local_forwards: vec![],
            remote_forwards: vec![],
            default_dir: Some("/srv/train".into()),
            sftp_command_override: None,
            monitor_command_override: Some(vec![fake_ssh.to_string_lossy().into_owned()]),
        }],
        ..Default::default()
    })
    .unwrap();

    let first = call(
        &node,
        Op::MonitorQuery {
            ssh_host_id: Some("gpu-remote".into()),
            include_disk: true,
        },
    )
    .await;
    let Op::MonitorSnapshot(s1) = first else {
        panic!("expected MonitorSnapshot, got {first:?}");
    };
    assert_eq!(s1.cores, 2);
    assert_eq!(s1.cpu_percent, 0.0);
    assert_eq!(s1.mem_total_bytes, 16_000_000 * 1024);
    assert_eq!(s1.mem_used_bytes, 12_000_000 * 1024);
    assert_eq!(s1.disk_total_bytes, 100_000_000 * 1024);
    assert_eq!(s1.disk_used_bytes, 92_000_000 * 1024);
    assert_eq!(s1.disk_mount.as_deref(), Some("/"));
    assert_eq!(s1.top_processes.len(), 3);
    assert_eq!(s1.top_processes[0].name, "python3");
    assert!(s1.latency_ms.is_some());

    tokio::time::sleep(Duration::from_millis(120)).await;

    let second = call(
        &node,
        Op::MonitorQuery {
            ssh_host_id: Some("gpu-remote".into()),
            include_disk: false,
        },
    )
    .await;
    let Op::MonitorSnapshot(s2) = second else {
        panic!("expected MonitorSnapshot, got {second:?}");
    };
    // +100 busy, +100 idle => 50.0%
    assert!(
        (s2.cpu_percent - 50.0).abs() < 0.01,
        "got {}",
        s2.cpu_percent
    );
    assert!(s2.net_down_bps.unwrap() > 0);
    assert!(s2.net_up_bps.unwrap() > 0);
    assert_eq!(s2.disk_total_bytes, s1.disk_total_bytes);
}
