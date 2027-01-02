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
    assert_eq!(nodes.len(), 2);
    assert!(nodes[1].is_cloud_workspace && nodes[1].online);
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
    let mut config = paths.load_or_init().unwrap();
    for id in ["claude", "gemini"] {
        config.acp_agents.get_mut(id).unwrap().tui_command = Some("/bin/true".into());
    }
    let codex = config.acp_agents.get_mut("codex").unwrap();
    codex.tui_command = Some("/bin/sh".into());
    codex.tui_args=vec!["-c".into(),r#"
        stty raw -echo
        printf '\033]133;C;stub\007relay-output\033]133;D;0\007\r\n• Working (0s • esc to interrupt)'
        [ "$(dd bs=1 count=2 2>/dev/null)" = ok ] || exit 1
    "#.into()];
    let node = NodeHandle::new(NodeConfig {
        node_name: "workstation".into(),
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![workspace],
        ..config
    })
    .unwrap();
    let bridge = node.clone();
    let task = tokio::spawn(async move { bridge.connect_hub(creds).await });
    presence(&mut web, &nid, true).await;
    live_catalog(&mut web, &nid, &paths, &cwd).await;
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
            shell_integration: None,
            cwd: cwd.clone(),
            program: Some("/bin/sh".into()),
            args: vec![],
            rows: 16,
            cols: 80,
            ssh_host_id: None,
            env: Default::default(),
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
    send(
        &mut web,
        &nid,
        "tree",
        Op::LocalFsTree { path: cwd.clone() },
    )
    .await;
    let tree = control(&mut web).await;
    assert_eq!(tree.id, "tree");
    assert_eq!(tree.target_node_id.as_ref(), Some(&nid));
    assert!(
        matches!(tree.payload,Op::LocalFsEntries{entries} if entries.len()==1 && entries[0].name=="sample.txt")
    );
    native_pool_relay(&mut web, &nid, &cwd).await;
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

async fn native_pool_relay(web: &mut Socket, nid: &str, cwd: &str) {
    use negiko_protocol::{AgentRunState, BlockSource, PtySessionKind};
    send(
        web,
        nid,
        "spawn",
        Op::AgentNativeSpawn {
            agent: "codex".into(),
            cwd: cwd.into(),
            ssh_host_id: None,
            rows: 24,
            cols: 80,
            initial_prompt: None,
            isolate_worktree: false,
            worktree_name: None,
        },
    )
    .await;
    let spawned = control(web).await;
    let Op::AgentNativeSpawned {
        agent_session_id,
        pty_session_id: session_id,
        ..
    } = spawned.payload
    else {
        panic!("{spawned:?}")
    };
    let mut working = false;
    let mut block = None;
    let mut updated = false;
    while !(working && updated && block.is_some()) {
        let frame = control(web).await;
        assert_eq!(frame.target_node_id.as_deref(), Some(nid));
        match frame.payload {
            Op::PtySessionUpdated { session } if session.session_id == session_id => {
                assert_eq!(session.kind, PtySessionKind::AgentNative);
                assert_eq!(session.owner_agent_session_id, Some(agent_session_id));
                updated = true;
            }
            Op::AgentStateEvent { info } if info.state == AgentRunState::Working => {
                assert_eq!(info.agent_session_id, agent_session_id);
                working = true;
            }
            Op::PtyBlocks {
                session_id: s,
                blocks,
            } if s == session_id => {
                for b in blocks {
                    assert_eq!(b.source, BlockSource::AgentPty);
                    if b.finished_at_ms.is_some() {
                        block = Some(b.block_id);
                    }
                }
            }
            Op::Error { message, .. } => panic!("{message}"),
            _ => (),
        }
    }
    send(web, nid, "list", Op::PtyList).await;
    assert!(
        matches!(control(web).await.payload,Op::PtyEntries{sessions} if sessions.iter().any(|s|s.session_id==session_id))
    );
    send(web, nid, "states", Op::AgentStateList).await;
    assert!(
        matches!(control(web).await.payload,Op::AgentStates{agents} if agents.iter().any(|s|s.agent_session_id==agent_session_id))
    );
    send(
        web,
        nid,
        "block",
        Op::PtyBlockQuery {
            session_id,
            block_id: block.unwrap(),
            max_bytes: None,
        },
    )
    .await;
    assert!(
        matches!(control(web).await.payload,Op::PtyBlockOutput{output,..} if output=="relay-output")
    );
    send(
        web,
        nid,
        "no-remote-decision",
        Op::AgentNativeDecide {
            agent_session_id,
            allow: true,
        },
    )
    .await;
    assert!(matches!(control(web).await.payload, Op::Error { .. }));
    send(
        web,
        nid,
        "meta",
        Op::PtySetMeta {
            session_id,
            title: Some("Renamed".into()),
            pinned: Some(true),
        },
    )
    .await;
    assert_eq!(control(web).await.payload, Op::Ack);
    assert!(matches!(control(web).await.payload,Op::PtySessionUpdated{session} if session.pinned));
    send(
        web,
        nid,
        "paste",
        Op::PtyPaste {
            session_id,
            text: "ok".into(),
        },
    )
    .await;
    assert_eq!(control(web).await.payload, Op::Ack);
    let (mut closed, mut done) = (false, false);
    while !closed || !done {
        match control(web).await.payload {
            Op::PtyClosed {
                session_id: s,
                exit_code,
            } if s == session_id => {
                assert_eq!(exit_code, Some(0));
                closed = true;
            }
            Op::AgentStateEvent { info } if info.agent_session_id == agent_session_id => {
                assert_eq!(info.state, AgentRunState::Done);
                done = true;
            }
            _ => (),
        }
    }
    send(web, nid, "native-catalog", Op::AgentNativeCatalog).await;
    let reply = control(web).await;
    assert_eq!(reply.id, "native-catalog");
    assert!(
        matches!(reply.payload, Op::AgentNativeCatalogState { agents } if agents.iter().any(|a| a.id == "codex" && a.available))
    );
}

async fn live_catalog(web: &mut Socket, nid: &str, paths: &ConfigPaths, cwd: &str) {
    use negiko_protocol::{AgentDefinition, RecipeDefinition};
    let agent = AgentDefinition {
        tui_command: Some("/bin/echo".into()),
        tui_args: vec!["TUI".into()],
        driver: Default::default(),
        id: "probe".into(),
        label: "Probe".into(),
        command: "/bin/true".into(),
        args: vec![],
        env: [("TEST_VAR".into(), "not-in-presence".into())].into(),
    };
    let recipe = RecipeDefinition {
        id: "echo".into(),
        label: "Echo".into(),
        command: "/bin/echo".into(),
        args: vec!["from-config".into()],
        run_in_pty: false,
    };
    for (edit, has_agent, has_recipe) in [
        (
            Op::LocalAgentUpsert {
                agent: agent.clone(),
            },
            true,
            false,
        ),
        (
            Op::LocalRecipeUpsert {
                recipe: recipe.clone(),
            },
            true,
            true,
        ),
        (
            Op::LocalAgentRemove {
                agent_id: agent.id.clone(),
            },
            false,
            true,
        ),
        (
            Op::LocalRecipeRemove {
                recipe_id: recipe.id.clone(),
            },
            false,
            false,
        ),
    ] {
        send(web, nid, "edit", edit).await;
        let reply = control(web).await;
        assert_eq!(reply.id, "edit");
        assert_eq!(reply.target_node_id.as_deref(), Some(nid));
        let Op::LocalConfigState {
            agents, recipes, ..
        } = &reply.payload
        else {
            panic!("{reply:?}")
        };
        assert_eq!(agents.contains(&agent), has_agent);
        assert_eq!(recipes.contains(&recipe), has_recipe);
        let Op::NodePresence { nodes } = control(web).await.payload else {
            panic!("missing presence")
        };
        assert_eq!(nodes[0].node_id, nid);
        assert_eq!(nodes[0].agents.contains(&agent.id), has_agent);
        assert_eq!(nodes[0].recipes.contains(&recipe.id), has_recipe);
        let disk = paths.load().unwrap();
        assert_eq!(disk.acp_agents.contains_key("probe"), has_agent);
        assert_eq!(disk.recipes.contains(&recipe), has_recipe);
        if has_agent {
            assert_eq!(disk.acp_agents["probe"].env, agent.env);
            assert_eq!(disk.acp_agents["probe"].tui_command, agent.tui_command);
            assert_eq!(disk.acp_agents["probe"].tui_args, agent.tui_args);
        }
        send(web, nid, "get", Op::LocalConfigGet).await;
        assert_eq!(control(web).await.payload, reply.payload);
        if has_agent && has_recipe {
            send(
                web,
                nid,
                "run",
                Op::LocalRunRecipe {
                    recipe_id: "echo".into(),
                    cwd: cwd.into(),
                },
            )
            .await;
            assert!(matches!(
                control(web).await.payload,
                Op::LocalRecipeStarted { .. }
            ));
            assert!(
                matches!(control(web).await.payload,Op::LocalRecipeFinished{output,..} if output.trim()=="from-config")
            );
        }
    }
}

#[tokio::test]
async fn studio_sessions_rest_crud_and_tenant_isolation() {
    use negiko_protocol::{
        AgentDriver, SavedDiff, SavedStudioTurn, StudioKind, StudioSessionRecord,
    };
    let dir = tempfile::tempdir().unwrap();
    let (addr, hub) = start_hub_server(HubConfig {
        bind_addr: "127.0.0.1:0".parse().unwrap(),
        dev_master_key: Some([42; 32]),
        database_url: format!("sqlite://{}?mode=rwc", dir.path().join("hub.db").display()),
        ..Default::default()
    })
    .await
    .unwrap();
    let base = format!("http://{addr}/api/v1");
    let client = reqwest::Client::new();

    let mut tokens = Vec::new();
    for user in ["alice", "bob"] {
        let resp: Value = client
            .post(format!("{base}/auth/register"))
            .json(&json!({"username": user, "password": "integration-only-password"}))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        tokens.push(resp["token"].as_str().unwrap().to_owned());
    }
    let (alice, bob) = (&tokens[0], &tokens[1]);

    let make_record = |id: &str, title: &str, text: &str, updated_at_ms: i64| StudioSessionRecord {
        id: id.into(),
        node_id: "node-1".into(),
        ssh_host_id: None,
        cwd: "/work".into(),
        worktree_path: None,
        agent_or_program: "pi".into(),
        kind: StudioKind::Acp,
        driver: Some(AgentDriver::PiRpc),
        external_session_id: Some("/tmp/s.jsonl".into()),
        parent_id: None,
        recipe_id: None,
        title: title.into(),
        renamed: false,
        created_at_ms: 100,
        updated_at_ms,
        closed_reason: None,
        turns: vec![SavedStudioTurn {
            prompt: "hello".into(),
            text: text.into(),
            diffs: vec![SavedDiff {
                call_id: "c1".into(),
                path: "a.rs".into(),
                unified_diff: "+ok\n".into(),
            }],
            ..Default::default()
        }],
    };

    // Alice creates session "shared-id"
    let alice_rec = make_record("shared-id", "Alice Session", "alice-secret", 200);
    let saved: StudioSessionRecord = client
        .post(format!("{base}/studio/sessions"))
        .bearer_auth(alice)
        .json(&alice_rec)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(saved.id, "shared-id");
    assert!(saved.turns.is_empty());

    // Bob cannot see, read, or delete Alice's session
    let bob_list: Vec<StudioSessionRecord> = client
        .get(format!("{base}/studio/sessions"))
        .bearer_auth(bob)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(bob_list.is_empty());
    assert_eq!(
        client
            .get(format!("{base}/studio/sessions/shared-id"))
            .bearer_auth(bob)
            .send()
            .await
            .unwrap()
            .status(),
        reqwest::StatusCode::NOT_FOUND
    );
    assert_eq!(
        client
            .delete(format!("{base}/studio/sessions/shared-id"))
            .bearer_auth(bob)
            .send()
            .await
            .unwrap()
            .status(),
        reqwest::StatusCode::NOT_FOUND
    );

    // Bob can create his own independent record with the same ID without clobbering Alice
    let bob_rec = make_record("shared-id", "Bob Session", "bob-text", 300);
    client
        .post(format!("{base}/studio/sessions"))
        .bearer_auth(bob)
        .json(&bob_rec)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();

    // Alice's list returns summary without turns; Alice's GET returns her untouched full turns
    let alice_list: Vec<StudioSessionRecord> = client
        .get(format!("{base}/studio/sessions"))
        .bearer_auth(alice)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(alice_list.len(), 1);
    assert_eq!(alice_list[0].title, "Alice Session");
    assert!(alice_list[0].turns.is_empty());

    let alice_full: StudioSessionRecord = client
        .get(format!("{base}/studio/sessions/shared-id"))
        .bearer_auth(alice)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(alice_full, alice_rec);

    // Delete Alice's session leaves Bob's intact
    assert_eq!(
        client
            .delete(format!("{base}/studio/sessions/shared-id"))
            .bearer_auth(alice)
            .send()
            .await
            .unwrap()
            .status(),
        reqwest::StatusCode::NO_CONTENT
    );
    let bob_full: StudioSessionRecord = client
        .get(format!("{base}/studio/sessions/shared-id"))
        .bearer_auth(bob)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bob_full, bob_rec);

    hub.shutdown().await.unwrap();
}

