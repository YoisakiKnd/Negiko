use futures_util::{SinkExt, StreamExt};
use negiko_node::{
    NodeHandle, Origin, Packet,
    config::{ConfigPaths, NodeConfig},
};
use negiko_protocol::{ControlOp as Op, UnifiedEvent as Event, *};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, time::Duration};
use tempfile::tempdir;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{Request, Response},
    },
};
use uuid::Uuid;

async fn http(socket: TcpStream, path: &str) -> (TcpStream, BTreeMap<String, String>, Value) {
    let mut reader = BufReader::new(socket);
    let mut line = String::new();
    reader.read_line(&mut line).await.unwrap();
    assert_eq!(line, format!("POST {path} HTTP/1.1\r\n"));
    let mut headers = BTreeMap::new();
    loop {
        let mut line = String::new();
        assert_ne!(reader.read_line(&mut line).await.unwrap(), 0);
        if line == "\r\n" {
            break;
        }
        let (key, val) = line.trim().split_once(':').unwrap();
        headers.insert(key.to_ascii_lowercase(), val.trim().to_string());
    }
    let mut bytes = vec![0; headers["content-length"].parse().unwrap()];
    reader.read_exact(&mut bytes).await.unwrap();
    (
        reader.into_inner(),
        headers,
        serde_json::from_slice(&bytes).unwrap(),
    )
}
fn frame(payload: Op) -> ControlFrame {
    ControlFrame {
        id: "r1".into(),
        target_node_id: None,
        payload,
    }
}
fn wire(payload: Op) -> Message {
    Message::Text(serde_json::to_string(&frame(payload)).unwrap().into())
}
async fn next(ws: &mut WebSocketStream<TcpStream>) -> Op {
    loop {
        let value = ws.next().await.unwrap().unwrap();
        if let Message::Text(msg) = value {
            return serde_json::from_str::<ControlFrame>(&msg).unwrap().payload;
        }
    }
}

