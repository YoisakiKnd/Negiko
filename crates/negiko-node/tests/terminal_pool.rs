#![cfg(unix)]
use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{ControlFrame, ControlOp as Op, SecurityMode, ShellIntegrationState};
use std::time::Duration;

async fn call(node: &NodeHandle, origin: Origin, payload: Op) -> Op {
    let Packet::Control(f) = node
        .request(
            origin,
            ControlFrame {
                id: "pool".into(),
                target_node_id: None,
                payload,
            },
        )
        .await
    else {
        panic!()
    };
    f.payload
}

#[tokio::test]
async fn detach_keeps_session_live_and_private() {
    let dir = tempfile::tempdir().unwrap();
    let node = NodeHandle::new(NodeConfig {
        allowed_roots: vec![dir.path().to_owned()],
        security_mode: SecurityMode::FullTrust,
        ..Default::default()
    })
    .unwrap();
    let rx = node.subscribe();
    let old = serde_json::json!({
        "op":"pty.open","cwd":dir.path(),"program":"/bin/sh",
        "args":["-c",r"printf '\033]2;Test\007\033]7;file:///one%%20two\007\033]133;A\007'; read x"],
        "rows":24,"cols":80
    });
    let Op::PtyOpened { session_id } =
        call(&node, Origin::Local, serde_json::from_value(old).unwrap()).await
    else {
        panic!()
    };
    drop(rx);
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let Op::PtyEntries { sessions } = call(&node, Origin::Local, Op::PtyList).await else {
                panic!()
            };
            assert_eq!(sessions.len(), 1);
            let s = &sessions[0];
            assert_eq!(s.session_id, session_id);
            if s.shell_integration == ShellIntegrationState::Osc133 {
                assert_eq!(s.title, "Test");
                assert_eq!(s.cwd, "/one two");
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        call(&node, Origin::Hub, Op::PtyList).await,
        Op::PtyEntries { sessions: vec![] }
    );
    let meta = Op::PtySetMeta {
        session_id,
        title: Some("Custom".into()),
        pinned: Some(true),
    };
    let paste = Op::PtyPaste {
        session_id,
        text: "no enter".into(),
    };
    for op in [meta, paste] {
        assert!(matches!(
            call(&node, Origin::Hub, op.clone()).await,
            Op::Error { .. }
        ));
        assert_eq!(call(&node, Origin::Local, op).await, Op::Ack);
    }
    let Op::PtyEntries { sessions } = call(&node, Origin::Local, Op::PtyList).await else {
        panic!()
    };
    assert!(sessions[0].pinned);
    assert_eq!(sessions[0].title, "Custom");
    assert_eq!(
        call(&node, Origin::Local, Op::PtyClose { session_id }).await,
        Op::Ack
    );
}