#[tokio::test]
async fn hub_subagent_relay_web_ssrf_and_account_usage_telemetry() {
    use negiko_protocol::{AccountUsage, AgentDefinition, AgentDriver};
    use std::process::Command;

    // Build acp_full_probe from negiko-node examples for live Hub -> Node subagent relay test
    let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("negiko-node");
    let built = Command::new(env!("CARGO"))
        .current_dir(&manifest_dir)
        .args([
            "build",
            "--offline",
            "--example",
            "acp_full_probe",
            "--message-format=json",
        ])
        .output()
        .unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    let acp_exe = String::from_utf8(built.stdout)
        .unwrap()
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .find_map(|v| v["executable"].as_str().map(str::to_owned))
        .unwrap();

    let dir = tempfile::tempdir().unwrap();
    let workspace = dir.path().join("project");
    fs::create_dir(&workspace).unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .current_dir(&workspace)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    git(&["init", "-b", "main"]);
    fs::write(workspace.join("base.txt"), "base\n").unwrap();
    git(&["add", "base.txt"]);
    git(&[
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-m",
        "init",
    ]);
    let cwd = workspace.to_string_lossy().into_owned();

    let (addr, hub) = start_hub_server(HubConfig {
        bind_addr: "127.0.0.1:0".parse().unwrap(),
        dev_master_key: Some([77; 32]),
        database_url: format!("sqlite://{}?mode=rwc", dir.path().join("hub.db").display()),
        ..Default::default()
    })
    .await
    .unwrap();
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    // Register admin user
    let account: Value = client
        .post(format!("{base}/api/v1/auth/register"))
        .json(&json!({"username":"lead","password":"integration-only-password"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let token = account["token"].as_str().unwrap().to_owned();
    let uid = account["user"]["id"].as_str().unwrap().to_owned();

    // 1. Hub SSRF guard rejects loopback and cloud metadata URLs with 403
    for blocked in [
        "http://127.0.0.1:80/",
        "http://169.254.169.254/latest/meta-data/",
    ] {
        let status = client
            .post(format!("{base}/api/v1/web/fetch"))
            .bearer_auth(&token)
            .json(&json!({ "url": blocked }))
            .send()
            .await
            .unwrap()
            .status();
        assert_eq!(
            status,
            reqwest::StatusCode::FORBIDDEN,
            "expected 403 for {blocked}"
        );
    }

    // 2. Account usage telemetry before pairing & quota
    let usage0: AccountUsage = client
        .get(format!("{base}/api/v1/account/usage"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(usage0.daily_used_tokens, 0);
    assert_eq!(usage0.daily_token_quota, None);
    assert_eq!(usage0.remaining_percent, None);
    assert_eq!(usage0.online_nodes, 0);

    // Set daily quota via admin endpoint
    client
        .patch(format!("{base}/api/v1/admin/users/{uid}/quota"))
        .bearer_auth(&token)
        .json(&json!({ "daily_token_quota": 1000 }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();

    // Pair & connect a live Node
    let issued: Value = client
        .post(format!("{base}/api/v1/nodes/pair/create"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().join("cfg"))).unwrap();
    let creds = paths
        .claim_pairing_code(
            &base,
            issued["code"].as_str().unwrap(),
            "worker-node",
            std::env::consts::OS,
        )
        .await
        .unwrap();
    let nid = creds.node_id.clone();

    let (mut web, _) = connect_async(format!("ws://{addr}/api/v1/ws?token={token}"))
        .await
        .unwrap();
    presence(&mut web, &nid, false).await;

    let node = NodeHandle::new(NodeConfig {
        node_name: "worker-node".into(),
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![workspace.clone()],
        ..paths.load_or_init().unwrap()
    })
    .unwrap();
    let bridge = node.clone();
    let task = tokio::spawn(async move { bridge.connect_hub(creds).await });
    presence(&mut web, &nid, true).await;

    send(&mut web, &nid, "doctor", Op::ComputerDoctor).await;
    let doctor = control(&mut web).await;
    assert_eq!(doctor.target_node_id.as_deref(), Some(nid.as_str()));
    assert!(matches!(doctor.payload,Op::ComputerOutput{output,..} if output.doctor.is_some()));

    // Even a FullTrust Hub client cannot enable a private-network browser.
    send(
        &mut web,
        &nid,
        "browser",
        Op::BrowserOpen {
            url: base.clone(),
            headless: true,
            allow_private_network: true,
        },
    )
    .await;
    let reply = control(&mut web).await;
    assert_eq!(reply.target_node_id.as_deref(), Some(nid.as_str()));
    assert!(matches!(reply.payload,Op::Error{message,..} if message.contains("public only")));

    // Verify account usage now reflects quota=1000, remaining=100%, online_nodes=1
    let usage1: AccountUsage = client
        .get(format!("{base}/api/v1/account/usage"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(usage1.daily_used_tokens, 0);
    assert_eq!(usage1.daily_token_quota, Some(1000));
    assert_eq!(usage1.remaining_percent, Some(100.0));
    assert_eq!(usage1.online_nodes, 1);

    // 3. Relay SubagentSpawn -> SubagentSpawned -> AcpEvent -> SubagentCompleted through Hub!
    let agent = AgentDefinition {
        tui_command: None,
        tui_args: vec![],
        driver: AgentDriver::Acp,
        id: "hub-subagent".into(),
        label: "Hub Subagent".into(),
        command: acp_exe,
        args: vec![],
        env: Default::default(),
    };
    send(&mut web, &nid, "upsert", Op::LocalAgentUpsert { agent }).await;
    assert!(matches!(
        control(&mut web).await.payload,
        Op::LocalConfigState { .. }
    ));
    assert!(matches!(
        control(&mut web).await.payload,
        Op::NodePresence { .. }
    ));

    send(
        &mut web,
        &nid,
        "sub1",
        Op::SubagentSpawn {
            parent_session_id: Some("root-pane".into()),
            agent: "hub-subagent".into(),
            cwd: cwd.clone(),
            prompt: "subagent_edit".into(),
            isolate_worktree: true,
            worktree_name: Some("hub-wt".into()),
        },
    )
    .await;

    let Message::Text(raw) = incoming(&mut web).await else {
        panic!()
    };
    let watermark = serde_json::from_str::<serde_json::Value>(&raw).unwrap()["seq"]
        .as_u64()
        .unwrap();
    let spawned_frame: ControlFrame = serde_json::from_str(&raw).unwrap();
    assert_eq!(spawned_frame.target_node_id.as_deref(), Some(nid.as_str()));
    let Op::SubagentSpawned {
        child_session_id,
        branch,
        ..
    } = spawned_frame.payload
    else {
        panic!("expected SubagentSpawned, got {spawned_frame:?}")
    };
    assert_eq!(branch.as_deref(), Some("negiko/hub-wt"));

    let mut saw_acp_event = false;
    let report = timeout(Duration::from_secs(15), async {
        loop {
            let f = control(&mut web).await;
            match f.payload {
                Op::AcpEvent { session_id, .. } if session_id == child_session_id => {
                    saw_acp_event = true;
                }
                Op::SubagentCompleted { report } => break report,
                other => panic!("unexpected relayed op: {other:?}"),
            }
        }
    })
    .await
    .expect("timed out waiting for SubagentCompleted over Hub");

    assert!(
        saw_acp_event,
        "live AcpEvents for child subagent must be relayed"
    );
    assert_eq!(report.child_session_id, child_session_id);
    assert_eq!(report.parent_session_id.as_deref(), Some("root-pane"));
    assert_eq!(report.status, "end_turn");
    assert_eq!(report.summary_text, "subagent done");
    let (mut resumed, _) = connect_async(format!(
        "ws://{addr}/api/v1/ws?token={token}&resume_seq={watermark}"
    ))
    .await
    .unwrap();
    presence(&mut resumed, &nid, true).await;
    let mut last = watermark;
    loop {
        let Message::Text(raw) = incoming(&mut resumed).await else {
            panic!()
        };
        let seq = serde_json::from_str::<serde_json::Value>(&raw).unwrap()["seq"]
            .as_u64()
            .unwrap();
        assert_eq!(seq, last + 1);
        last = seq;
        if let Op::SubagentCompleted { report: copy } =
            serde_json::from_str::<ControlFrame>(&raw).unwrap().payload
        {
            assert_eq!(copy, report);
            break;
        }
    }
    resumed.close(None).await.unwrap();
    assert!(
        report
            .changed_files
            .contains(&"subagent_out.txt".to_owned())
    );

    task.abort();
    let _ = task.await;
    web.close(None).await.unwrap();
    drop(node);
    hub.shutdown().await.unwrap();
}