#[tokio::test]
async fn pairing_reverse_bridge_reconnect_heartbeat_and_remote_operations() {
    let dir = tempdir().unwrap();
    let workspace = dir.path().join("workspace");
    fs::create_dir(&workspace).unwrap();
    let root = workspace
        .canonicalize()
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    fs::write(workspace.join("hello"), "ok").unwrap();
    let cfg = NodeConfig {
        node_name: "Mac".into(),
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![workspace],
        ..Default::default()
    };
    let node = NodeHandle::new(cfg).unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().join("config"))).unwrap();
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = server.local_addr().unwrap();
    let hub = async {
        let (mut socket, _, body) =
            http(server.accept().await.unwrap().0, "/api/v1/nodes/pair/claim").await;
        assert_eq!(
            body,
            json!({"code":"123456","display_name":"Mac","os_info":"test-os"})
        );
        let response=json!({"node_id":"paired","device_token":"token-1","bridge_ws_url":format!("ws://{addr}/api/v1/bridge")}).to_string();
        socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len()).as_bytes()).await.unwrap();
        drop(socket);
        for attempt in 0..2 {
            let mut ws = accept_hdr_async(
                server.accept().await.unwrap().0,
                |r: &Request, res: Response| {
                    assert_eq!(r.uri().path(), "/api/v1/bridge");
                    assert_eq!(r.headers()["authorization"], "Bearer token-1");
                    Ok(res)
                },
            )
            .await
            .unwrap();
            let Op::NodeHello {
                node_id,
                display_name,
                os_info,
                version,
                security_mode,
                agents,
                recipes,
                allowed_roots,
            } = next(&mut ws).await
            else {
                panic!("hello must be first")
            };
            assert_eq!(node_id, "paired");
            assert_eq!(version, 1);
            assert_eq!(display_name, "Mac");
            assert!(!os_info.is_empty());
            assert_eq!(security_mode, SecurityMode::FullTrust);
            assert!(agents.contains(&"codex".into()));
            assert!(recipes.is_empty());
            assert_eq!(allowed_roots, std::slice::from_ref(&root));
            if attempt == 1 {
                let edit = Op::LocalAgentRemove {
                    agent_id: "codex".into(),
                };
                assert!(
                    matches!(node.request(Origin::Local,frame(edit)).await,Packet::Control(f) if matches!(f.payload,Op::LocalConfigState{..}))
                );
            }
            ws.send(wire(Op::NodeWelcome {
                node_id,
                version,
                heartbeat_ms: 250,
            }))
            .await
            .unwrap();
            if attempt == 0 {
                ws.close(None).await.unwrap();
                continue;
            }
            let Op::NodePresence { nodes } = next(&mut ws).await else {
                panic!("lost catalog edit during handshake")
            };
            assert_eq!(nodes[0].node_id, "paired");
            assert!(!nodes[0].agents.contains(&"codex".into()));
            let Op::NodePing { timestamp_ms } = next(&mut ws).await else {
                panic!("no ping")
            };
            ws.send(wire(Op::NodePong { timestamp_ms })).await.unwrap();
            ws.send(wire(Op::NodePing { timestamp_ms: 17 }))
                .await
                .unwrap();
            assert_eq!(next(&mut ws).await, Op::NodePong { timestamp_ms: 17 });
            ws.send(wire(Op::LocalFsTree { path: root.clone() }))
                .await
                .unwrap();
            let Op::LocalFsEntries { entries } = next(&mut ws).await else {
                panic!()
            };
            assert_eq!(entries[0].name, "hello");
            ws.send(wire(Op::PtyOpen {
                shell_integration: None,
                cwd: root.clone(),
                program: None,
                args: vec![],
                rows: 12,
                cols: 80,
                ssh_host_id: None,
                env: Default::default(),
            }))
            .await
            .unwrap();
            let Op::PtyOpened { session_id } = next(&mut ws).await else {
                panic!()
            };
            ws.send(wire(Op::PtyClose { session_id })).await.unwrap();
            assert_eq!(next(&mut ws).await, Op::Ack);
            loop {
                match next(&mut ws).await {
                    Op::PtyClosed { session_id: s, .. } => {
                        assert_eq!(s, session_id);
                        break;
                    }
                    Op::NodePing { timestamp_ms } => {
                        ws.send(wire(Op::NodePong { timestamp_ms })).await.unwrap()
                    }
                    other => panic!("unexpected: {other:?}"),
                }
            }
        }
    };
    let client = async {
        paths
            .claim_pairing_code(&format!("http://{addr}/"), "123456", "Mac", "test-os")
            .await
            .unwrap();
        let creds = paths.credentials().unwrap().unwrap();
        assert_eq!(creds.node_id, "paired");
        assert_eq!(creds.device_token, "token-1");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(paths.directory.join("credentials.toml"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o077,
                0
            );
        }
        node.connect_hub(creds).await.unwrap();
    };
    timeout(Duration::from_secs(10), async {
        tokio::select! {_=hub=>{},_=client=>panic!("connector should be persistent")}
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn bot_observations_and_session_savings_reach_wire_and_disk() {
    let dir = tempdir().unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().join("node.toml"))).unwrap();
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut cfg = paths.load_or_init().unwrap();
    cfg.providers.push(serde_json::from_value(json!({"id":"mock","name":"Mock","scope":"local","protocol":"openai_completions","base_url":format!("http://{}/v1",server.local_addr().unwrap()),"api_key":"key"})).unwrap());
    let node = NodeHandle::new(cfg).unwrap();
    let thread_id = Uuid::new_v4();
    let mut events = node.subscribe();
    let mut messages = Vec::new();
    for (id, name, input, content) in [
        (
            "a",
            "read_file",
            json!({"path":"foo.txt"}),
            "line\n".repeat(250),
        ),
        (
            "b",
            "read_file",
            json!({"path":"foo.txt"}),
            "line\n".repeat(250),
        ),
        (
            "c",
            "run_command",
            json!({"command":"cargo test"}),
            "test parser ... ok\n".repeat(100),
        ),
        (
            "d",
            "list_files",
            json!({}),
            (0..1200).map(|i| format!("path/file_{i}.txt\n")).collect(),
        ),
    ] {
        for (role, block) in [
            (
                Role::Assistant,
                ContentBlock::ToolUse {
                    call_id: id.into(),
                    name: name.into(),
                    input_json: input.to_string(),
                },
            ),
            (
                Role::Tool,
                ContentBlock::ToolResult {
                    call_id: id.into(),
                    content,
                    is_error: false,
                },
            ),
        ] {
            messages.push(CanonicalMessage {
                id: Uuid::new_v4(),
                role,
                blocks: vec![block],
                created_at_ms: 1,
                model_tag: None,
            });
        }
    }
    let op = Op::BotTurnStart {
        thread_id,
        provider_id: "mock".into(),
        model: "m".into(),
        messages,
        max_output_tokens: None,
        tools: ["read_file", "activate_tool_group", "browser_click"]
            .map(|name| ToolSpec {
                name: name.into(),
                description: "long description ".repeat(80),
                parameters: json!({"type":"object"}),
            })
            .into(),
        parse_think_tags: false,
        system_prompt: None,
        temperature: None,
        reasoning_effort: None,
        thinking_budget_tokens: None,
    };
    assert!(
        matches!(node.request(Origin::Local,frame(op)).await,Packet::Control(f) if f.payload==Op::Ack)
    );
    let (mut sock, _, body) = http(server.accept().await.unwrap().0, "/v1/chat/completions").await;
    let text = body.to_string();
    assert!(text.contains("activate_tool_group") && !text.contains("browser_click"));
    for key in ["unchanged since turn #1", "100 passing tests", "omitted"] {
        assert!(text.contains(key), "missing {key}");
    }
    sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":100,\"prompt_tokens_details\":{\"cached_tokens\":60}}}\n\ndata: [DONE]\n\n").await.unwrap();
    let saved = loop {
        if let Packet::Control(f) = timeout(Duration::from_secs(5), events.recv())
            .await
            .unwrap()
            .unwrap()
            && let Op::BotEvent {
                event: Event::TurnCompleted { usage: Some(u), .. },
                ..
            } = f.payload
        {
            break u.saved_input_tokens;
        }
    };
    assert!(saved > 1000);
    for query in [
        Op::TokenSavingsQuery,
        Op::SessionTokenSavingsQuery {
            session_id: thread_id,
        },
    ] {
        let Packet::Control(f) = node.request(Origin::Local, frame(query)).await else {
            panic!()
        };
        let Op::TokenSavingsState { snapshot } = f.payload else {
            panic!()
        };
        assert_eq!(snapshot.dedup_hits, 1);
        assert!(snapshot.lazy_schema_saved_tokens > 0);
        assert_eq!(snapshot.total_saved_tokens(), saved);
        assert_eq!(snapshot.cache_hit_ratio_bps(), 6000);
        assert_eq!(
            snapshot,
            negiko_node::savings::cumulative(dir.path()).unwrap()
        );
    }
}

