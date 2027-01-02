#![cfg(unix)]

use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{ControlFrame, ControlOp as Op};
use std::time::Duration;

#[tokio::test]
async fn pty_sets_negiko_terminal_env_and_scrubs_outer_terminal_vars() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let node = NodeHandle::new(NodeConfig {
        allowed_roots: vec![root.clone()],
        ..Default::default()
    })
    .unwrap();
    let mut rx = node.subscribe();

    let script = "printf 'TP=%s|LT=%s|CT=%s|GH=%s|IT=%s\\n' \
                  \"$TERM_PROGRAM\" \"$LC_TERMINAL\" \"$COLORTERM\" \
                  \"${GHOSTTY_RESOURCES_DIR:-UNSET}\" \"${ITERM_SESSION_ID:-UNSET}\"";
    let reply = node
        .request(
            Origin::Local,
            ControlFrame {
                id: "pty-env".into(),
                target_node_id: None,
                payload: Op::PtyOpen {
                    shell_integration: None,
                    cwd: root.to_string_lossy().into_owned(),
                    program: Some("/bin/sh".into()),
                    args: vec!["-c".into(), script.into()],
                    rows: 24,
                    cols: 120,
                    ssh_host_id: None,
                    env: Default::default(),
                },
            },
        )
        .await;
    let Packet::Control(frame) = reply else {
        panic!("expected control reply");
    };
    let Op::PtyOpened { session_id } = frame.payload else {
        panic!("expected PtyOpened, got {:?}", frame.payload);
    };

    let mut output = String::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        let Ok(Ok(packet)) = tokio::time::timeout(Duration::from_secs(1), rx.recv()).await else {
            break;
        };
        match packet {
            Packet::Binary(bytes) if bytes.len() > 17 => {
                output.push_str(&String::from_utf8_lossy(&bytes[17..]));
                if output.contains("TP=Negiko") && output.contains("IT=UNSET") {
                    break;
                }
            }
            Packet::Control(f) if matches!(f.payload, Op::PtyClosed { session_id: id, .. } if id == session_id) =>
            {
                break;
            }
            _ => {}
        }
    }

    assert!(
        output.contains("TP=Negiko|LT=Negiko|CT=truecolor|GH=UNSET|IT=UNSET"),
        "unexpected PTY env output: {output:?}"
    );
}
