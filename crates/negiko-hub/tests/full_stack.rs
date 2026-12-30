//! Live SQLite Hub, authenticated browser socket, reverse-paired Node and OS PTY.
#![cfg(unix)]
use futures_util::{SinkExt, StreamExt};
use negiko_hub::{HubConfig, start_hub_server};
use negiko_node::{
    NodeHandle, Origin, Packet,
    config::{ConfigPaths, NodeConfig},
};
use negiko_protocol::{BinaryFrame, ControlFrame, ControlOp as Op, FrameKind, SecurityMode};
use negiko_term::{Color, ScreenSnapshot};
use serde_json::{Value, json};
use std::{fs, time::Duration};
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
async fn send(ws: &mut Socket, node: &str, id: &str, payload: Op) {
    let f = ControlFrame {
        id: id.into(),
        target_node_id: Some(node.into()),
        payload,
    };
    ws.send(Message::Text(serde_json::to_string(&f).unwrap().into()))
        .await
        .unwrap();
}
async fn incoming(ws: &mut Socket) -> Message {
    ws.next().await.expect("socket closed").unwrap()
}
async fn control(ws: &mut Socket) -> ControlFrame {
    loop {
        if let Message::Text(data) = incoming(ws).await {
            return serde_json::from_str(&data).unwrap();
        }
    }
}
async fn presence(ws: &mut Socket, node: &str, online: bool) {
    let frame = control(ws).await;
    let Op::NodePresence { nodes } = frame.payload else {
        panic!("{frame:?}")
    };
    assert_eq!(nodes.len(), 1);
    assert_eq!(nodes[0].node_id, node);
    assert_eq!(nodes[0].online, online);
}

#[tokio::test]
async fn live_pair_terminal_snapshot_files_and_local_cutoff() {
    timeout(Duration::from_secs(20), run())
        .await
        .expect("full-stack timeout");
}
async fn run() {
    let dir = tempfile::tempdir().unwrap();
    let workspace = dir.path().join("project");
    fs::create_dir(&workspace).unwrap();
    fs::write(workspace.join("sample.txt"), "hello").unwrap();
    let cwd = workspace.to_string_lossy().to_string();
    let (addr, hub) = start_hub_server(HubConfig {
        bind_addr: "127.0.0.1:0".parse().unwrap(),
        dev_master_key: Some([21; 32]),
        database_url: format!("sqlite://{}?mode=rwc", dir.path().join("hub.db").display()),
        ..Default::default()
    })
    .await
    .unwrap();
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();
    let account: Value = client
        .post(format!("{base}/api/v1/auth/register"))
        .json(&json!({"username":"operator","password":"integration-only-password"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let token = account["token"].as_str().unwrap();
    let issued: Value = client
        .post(format!("{base}/api/v1/nodes/pair/create"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let code = issued["code"].as_str().unwrap();
    assert_eq!(code.len(), 6);
    assert!(code.bytes().all(|b| b.is_ascii_digit()));
    let paths = ConfigPaths::resolve(Some(dir.path().join("config"))).unwrap();
    let creds = paths
        .claim_pairing_code(&base, code, "workstation", std::env::consts::OS)
        .await
        .unwrap();
    let nid = creds.node_id.clone();
    let (mut web, _) = connect_async(format!("ws://{addr}/api/v1/ws?token={token}"))
        .await
        .unwrap();
    presence(&mut web, &nid, false).await;
    let node = NodeHandle::new(NodeConfig {
        node_name: "workstation".into(),
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![workspace],
        ..Default::default()
    })
    .unwrap();
    let bridge = node.clone();
    let task = tokio::spawn(async move { bridge.connect_hub(creds).await });
    presence(&mut web, &nid, true).await;
    send(&mut web, &nid, "latency", Op::NodePing { timestamp_ms: 42 }).await;
    let pong = control(&mut web).await;
    assert_eq!(pong.id, "latency");
    assert_eq!(pong.target_node_id.as_ref(), Some(&nid));
    assert_eq!(pong.payload, Op::NodePong { timestamp_ms: 42 });
    send(
        &mut web,
        &nid,
        "open",
        Op::PtyOpen {
            cwd: cwd.clone(),
            program: Some("/bin/sh".into()),
            args: vec![],
            rows: 16,
            cols: 80,
        },
    )
    .await;
    let opened = control(&mut web).await;
    assert_eq!(opened.id, "open");
    assert_eq!(opened.target_node_id.as_ref(), Some(&nid));
    let Op::PtyOpened { session_id } = opened.payload else {
        panic!("{opened:?}")
    };
    let bytes = BinaryFrame {
        kind: FrameKind::PtyStdin,
        session_id,
        payload: b"printf '\\033[2J\\033[H\\033[32mLIVE\\033[0m\\n'\n",
    }
    .encode();
    web.send(Message::Binary(bytes.into())).await.unwrap();
    let mut output = Vec::new();
    while !output.windows(9).any(|s| s == b"\x1b[32mLIVE") {
        let Message::Binary(bytes) = incoming(&mut web).await else {
            panic!("expected PTY output")
        };
        let f = BinaryFrame::decode(&bytes).unwrap();
        assert_eq!(f.kind, FrameKind::PtyStdout);
        assert_eq!(f.session_id, session_id);
        output.extend_from_slice(f.payload);
    }
    send(
        &mut web,
        &nid,
        "snapshot",
        Op::PtySnapshotRequest { session_id },
    )
    .await;
    loop {
        let Message::Binary(bytes) = incoming(&mut web).await else {
            panic!("expected terminal frame")
        };
        let f = BinaryFrame::decode(&bytes).unwrap();
        assert_eq!(f.session_id, session_id);
        if f.kind == FrameKind::ScreenSnapshot {
            let screen = ScreenSnapshot::decode(f.payload).unwrap();
            assert_eq!(screen.extract_selection(0, 0, 0, 3), "LIVE");
            assert_eq!(screen.cell(0, 0).unwrap().fgcolor(), Color::Idx(2));
            break;
        }
    }
    send(&mut web, &nid, "tree", Op::LocalFsTree { path: cwd }).await;
    let tree = control(&mut web).await;
    assert_eq!(tree.id, "tree");
    assert_eq!(tree.target_node_id.as_ref(), Some(&nid));
    assert!(
        matches!(tree.payload,Op::LocalFsEntries{entries} if entries.len()==1 && entries[0].name=="sample.txt")
    );
    let ack = node
        .request(
            Origin::Local,
            ControlFrame {
                id: "cut".into(),
                target_node_id: None,
                payload: Op::NodePolicy {
                    security_mode: SecurityMode::LocalOnly,
                },
            },
        )
        .await;
    assert!(matches!(ack,Packet::Control(f) if f.payload==Op::Ack));
    timeout(Duration::from_secs(2), presence(&mut web, &nid, false))
        .await
        .expect("local cutoff did not propagate");
    task.abort();
    let _ = task.await;
    web.close(None).await.unwrap();
    drop(node);
    hub.shutdown().await.unwrap();
}