#[tokio::test]
async fn local_bot_streams_vendor_sse_with_private_profile_and_cancels() {
    let dir = tempdir().unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().join("node.toml"))).unwrap();
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = server.local_addr().unwrap();
    fs::write(&paths.node_file, "node_name='local'").unwrap();
    fs::write(
        dir.path().join("providers.toml"),
        format!(
            r#"[[providers]]
provider_id="local"
display_name="Local"
scope="local"
protocol="openai_completions"
base_url="http://{addr}/v1"
api_key="old"
[providers.extra_headers]
x-project="negiko"
"#
        ),
    )
    .unwrap();
    let node = NodeHandle::new(paths.load().unwrap()).unwrap();
    let mut updated = paths.load().unwrap().providers.remove(0);
    updated.api_key = Some("private".into());
    node.upsert_local_provider(updated).unwrap();
    let thread_id = Uuid::new_v4();
    let op = Op::BotTurnStart {
        thread_id,
        provider_id: "local".into(),
        model: "m".into(),
        messages: vec![CanonicalMessage {
            id: Uuid::new_v4(),
            role: Role::User,
            blocks: vec![ContentBlock::Text { text: "hey".into() }],
            created_at_ms: 1,
            model_tag: None,
        }],
        max_output_tokens: Some(128),
        tools: vec![ToolSpec {
            name: "read_file".into(),
            description: "read".into(),
            parameters: json!({"type":"object"}),
        }],
        parse_think_tags: true,
        system_prompt: Some("temporary".into()),
        temperature: Some(0.5),
        reasoning_effort: Some("low".into()),
        thinking_budget_tokens: None,
    };
    let mut events = node.subscribe();
    assert!(
        matches!(node.request(Origin::Hub,frame(op.clone())).await,Packet::Control(f) if matches!(f.payload,Op::Error{..}))
    );
    assert!(
        matches!(node.request(Origin::Local,frame(op)).await,Packet::Control(f) if f.payload==Op::Ack)
    );
    let (mut sock, headers, body) =
        http(server.accept().await.unwrap().0, "/v1/chat/completions").await;
    assert_eq!(body["messages"][0]["content"], "temporary");
    assert_eq!(body["messages"][1]["content"], "hey");
    assert_eq!(body["reasoning_effort"], "low");
    assert_eq!(body["temperature"], 0.5);
    assert_eq!(body["tools"][0]["function"]["name"], "read_file");
    assert_eq!(body["max_completion_tokens"], 128);
    assert_eq!(headers["x-project"], "negiko");
    assert_eq!(headers["authorization"], "Bearer private");
    sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"<think>plan</think>hello\"}}]}\n\n").await.unwrap();
    let mut seen = Vec::new();
    loop {
        let Packet::Control(f) = timeout(Duration::from_secs(5), events.recv())
            .await
            .unwrap()
            .unwrap()
        else {
            panic!()
        };
        let Op::BotEvent {
            thread_id: t,
            event,
        } = f.payload
        else {
            panic!()
        };
        assert_eq!(t, thread_id);
        match event {
            Event::TurnStarted { .. } => seen.push("started"),
            Event::ThinkingDelta { text, .. } => {
                assert_eq!(text, "plan");
                seen.push("thinking");
            }
            Event::TextDelta { text } => {
                assert_eq!(text, "hello");
                seen.push("text");
                assert!(
                    matches!(node.request(Origin::Local,frame(Op::BotTurnCancel{thread_id})).await,Packet::Control(f) if f.payload==Op::Ack)
                );
            }
            Event::TurnCompleted { stop_reason, .. } => {
                assert_eq!(stop_reason, "cancelled");
                break;
            }
            _ => panic!("unexpected event"),
        }
    }
    assert_eq!(seen, ["started", "thinking", "text"]);
}

