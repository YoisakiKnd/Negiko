use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{
    BinaryFrame, ControlFrame, ControlOp as Op, FrameKind, SecurityMode, SshHostProfile,
};
use std::time::{Duration, Instant};
use tempfile::TempDir;

fn frame(op: Op) -> ControlFrame {
    ControlFrame {
        id: "req-1".into(),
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
async fn sftp_v3_end_to_end_and_option_injection_rejection() {
    let dir = TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let node = NodeHandle::new(NodeConfig {
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![root.clone()],
        ..Default::default()
    })
    .unwrap();

    // 1. Strict rejection of malicious SSH hostnames starting with '-'
    let bad = SshHostProfile {
        id: "evil".into(),
        label: "Evil".into(),
        host: "-oProxyCommand=touch /tmp/pwned".into(),
        user: None,
        port: None,
        identity_file: None,
        jump_host: None,
        local_forwards: vec![],
        remote_forwards: vec![],
        default_dir: None,
        sftp_command_override: None,
        monitor_command_override: None,
    };
    let rejected = call(&node, Op::SshHostUpsert { host: bad }).await;
    assert!(
        matches!(rejected, Op::Error { .. }),
        "expected option-injection hostname to be rejected, got {rejected:?}"
    );

    // 2. End-to-end SFTP v3 over local sftp-server subsystem (zero network!)
    let sftp_server = std::env::var("NEGIKO_TEST_SFTP_SERVER")
        .unwrap_or_else(|_| "/usr/libexec/sftp-server".into());
    if !std::path::Path::new(&sftp_server).is_file() {
        eprintln!("skipping real sftp-server interop: {sftp_server} not found");
        return;
    }

    let profile = SshHostProfile {
        id: "local-sftp".into(),
        label: "Local SFTP Fixture".into(),
        host: "fixture.local".into(),
        user: None,
        port: None,
        identity_file: None,
        jump_host: None,
        local_forwards: vec![],
        remote_forwards: vec![],
        default_dir: Some(root.to_string_lossy().into_owned()),
        sftp_command_override: Some(vec![
            sftp_server,
            "-d".into(),
            root.to_string_lossy().into_owned(),
        ]),
        monitor_command_override: None,
    };

    // Upsert & list
    let listed = call(&node, Op::SshHostUpsert { host: profile }).await;
    let Op::SshHostEntries { configured, .. } = listed else {
        panic!("expected SshHostEntries, got {listed:?}");
    };
    assert_eq!(configured.len(), 1);
    assert_eq!(configured[0].id, "local-sftp");

    let sub_dir = root.join("remote-proj");
    let sub_dir_str = sub_dir.to_string_lossy().into_owned();
    let file_path = format!("{sub_dir_str}/hello.txt");
    let renamed_path = format!("{sub_dir_str}/renamed.txt");

    // Mkdir
    assert_eq!(
        call(
            &node,
            Op::SftpMkdir {
                ssh_host_id: "local-sftp".into(),
                path: sub_dir_str.clone(),
            }
        )
        .await,
        Op::Ack
    );
    assert!(sub_dir.is_dir());

    // Atomic Write
    let saved = call(
        &node,
        Op::SftpWriteFile {
            ssh_host_id: "local-sftp".into(),
            path: file_path.clone(),
            content: "line 1\nline 2\n".into(),
        },
    )
    .await;
    assert!(matches!(saved, Op::LocalFsSaved { .. }), "got {saved:?}");

    // Ensure no leftover .negiko-tmp-* sibling exists
    for entry in std::fs::read_dir(&sub_dir).unwrap() {
        let name = entry.unwrap().file_name().to_string_lossy().into_owned();
        assert!(
            !name.starts_with(".negiko-tmp-"),
            "temp file leaked: {name}"
        );
    }

    // Read back
    let read = call(
        &node,
        Op::SftpReadFile {
            ssh_host_id: "local-sftp".into(),
            path: file_path.clone(),
            max_bytes: Some(4096),
        },
    )
    .await;
    assert_eq!(
        read,
        Op::LocalFsContent {
            content: "line 1\nline 2\n".into(),
            truncated: false,
        }
    );

    // Diff preview before overwriting
    let diff = call(
        &node,
        Op::SftpDiff {
            ssh_host_id: "local-sftp".into(),
            path: file_path.clone(),
            content: "line 1\nline 2 updated\n".into(),
        },
    )
    .await;
    let Op::LocalFsDiffPreview { unified_diff, .. } = diff else {
        panic!("expected LocalFsDiffPreview, got {diff:?}");
    };
    assert!(unified_diff.contains("-line 2"));
    assert!(unified_diff.contains("+line 2 updated"));

    // Overwrite existing file atomically (posix-rename@openssh.com or fallback)
    let saved2 = call(
        &node,
        Op::SftpWriteFile {
            ssh_host_id: "local-sftp".into(),
            path: file_path.clone(),
            content: "line 1\nline 2 updated\n".into(),
        },
    )
    .await;
    assert!(matches!(saved2, Op::LocalFsSaved { .. }));

    // List directory
    let listing = call(
        &node,
        Op::SftpListDir {
            ssh_host_id: "local-sftp".into(),
            path: sub_dir_str.clone(),
        },
    )
    .await;
    let Op::SftpEntries { path, entries } = listing else {
        panic!("expected SftpEntries, got {listing:?}");
    };
    assert_eq!(path, sub_dir_str);
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].name, "hello.txt");
    assert!(!entries[0].is_dir);

    // Rename
    assert_eq!(
        call(
            &node,
            Op::SftpRename {
                ssh_host_id: "local-sftp".into(),
                from_path: file_path.clone(),
                to_path: renamed_path.clone(),
            }
        )
        .await,
        Op::Ack
    );
    assert!(!std::path::Path::new(&file_path).exists());
    assert!(std::path::Path::new(&renamed_path).is_file());

    // Remove file, then remove empty directory
    assert_eq!(
        call(
            &node,
            Op::SftpRemove {
                ssh_host_id: "local-sftp".into(),
                path: renamed_path.clone(),
            }
        )
        .await,
        Op::Ack
    );
    assert!(!std::path::Path::new(&renamed_path).exists());
    assert_eq!(
        call(
            &node,
            Op::SftpRemove {
                ssh_host_id: "local-sftp".into(),
                path: sub_dir_str.clone(),
            }
        )
        .await,
        Op::Ack
    );
    assert!(!sub_dir.exists());

    // Remove SSH host profile
    let after = call(
        &node,
        Op::SshHostRemove {
            host_id: "local-sftp".into(),
        },
    )
    .await;
    let Op::SshHostEntries { configured, .. } = after else {
        panic!("expected SshHostEntries, got {after:?}");
    };
    assert!(configured.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn pty_foreground_query_distinguishes_idle_shell_from_running_job() {
    let dir = TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let node = NodeHandle::new(NodeConfig {
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![root.clone()],
        ..Default::default()
    })
    .unwrap();
    let mut rx = node.subscribe();

    let opened = call(
        &node,
        Op::PtyOpen {
            shell_integration: None,
            cwd: root.to_string_lossy().into_owned(),
            program: Some("/bin/sh".into()),
            args: vec!["-c".into(), "set -m; printf ready; read x; sleep 10".into()],
            rows: 16,
            cols: 80,
            ssh_host_id: None,
            env: Default::default(),
        },
    )
    .await;
    let Op::PtyOpened { session_id } = opened else {
        panic!("expected PtyOpened, got {opened:?}");
    };

    // Wait until shell prints "ready" and pauses at `read x` (shell owns foreground pgrp).
    let mut buf = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !buf.windows(5).any(|w| w == b"ready") {
        let remain = deadline.saturating_duration_since(Instant::now());
        assert!(!remain.is_zero(), "timed out waiting for PTY ready");
        if let Ok(Ok(Packet::Binary(raw))) = tokio::time::timeout(remain, rx.recv()).await
            && let Ok(decoded) = BinaryFrame::decode(&raw)
            && decoded.kind == FrameKind::PtyStdout
            && decoded.session_id == session_id
        {
            buf.extend_from_slice(decoded.payload);
        }
    }

    // Idle shell -> foreground_program must be None
    let idle = call(&node, Op::PtyForegroundQuery { session_id }).await;
    assert_eq!(
        idle,
        Op::PtyForegroundState {
            session_id,
            live_cwd: if cfg!(any(target_os = "macos", target_os = "linux")) {
                Some(root.to_string_lossy().into_owned())
            } else {
                None
            },
            foreground_program: None,
        }
    );

    // Trigger foreground `sleep 10` child job
    let stdin_frame = BinaryFrame {
        kind: FrameKind::PtyStdin,
        session_id,
        payload: b"\n",
    }
    .encode();
    node.input(Origin::Local, &stdin_frame).await.unwrap();

    // Poll briefly until the shell moves `sleep` into the foreground process group
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut detected = None;
    while Instant::now() < deadline {
        let reply = call(&node, Op::PtyForegroundQuery { session_id }).await;
        if let Op::PtyForegroundState {
            foreground_program: Some(prog),
            ..
        } = reply
        {
            detected = Some(prog);
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    assert!(
        detected
            .as_deref()
            .is_some_and(|name| name.contains("sleep")),
        "expected foreground sleep process, got {detected:?}"
    );

    let _ = call(&node, Op::PtyClose { session_id }).await;
}
