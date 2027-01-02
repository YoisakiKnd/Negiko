#![cfg(unix)]
use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig, sftp::SftpTransferService};
use negiko_protocol::{
    BinaryFrame, ControlFrame, ControlOp as Op, FrameKind, SftpDirection as Direction,
    SftpTransfer, SftpTransferStatus as Status,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::Duration};
use tokio::time::{sleep, timeout};
fn server() -> Option<String> {
    std::env::var("NEGIKO_TEST_SFTP_SERVER").ok().or_else(|| {
        ["/usr/libexec/sftp-server", "/usr/lib/openssh/sftp-server"]
            .into_iter()
            .find(|s| Path::new(s).is_file())
            .map(String::from)
    })
}
fn node(root: &Path, cmd: Vec<String>) -> NodeHandle {
    NodeHandle::new(NodeConfig {
        allowed_roots: vec![root.into()],
        ssh_hosts: vec![
            serde_json::from_value(
                json!({"id":"test","host":"local","label":"probe","sftp_command_override":cmd}),
            )
            .unwrap(),
        ],
        ..Default::default()
    })
    .unwrap()
}
fn frame(payload: Op) -> ControlFrame {
    ControlFrame {
        id: "test".into(),
        target_node_id: None,
        payload,
    }
}
async fn call(n: &NodeHandle, op: Op) -> Op {
    let Packet::Control(f) = n.request(Origin::Local, frame(op)).await else {
        panic!()
    };
    f.payload
}
fn job(direction: Direction, local: &Path, remote: &Path, overwrite: bool) -> Op {
    Op::SftpTransferEnqueue {
        ssh_host_id: "test".into(),
        direction,
        local_path: local.display().to_string(),
        remote_path: remote.display().to_string(),
        resume: true,
        overwrite,
    }
}
async fn transfer(n: &NodeHandle, op: Op) -> SftpTransfer {
    let mut updates = n.subscribe();
    let reply = call(n, op).await;
    let Op::SftpTransferQueued { transfer } = reply else {
        panic!("{reply:?}")
    };
    timeout(Duration::from_secs(10), async {
        loop {
            if let Packet::Control(f) = updates.recv().await.unwrap()
                && let Op::SftpTransferUpdated { transfer: t } = f.payload
                && t.transfer_id == transfer.transfer_id
                && !matches!(t.status, Status::Running | Status::Queued)
            {
                return t;
            }
        }
    })
    .await
    .unwrap()
}
#[tokio::test]
async fn openssh_multichunk_verified_resume_and_atomic_download() {
    let Some(server) = server() else { return };
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let n = node(&root, vec![server]);
    let source = root.join("source");
    let remote = root.join("remote");
    let target = root.join("download");
    let bytes: Vec<_> = (0..600_123).map(|i| (i % 251) as u8).collect();
    fs::write(&source, &bytes).unwrap();
    let stage = SftpTransferService::upload_stage(remote.to_str().unwrap());
    fs::write(&stage, b"different").unwrap();
    let upload = job(Direction::Upload, &source, &remote, false);
    let failed = transfer(&n, upload.clone()).await;
    assert!(failed.error.unwrap().contains("prefix"));
    assert!(!remote.exists());
    fs::write(&stage, &bytes[..bytes.len() / 2]).unwrap();
    let done = transfer(&n, upload.clone()).await;
    assert_eq!(done.status, Status::Completed, "{done:?}");
    assert_eq!(done.resumed_from, 300061);
    assert_eq!(done.bytes_transferred, 600123);
    assert_eq!(
        Sha256::digest(fs::read(&remote).unwrap()),
        Sha256::digest(&bytes)
    );
    assert!(!Path::new(&stage).exists());
    assert_eq!(transfer(&n, upload).await.status, Status::Failed);
    fs::write(&target, "old").unwrap();
    assert_eq!(
        transfer(&n, job(Direction::Download, &target, &remote, false))
            .await
            .status,
        Status::Failed
    );
    assert_eq!(fs::read(&target).unwrap(), b"old");
    let done = transfer(&n, job(Direction::Download, &target, &remote, true)).await;
    assert_eq!(done.status, Status::Completed, "{done:?}");
    assert_eq!(fs::read(&target).unwrap(), bytes);
    fs::remove_file(&target).unwrap();
    assert_eq!(
        transfer(&n, job(Direction::Download, &target, &remote, false))
            .await
            .status,
        Status::Completed
    );
    assert_eq!(fs::read(&target).unwrap(), bytes);
    fs::write(&source, "new").unwrap();
    assert_eq!(
        transfer(&n, job(Direction::Upload, &source, &remote, true))
            .await
            .status,
        Status::Completed
    );
    assert_eq!(fs::read(&remote).unwrap(), b"new");
    assert!(matches!(
        call(
            &n,
            job(Direction::Download, Path::new("/outside"), &remote, true)
        )
        .await,
        Op::Error { .. }
    ));
}
#[tokio::test]
async fn openssh_cancel_keeps_private_stage_and_does_not_publish() {
    use std::os::unix::fs::PermissionsExt;
    let Some(server) = server() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let n = node(&root, vec![server]);
    let remote = root.join("large");
    let target = root.join("keep");
    fs::write(&target, "untouched").unwrap();
    fs::File::create(&remote)
        .unwrap()
        .set_len(32 * 1024 * 1024)
        .unwrap();
    let mut rx = n.subscribe();
    let Op::SftpTransferQueued { transfer } =
        call(&n, job(Direction::Download, &target, &remote, true)).await
    else {
        panic!()
    };
    let transfer_id = transfer.transfer_id;
    let mut interrupted = false;
    timeout(Duration::from_secs(5), async {
        loop {
            if let Packet::Control(frame) = rx.recv().await.unwrap()
                && let Op::SftpTransferUpdated { transfer } = frame.payload
            {
                match transfer.status {
                    Status::Running if !interrupted => {
                        interrupted = true;
                        assert!(matches!(
                            call(&n, Op::SftpTransferCancel { transfer_id }).await,
                            Op::SftpQueueState { .. }
                        ));
                    }
                    Status::Running => {}
                    Status::Cancelled => break,
                    _ => panic!("unexpected {transfer:?}"),
                }
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"untouched");
    let m = fs::metadata(root.join(format!(".negiko-dl-{transfer_id}.part"))).unwrap();
    assert_eq!(m.permissions().mode() & 0o077, 0);
    assert!(m.len() < 32 * 1024 * 1024);
}
#[tokio::test]
async fn openssh_scope_refuses_incomplete_delete() {
    let Some(server) = server() else { return };
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let n = node(&root, vec![server]);
    let path = root.join("tree");
    fs::create_dir(&path).unwrap();
    fs::write(path.join("file"), "abc").unwrap();
    std::os::unix::fs::symlink(&root, path.join("link")).unwrap();
    let scan = Op::SftpScanScope {
        ssh_host_id: "test".into(),
        path: path.display().to_string(),
    };
    let remove = Op::SftpRemoveTree {
        ssh_host_id: "test".into(),
        path: path.display().to_string(),
    };
    assert_eq!(
        call(&n, scan.clone()).await,
        Op::SftpScopePreview {
            files: 1,
            dirs: 1,
            total_bytes: 3,
            skipped_symlinks: 1,
            truncated: false
        }
    );
    assert!(matches!(call(&n, remove.clone()).await, Op::Error { .. }));
    fs::remove_file(path.join("link")).unwrap();
    fs::create_dir_all(path.join("a/".repeat(17))).unwrap();
    assert!(matches!(
        call(&n, scan).await,
        Op::SftpScopePreview {
            truncated: true,
            ..
        }
    ));
    assert!(matches!(call(&n, remove.clone()).await, Op::Error { .. }));
    assert!(path.join("file").is_file());
    fs::remove_dir_all(path.join("a")).unwrap();
    assert_eq!(call(&n, remove).await, Op::Ack);
    assert!(!path.exists());
}
#[tokio::test]
async fn two_active_64_waiting_and_cancellation() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let n = node(&root, vec!["/bin/sleep".into(), "20".into()]);
    for i in 0..67 {
        let reply = call(
            &n,
            job(
                Direction::Download,
                &root.join(format!("dl{i}")),
                Path::new("/remote"),
                false,
            ),
        )
        .await;
        if i < 66 {
            assert!(matches!(reply, Op::SftpTransferQueued { .. }), "{reply:?}");
        } else {
            assert!(matches!(reply,Op::Error{message,..} if message.contains("queue full")));
        }
    }
    let Op::SftpQueueState { transfers } = call(&n, Op::SftpQueueQuery).await else {
        panic!()
    };
    assert_eq!(
        transfers
            .iter()
            .filter(|t| t.status == Status::Running)
            .count(),
        2
    );
    assert_eq!(
        transfers
            .iter()
            .filter(|t| t.status == Status::Queued)
            .count(),
        64
    );
    for t in transfers.into_iter().rev() {
        call(
            &n,
            Op::SftpTransferCancel {
                transfer_id: t.transfer_id,
            },
        )
        .await;
    }
    timeout(Duration::from_secs(3), async {
        loop {
            let Op::SftpQueueState { transfers } = call(&n, Op::SftpQueueQuery).await else {
                panic!()
            };
            if transfers.iter().all(|t| t.status == Status::Cancelled) {
                assert_eq!(transfers.len(), 32);
                break;
            }
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}
#[tokio::test]
async fn isolated_askpass_round_trip_and_one_shot_reply() {
    let Some(server) = server() else { return };
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let script = r#"test "$SSH_ASKPASS_REQUIRE" = force && test "$DISPLAY" = negiko:0 || exit 1
answer=$("$SSH_ASKPASS" 'Password:') || exit 2
test "${#answer}" = 7 || exit 3
unset answer
exec "$1""#;
    let n = node(
        &root,
        vec![
            "/bin/sh".into(),
            "-c".into(),
            script.into(),
            "sh".into(),
            server,
        ],
    );
    let mut events = n.subscribe();
    let n2 = n.clone();
    let task = tokio::spawn(async move {
        call(
            &n2,
            Op::SftpListDir {
                ssh_host_id: "test".into(),
                path: root.display().to_string(),
            },
        )
        .await
    });
    let Packet::Control(f) = timeout(Duration::from_secs(4), events.recv())
        .await
        .unwrap()
        .unwrap()
    else {
        panic!()
    };
    let Op::SshAuthPrompt {
        prompt_id,
        prompt,
        echo,
        ..
    } = f.payload
    else {
        panic!()
    };
    assert!(!echo);
    assert_eq!(prompt, "Password:");
    let reply = Op::SshAuthReply {
        prompt_id,
        secret: Some("fixture".into()),
    };
    assert!(
        matches!(n.request(Origin::Hub,frame(reply.clone())).await,Packet::Control(f) if matches!(f.payload,Op::Error{..}))
    );
    assert_eq!(call(&n, reply.clone()).await, Op::Ack);
    assert!(matches!(call(&n, reply).await, Op::Error { .. }));
    let result = task.await.unwrap();
    assert!(matches!(result, Op::SftpEntries { .. }), "{result:?}");
}
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[tokio::test]
async fn pty_flood_live_cwd_and_stalled_input() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    fs::create_dir(root.join("child")).unwrap();
    let n = node(&root, vec![]);
    let mut rx = n.subscribe();
    let Op::PtyOpened { session_id } = call(
        &n,
        Op::PtyOpen {
            shell_integration: None,
            cwd: root.display().to_string(),
            program: Some("/bin/sh".into()),
            args: vec![
                "-c".into(),
                "cd child; head -c 2097152 /dev/zero; printf DONE; stty raw -echo; exec sleep 10"
                    .into(),
            ],
            rows: 16,
            cols: 80,
            ssh_host_id: None,
            env: Default::default(),
        },
    )
    .await
    else {
        panic!()
    };
    let mut out = Vec::new();
    timeout(Duration::from_secs(8), async {
        while !out.ends_with(b"DONE") {
            if let Packet::Binary(b) = rx.recv().await.unwrap() {
                out.extend_from_slice(BinaryFrame::decode(&b).unwrap().payload)
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(out.len(), 2097156);
    assert!(
        matches!(call(&n,Op::PtyForegroundQuery{session_id}).await,Op::PtyForegroundState{live_cwd:Some(cwd),..} if Path::new(&cwd)==root.join("child"))
    );
    let Packet::Binary(packet) = n
        .request(Origin::Local, frame(Op::PtySnapshotRequest { session_id }))
        .await
    else {
        panic!()
    };
    let snap =
        negiko_term::ScreenSnapshot::decode(BinaryFrame::decode(&packet).unwrap().payload).unwrap();
    assert_eq!(snap.extract_selection(0, 0, 0, 3), "DONE");
    let bytes = BinaryFrame {
        kind: FrameKind::PtyStdin,
        session_id,
        payload: &vec![b'x'; 2 * 1024 * 1024],
    }
    .encode();
    assert!(
        timeout(Duration::from_secs(2), n.input(Origin::Local, &bytes))
            .await
            .unwrap()
            .is_err()
    );
    assert_eq!(call(&n, Op::PtyClose { session_id }).await, Op::Ack);
}