#[tokio::test]
async fn only_local_policy_can_suspend_and_resume_the_same_connector() {
    use SecurityMode::*;
    use negiko_node::config::Credentials;
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let node = NodeHandle::new(NodeConfig::default()).unwrap();
    let creds = Credentials {
        node_id: "n".into(),
        device_token: "secret".into(),
        bridge_ws_url: format!("ws://{}/bridge", server.local_addr().unwrap()),
    };
    let client = node.clone();
    let task = tokio::spawn(async move { client.connect_hub(creds).await });
    timeout(Duration::from_secs(6),async {
        let mut ws=tokio_tungstenite::accept_async(server.accept().await.unwrap().0).await.unwrap();
        assert!(matches!(next(&mut ws).await,Op::NodeHello{security_mode:PromptHighRisk,..}));
        ws.send(wire(Op::NodeWelcome{node_id:"n".into(),version:1,heartbeat_ms:30000})).await.unwrap();
        ws.send(wire(Op::NodePolicy{security_mode:FullTrust})).await.unwrap();
        assert!(matches!(next(&mut ws).await,Op::Error{..}));
        assert_eq!(node.security_mode(),PromptHighRisk);
        for security_mode in [FullTrust,PromptHighRisk,LocalOnly] {
            let change=Op::NodePolicy{security_mode};
            let reply=node.request(Origin::Local,frame(change.clone())).await;
            assert!(matches!(reply,Packet::Control(f) if f.payload==Op::Ack));
            assert_eq!(node.summary("n".into()).security_mode,security_mode);
            if security_mode!=LocalOnly {assert_eq!(next(&mut ws).await,change);}
        }
        assert!(matches!(ws.next().await,None|Some(Err(_))|Some(Ok(Message::Close(_)))));
        for op in [Op::NodeList,Op::NodePolicy{security_mode:FullTrust}] {
            assert!(matches!(node.request(Origin::Hub,frame(op)).await,Packet::Control(f) if matches!(f.payload,Op::Error{..})));
        }
        assert!(matches!(node.request(Origin::Local,frame(Op::NodeList)).await,Packet::Control(f) if matches!(f.payload,Op::NodePresence{..})));
        assert!(timeout(Duration::from_millis(450),server.accept()).await.is_err());
        assert!(!task.is_finished());
        node.request(Origin::Local,frame(Op::NodePolicy{security_mode:FullTrust})).await;
        let mut resumed=tokio_tungstenite::accept_async(server.accept().await.unwrap().0).await.unwrap();
        assert!(matches!(next(&mut resumed).await,Op::NodeHello{security_mode:FullTrust,..}));
    }).await.unwrap();
    task.abort();
    let _ = task.await;
}
