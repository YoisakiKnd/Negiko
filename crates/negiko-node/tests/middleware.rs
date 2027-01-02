use futures_util::{SinkExt, StreamExt};
use negiko_node::{
    NodeHandle, Origin, Packet,
    config::{ConfigPaths, NodeConfig},
    local_ops::LocalConfirmation,
};
use negiko_protocol::{ControlOp as Op, UnifiedEvent as Event, *};
use negiko_term::{Color, ScreenSnapshot};
use std::{
    fs,
    path::Path,
    process::Command,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tempfile::{TempDir, tempdir};
use tokio::{
    net::{TcpListener, TcpStream},
    time::timeout,
};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};
use uuid::Uuid;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
fn config(dir: &TempDir) -> NodeConfig {
    NodeConfig {
        allowed_roots: vec![dir.path().into()],
        ..NodeConfig::default()
    }
}
fn root(dir: &TempDir) -> String {
    dir.path().to_str().unwrap().into()
}
fn git(dir: &TempDir, args: &[&str]) {
    let result = Command::new("git")
        .current_dir(dir.path())
        .args(args)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}
fn repo() -> TempDir {
    let dir = tempdir().unwrap();
    git(&dir, &["init", "-b", "main"]);
    fs::write(dir.path().join("file.txt"), "before\n").unwrap();
    git(&dir, &["add", "file.txt"]);
    git(
        &dir,
        &[
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.org",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-m",
            "base",
        ],
    );
    dir
}
async fn serve(node: NodeHandle) -> (String, Socket) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/ws", listener.local_addr().unwrap());
    tokio::spawn(async move { node.serve(listener).await.unwrap() });
    let client = connect_async(&url).await.unwrap().0;
    (url, client)
}
fn frame(payload: Op) -> ControlFrame {
    ControlFrame {
        id: Uuid::new_v4().to_string(),
        target_node_id: None,
        payload,
    }
}
fn wire(payload: Op) -> Message {
    Message::Text(serde_json::to_string(&frame(payload)).unwrap().into())
}
async fn send(ws: &mut Socket, op: Op) {
    ws.send(wire(op)).await.unwrap();
}
async fn recv(ws: &mut Socket) -> Message {
    timeout(Duration::from_secs(10), ws.next())
        .await
        .expect("WS timeout")
        .unwrap()
        .unwrap()
}
async fn op(ws: &mut Socket) -> Op {
    loop {
        if let Message::Text(msg) = recv(ws).await {
            return serde_json::from_str::<ControlFrame>(&msg).unwrap().payload;
        }
    }
}
async fn execute(ws: &mut Socket, payload: Op) -> Op {
    send(ws, payload).await;
    op(ws).await
}

#[tokio::test]
async fn acp_subprocess_diff_dual_approval_and_session_grants() {
    let dir = repo();
    let cfg = config(&dir);
    // A targeted cargo test may not have built examples. Build the actual SDK
    // peer outside the node's workspace, then spawn its executable directly.
    let built = Command::new(env!("CARGO"))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([
            "build",
            "--offline",
            "--example",
            "acp_probe",
            "--message-format=json",
        ])
        .output()
        .unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    let exe = String::from_utf8(built.stdout)
        .unwrap()
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .find_map(|v| v["executable"].as_str().map(str::to_owned))
        .unwrap();
    let node = NodeHandle::new(cfg).unwrap();
    let (url, mut ws) = serve(node.clone()).await;
    let agent = AgentDefinition {
        tui_command: None,
        tui_args: vec![],
        driver: Default::default(),
        id: "probe".into(),
        label: "probe".into(),
        command: exe,
        args: vec![],
        env: [("NEGIKO_PROBE_MESSAGE".into(), "from live config".into())].into(),
    };
    assert!(matches!(
        execute(&mut ws, Op::LocalAgentUpsert { agent }).await,
        Op::LocalConfigState { .. }
    ));
    assert!(matches!(op(&mut ws).await, Op::NodePresence { .. }));
    let mut observer = connect_async(url).await.unwrap().0;
    let reply = execute(
        &mut ws,
        Op::AcpSpawn {
            resume_session: None,
            agent: "probe".into(),
            cwd: root(&dir),
            ssh_host_id: None,
        },
    )
    .await;
    let Op::AcpSpawned { session_id, .. } = reply else {
        panic!("{reply:?}")
    };
    assert!(matches!(
        op(&mut ws).await,
        Op::AcpEvent {
            event: Event::SessionState { .. },
            ..
        }
    ));
    for round in 0..2 {
        let prompt = Op::AcpPrompt {
            delivery: Default::default(),
            session_id,
            blocks: vec![ContentBlock::Text {
                text: "edit".into(),
            }],
        };
        assert_eq!(execute(&mut ws, prompt).await, Op::Ack);
        let mut seen = vec![];
        let mut requests = 0;
        let mut resolved = 0;
        loop {
            let update = op(&mut ws).await;
            let Op::AcpEvent {
                session_id: s,
                event,
            } = update
            else {
                panic!("{update:?}")
            };
            assert_eq!(session_id, s);
            match event {
                Event::TurnStarted { .. } => seen.push("start"),
                Event::ThinkingDelta { text, .. } => {
                    assert_eq!(text, "planning");
                    seen.push("thought");
                }
                Event::TextDelta { text } => {
                    assert_eq!(text, "from live config");
                    seen.push("text");
                }
                Event::ToolCallStarted { call_id, .. } => {
                    assert_eq!(call_id, "edit-1");
                    seen.push("tool");
                }
                Event::ToolCallStatus {
                    status: ToolStatus::Running,
                    ..
                } => seen.push("running"),
                Event::ToolCallStatus {
                    status: ToolStatus::Completed,
                    ..
                } => seen.push("completed"),
                Event::DiffGenerated {
                    unified_diff,
                    path,
                    call_id,
                } => {
                    assert_eq!(call_id, "edit-1");
                    assert!(unified_diff.contains("@@") && unified_diff.contains("+edited"));
                    assert!(path.ends_with("file.txt"));
                    seen.push("diff");
                }
                Event::PermissionRequired {
                    request_id,
                    options,
                    ..
                } => {
                    assert_eq!(round, 0, "session grant not honored");
                    assert_eq!(
                        fs::read_to_string(dir.path().join("file.txt")).unwrap(),
                        "before\n"
                    );
                    let chosen = options
                        .iter()
                        .find(|o| o.kind == PermissionKind::AllowSession)
                        .unwrap()
                        .id
                        .clone();
                    let decision = Op::AcpDecide {
                        session_id,
                        request_id,
                        chosen_option_id: chosen,
                    };
                    if requests == 0 {
                        send(&mut observer, decision.clone()).await;
                    } else {
                        assert!(seen.contains(&"diff"));
                        let Packet::Control(f) =
                            node.request(Origin::Hub, frame(decision.clone())).await
                        else {
                            panic!()
                        };
                        assert_eq!(f.payload, Op::Ack);
                    }
                    requests += 1;
                }
                Event::PermissionResolved {
                    request_id,
                    chosen_option_id,
                    decided_by,
                } => {
                    assert_eq!(decided_by, if resolved == 0 { "local" } else { "hub" });
                    let duplicate = Op::AcpDecide {
                        session_id,
                        request_id,
                        chosen_option_id,
                    };
                    assert!(
                        matches!(node.request(Origin::Local,frame(duplicate)).await,Packet::Control(f) if matches!(f.payload,Op::Error{..}))
                    );
                    resolved += 1;
                }
                Event::TurnCompleted { stop_reason, .. } => {
                    assert_eq!(stop_reason, "end_turn");
                    break;
                }
                Event::Error { message, .. } => panic!("{message}"),
                _ => {}
            }
        }
        assert_eq!(
            seen,
            [
                "start",
                "thought",
                "text",
                "tool",
                "running",
                "diff",
                "completed"
            ]
        );
        assert_eq!(requests, if round == 0 { 2 } else { 0 });
        assert_eq!(resolved, requests);
    }
    assert_eq!(
        fs::read_to_string(dir.path().join("file.txt")).unwrap(),
        "before\nedited\nedited\n"
    );

    // A new agent in the same cwd must not inherit either grant. Reject the
    // actual file write after allowing the agent's tool use, then cancel a
    // subsequent turn while the initial permission is pending.
    let Op::AcpSpawned { session_id, .. } = execute(
        &mut ws,
        Op::AcpSpawn {
            resume_session: None,
            agent: "probe".into(),
            cwd: root(&dir),
            ssh_host_id: None,
        },
    )
    .await
    else {
        panic!("second session not created")
    };
    assert!(matches!(
        op(&mut ws).await,
        Op::AcpEvent {
            event: Event::SessionState { .. },
            ..
        }
    ));
    for cancel in [false, true] {
        let prompt = Op::AcpPrompt {
            delivery: Default::default(),
            session_id,
            blocks: vec![ContentBlock::Text {
                text: "edit".into(),
            }],
        };
        assert_eq!(execute(&mut ws, prompt).await, Op::Ack);
        let mut decisions = 0;
        loop {
            let Op::AcpEvent { event, .. } = op(&mut ws).await else {
                panic!("missing ACP event")
            };
            match event {
                Event::PermissionRequired {
                    request_id,
                    options,
                    ..
                } => {
                    decisions += 1;
                    if cancel {
                        send(&mut observer, Op::AcpCancel { session_id }).await;
                    } else {
                        let kind = if decisions == 1 {
                            PermissionKind::AllowOnce
                        } else {
                            PermissionKind::Deny
                        };
                        let selected = options.into_iter().find(|o| o.kind == kind).unwrap();
                        send(
                            &mut observer,
                            Op::AcpDecide {
                                session_id,
                                request_id,
                                chosen_option_id: selected.id,
                            },
                        )
                        .await;
                    }
                }
                Event::Error { .. } if !cancel => break,
                Event::TurnCompleted { stop_reason, .. } if cancel => {
                    assert_eq!(stop_reason, "cancelled");
                    break;
                }
                Event::Error { .. } | Event::TurnCompleted { .. } => {
                    panic!("unexpected termination")
                }
                _ => {}
            }
        }
        assert_eq!(decisions, if cancel { 1 } else { 2 });
        assert_eq!(
            fs::read_to_string(dir.path().join("file.txt")).unwrap(),
            "before\nedited\nedited\n"
        );
    }
    assert_eq!(execute(&mut ws, Op::AcpClose { session_id }).await, Op::Ack);
    assert!(matches!(op(&mut ws).await,Op::AcpClosed{session_id:s,..} if s==session_id));
    assert!(matches!(
        execute(&mut ws, Op::AcpCancel { session_id }).await,
        Op::Error { .. }
    ));
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[tokio::test]
async fn workspace_exec_can_be_cancelled_on_the_same_socket() {
    if cfg!(target_os = "linux") && !Path::new("/usr/bin/bwrap").exists() {
        return;
    }
    let dir = tempdir().unwrap();
    let (_, mut ws) = serve(NodeHandle::new(config(&dir)).unwrap()).await;
    let f = frame(Op::LocalExec {
        workspace: dir
            .path()
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        command: "echo started > marker; sleep 20".into(),
        timeout_ms: None,
    });
    ws.send(Message::Text(serde_json::to_string(&f).unwrap().into()))
        .await
        .unwrap();
    timeout(Duration::from_secs(4), async {
        while !dir.path().join("marker").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    send(&mut ws, Op::LocalExecCancel { request_id: f.id }).await;
    assert_eq!(op(&mut ws).await, Op::Ack);
    assert!(matches!(op(&mut ws).await,Op::Error{message,..} if message.contains("Cancelled")));
}

#[cfg(unix)]
fn shell(dir: &TempDir) -> Op {
    Op::PtyOpen {
        shell_integration: None,
        cwd: root(dir),
        program: Some("/bin/sh".into()),
        args: vec![],
        rows: 10,
        cols: 60,
        ssh_host_id: None,
        env: Default::default(),
    }
}
#[cfg(unix)]
async fn stdin(ws: &mut Socket, session_id: Uuid, payload: &[u8]) {
    let raw = BinaryFrame {
        kind: FrameKind::PtyStdin,
        session_id,
        payload,
    }
    .encode();
    ws.send(Message::Binary(raw.into())).await.unwrap();
}
#[cfg(unix)]
#[tokio::test]
async fn shell_disconnect_resize_snapshot_and_exit() {
    let dir = tempdir().unwrap();
    let (url, mut ws) = serve(NodeHandle::new(config(&dir)).unwrap()).await;
    let Op::PtyOpened { session_id } = execute(&mut ws, shell(&dir)).await else {
        panic!()
    };
    assert_eq!(
        execute(
            &mut ws,
            Op::PtyResize {
                session_id,
                rows: 15,
                cols: 90
            }
        )
        .await,
        Op::Ack
    );
    stdin(
        &mut ws,
        session_id,
        b"printf '\\033[2J\\033[H\\033[1;31mRED\\033[0m %s %s\\n' \"$TERM\" \"$COLORTERM\"\n",
    )
    .await;
    let mut raw = vec![];
    while !String::from_utf8_lossy(&raw).contains("xterm-256color truecolor") {
        let Message::Binary(bytes) = recv(&mut ws).await else {
            panic!()
        };
        let f = BinaryFrame::decode(&bytes).unwrap();
        assert_eq!(f.kind, FrameKind::PtyStdout);
        assert_eq!(f.session_id, session_id);
        raw.extend_from_slice(f.payload);
    }
    ws.close(None).await.unwrap();
    let mut ws = connect_async(url).await.unwrap().0;
    send(&mut ws, Op::PtySnapshotRequest { session_id }).await;
    let snapshot = loop {
        let Message::Binary(bytes) = recv(&mut ws).await else {
            panic!()
        };
        let f = BinaryFrame::decode(&bytes).unwrap();
        if f.kind == FrameKind::ScreenSnapshot {
            assert_eq!(f.session_id, session_id);
            break ScreenSnapshot::decode(f.payload).unwrap();
        }
    };
    assert_eq!(snapshot.size(), (15, 90));
    assert_eq!(snapshot.extract_selection(0, 0, 0, 2), "RED");
    let cell = snapshot.cell(0, 0).unwrap();
    assert!(cell.bold());
    assert_eq!(cell.fgcolor(), Color::Idx(1));
    stdin(&mut ws, session_id, b"exit 7\n").await;
    assert_eq!(
        op(&mut ws).await,
        Op::PtyClosed {
            session_id,
            exit_code: Some(7)
        }
    );
}

#[cfg(unix)]
#[tokio::test]
async fn sandbox_git_and_local_only() {
    use std::os::unix::fs::symlink;
    let dir = repo();
    let outside = tempdir().unwrap();
    fs::write(dir.path().join("file.txt"), "猫test").unwrap();
    fs::write(dir.path().join("new name"), "test").unwrap();
    fs::write(outside.path().join("private"), "secret").unwrap();
    symlink(outside.path(), dir.path().join("escape")).unwrap();
    let mut cfg = config(&dir);
    cfg.security_mode = SecurityMode::LocalOnly;
    let node = NodeHandle::new(cfg).unwrap();
    let (_, mut ws) = serve(node.clone()).await;
    let list = Op::LocalFsTree { path: root(&dir) };
    assert!(
        matches!(node.request(Origin::Hub,frame(list.clone())).await,Packet::Control(f) if matches!(f.payload,Op::Error{..}))
    );
    assert!(
        node.input(Origin::Hub, &[])
            .await
            .unwrap_err()
            .to_string()
            .contains("local only")
    );
    let Op::LocalFsEntries { entries } = execute(&mut ws, list).await else {
        panic!()
    };
    assert!(entries.iter().all(|e| e.name != "escape"));
    let git_state = execute(&mut ws, Op::LocalGitStatus { cwd: root(&dir) }).await;
    let Op::LocalGitState {
        branch,
        changes,
        worktrees,
        ..
    } = git_state
    else {
        panic!("{git_state:?}")
    };
    assert_eq!(branch.as_deref(), Some("main"));
    assert_eq!(worktrees.len(), 1);
    assert!(
        changes
            .iter()
            .any(|c| c.path == "file.txt" && c.worktree_status == 'M')
    );
    assert!(
        changes
            .iter()
            .any(|c| c.path == "new name" && c.index_status == '?')
    );
    let escaped = format!("{}/escape", root(&dir));
    let traversal = format!(
        "{}/../{}",
        root(&dir),
        outside.path().file_name().unwrap().to_str().unwrap()
    );
    for path in [escaped, traversal] {
        for payload in [
            Op::LocalFsRead {
                path: format!("{path}/private"),
                max_bytes: None,
            },
            Op::LocalFsTree { path: path.clone() },
            Op::PtyOpen {
                shell_integration: None,
                cwd: path.clone(),
                program: None,
                args: vec![],
                rows: 20,
                cols: 80,
                ssh_host_id: None,
                env: Default::default(),
            },
        ] {
            assert!(matches!(execute(&mut ws, payload).await, Op::Error { .. }));
        }
    }
    let read = Op::LocalFsRead {
        path: format!("{}/file.txt", root(&dir)),
        max_bytes: Some(4),
    };
    assert_eq!(
        execute(&mut ws, read).await,
        Op::LocalFsContent {
            content: "猫t".into(),
            truncated: true
        }
    );
}

struct Confirmation(AtomicBool);
#[async_trait::async_trait]
impl LocalConfirmation for Confirmation {
    async fn confirm(&self, program: &str, _: &Path) -> bool {
        assert_eq!(program, "/bin/true");
        self.0.store(true, Ordering::SeqCst);
        false
    }
}
#[cfg(unix)]
#[tokio::test]
async fn config_confirmation_and_both_recipe_modes() {
    let dir = tempdir().unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().to_path_buf())).unwrap();
    let cfg = format!(
        r#"node_name="test"
allowed_roots=[{:?}]
[hub]
url="https://example.org"
[acp_agents.codex]
label="override"
command="codex"
[[recipes]]
id="log"
label="Log"
command="/bin/sh"
args=["-c","echo hello; echo errors >&2; exit 4"]
run_in_pty=false
[[recipes]]
id="terminal"
label="Terminal"
command="/bin/sh"
args=["-c","echo from-pty"]
run_in_pty=true
"#,
        root(&dir)
    );
    fs::write(&paths.node_file, cfg).unwrap();
    let cfg = paths.load().unwrap();
    assert_eq!(cfg.acp_agents.len(), 6);
    assert_eq!(cfg.acp_agents["pi"].driver, AgentDriver::PiRpc);
    assert_eq!(cfg.acp_agents["pi"].args, ["--mode", "rpc"]);
    assert_eq!(cfg.acp_agents["agy"].driver, AgentDriver::Acp);
    assert_eq!(cfg.acp_agents["agy"].command, "agy");
    assert_eq!(cfg.acp_agents["agy"].args, ["acp"]);
    assert_eq!(cfg.acp_agents["codex"].label, "override");
    let gate = Arc::new(Confirmation(AtomicBool::new(false)));
    let (_, mut ws) = serve(NodeHandle::with_confirmation(cfg, gate.clone()).unwrap()).await;
    let launch = Op::LocalOpenApp {
        app: "/bin/true".into(),
        target: root(&dir),
        line: None,
        column: None,
    };
    assert!(matches!(execute(&mut ws, launch).await, Op::Error { .. }));
    assert!(gate.0.load(Ordering::SeqCst));
    for recipe_id in ["log", "terminal"] {
        let result = execute(
            &mut ws,
            Op::LocalRunRecipe {
                recipe_id: recipe_id.into(),
                cwd: root(&dir),
            },
        )
        .await;
        let Op::LocalRecipeStarted {
            run_id,
            pty_session_id,
        } = result
        else {
            panic!("{result:?}")
        };
        if let Some(session_id) = pty_session_id {
            assert_eq!(recipe_id, "terminal");
            let Message::Binary(bytes) = recv(&mut ws).await else {
                panic!()
            };
            let f = BinaryFrame::decode(&bytes).unwrap();
            assert_eq!(f.session_id, session_id);
            assert!(String::from_utf8_lossy(f.payload).contains("from-pty"));
            assert_eq!(
                op(&mut ws).await,
                Op::PtyClosed {
                    session_id,
                    exit_code: Some(0)
                }
            );
        }
        let Op::LocalRecipeFinished {
            run_id: finished,
            exit_code,
            output,
        } = op(&mut ws).await
        else {
            panic!()
        };
        assert_eq!(run_id, finished);
        if recipe_id == "log" {
            assert_eq!(exit_code, Some(4));
            assert_eq!(output, "hello\nerrors\n");
        }
    }
}

#[tokio::test]
async fn loopback_rejects_foreign_origins_wrong_paths_and_rebound_hosts() {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let dir = tempdir().unwrap();
    let (url, _client) = serve(NodeHandle::new(config(&dir)).unwrap()).await;
    assert!(connect_async(url.replace("/ws", "/wrong")).await.is_err());
    for (key, value) in [
        ("origin", "https://foreign.invalid"),
        ("host", "foreign.invalid"),
    ] {
        let mut request = url.as_str().into_client_request().unwrap();
        request.headers_mut().insert(key, value.parse().unwrap());
        assert!(connect_async(request).await.is_err());
    }
}

#[tokio::test]
async fn git_rename_and_multiple_worktrees_are_not_split_on_spaces() {
    let dir = repo();
    let extra = tempdir().unwrap();
    let worktree = extra.path().join("second tree");
    git(
        &dir,
        &["worktree", "add", "--detach", worktree.to_str().unwrap()],
    );
    git(&dir, &["mv", "file.txt", "renamed text"]);
    let (_, mut ws) = serve(NodeHandle::new(config(&dir)).unwrap()).await;
    let Op::LocalGitState {
        changes, worktrees, ..
    } = execute(&mut ws, Op::LocalGitStatus { cwd: root(&dir) }).await
    else {
        panic!()
    };
    assert_eq!(changes[0].original_path.as_deref(), Some("file.txt"));
    assert_eq!(changes[0].path, "renamed text");
    assert_eq!(worktrees.len(), 2);
    assert!(worktrees.iter().any(|path| path.ends_with("second tree")));
}

#[tokio::test]
async fn config_edits_gate_hub_mutations_and_rollback_failed_persistence() {
    struct Gate(AtomicBool);
    #[async_trait::async_trait]
    impl LocalConfirmation for Gate {
        async fn confirm(&self, description: &str, path: &Path) -> bool {
            assert!(description.contains("codex"));
            assert!(path.ends_with("custom.toml"));
            self.0.store(true, Ordering::SeqCst);
            false
        }
    }
    let dir = tempdir().unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().join("custom.toml"))).unwrap();
    fs::write(
        &paths.node_file,
        "# preserve this
node_name='custom'
[hub]
enabled=false
",
    )
    .unwrap();
    let gate = Arc::new(Gate(AtomicBool::new(false)));
    let node = NodeHandle::with_confirmation(paths.load().unwrap(), gate.clone()).unwrap();
    let remove = Op::LocalAgentRemove {
        agent_id: "codex".into(),
    };
    assert!(
        matches!(node.request(Origin::Hub,frame(remove.clone())).await,Packet::Control(f) if matches!(f.payload,Op::Error{..}))
    );
    assert!(gate.0.swap(false, Ordering::SeqCst));
    assert!(paths.load().unwrap().acp_agents.contains_key("codex"));
    assert!(
        matches!(node.request(Origin::Local,frame(remove)).await,Packet::Control(f) if matches!(f.payload,Op::LocalConfigState{..}))
    );
    assert!(!gate.0.load(Ordering::SeqCst));
    let saved = paths.load().unwrap();
    assert!(!saved.acp_agents.contains_key("codex"));
    assert!(!saved.hub.enabled);
    assert_eq!(saved.node_name, "custom");
    assert!(
        fs::read_to_string(&paths.node_file)
            .unwrap()
            .contains("# preserve this")
    );
    let before = node.summary("local".into());
    fs::remove_file(&paths.node_file).unwrap();
    fs::create_dir(&paths.node_file).unwrap();
    assert!(
        matches!(node.request(Origin::Local,frame(Op::LocalAgentRemove{agent_id:"gemini".into()})).await,Packet::Control(f) if matches!(f.payload,Op::Error{..}))
    );
    assert_eq!(node.summary("local".into()), before);
}

fn build_example(name: &str) -> String {
    let built = Command::new(env!("CARGO"))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([
            "build",
            "--offline",
            "--example",
            name,
            "--message-format=json",
        ])
        .output()
        .unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    String::from_utf8(built.stdout)
        .unwrap()
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .find_map(|v| v["executable"].as_str().map(str::to_owned))
        .unwrap()
}

#[cfg(unix)]
#[tokio::test]
async fn acp_095_terminal_modes_config_commands_plan_and_load_session() {
    let dir = repo();
    let exe = build_example("acp_full_probe");
    let node = NodeHandle::new(config(&dir)).unwrap();
    let (_, mut ws) = serve(node).await;
    let agent = AgentDefinition {
        tui_command: None,
        tui_args: vec![],
        driver: AgentDriver::Acp,
        id: "acp-full".into(),
        label: "ACP Full".into(),
        command: exe,
        args: vec![],
        env: Default::default(),
    };
    assert!(matches!(
        execute(&mut ws, Op::LocalAgentUpsert { agent }).await,
        Op::LocalConfigState { .. }
    ));
    assert!(matches!(op(&mut ws).await, Op::NodePresence { .. }));

    // 1. Spawn new session -> check external_session_id, modes, config_options
    let Op::AcpSpawned {
        session_id,
        driver,
        external_session_id,
    } = execute(
        &mut ws,
        Op::AcpSpawn {
            agent: "acp-full".into(),
            cwd: root(&dir),
            resume_session: None,
            ssh_host_id: None,
        },
    )
    .await
    else {
        panic!("expected AcpSpawned")
    };
    assert_eq!(driver, AgentDriver::Acp);
    assert_eq!(external_session_id.as_deref(), Some("acp-sess-1"));
    let Op::AcpEvent {
        event: Event::SessionState { state },
        ..
    } = op(&mut ws).await
    else {
        panic!("expected initial SessionState")
    };
    assert_eq!(state.current_mode.as_deref(), Some("code"));
    assert_eq!(state.available_modes.len(), 2);
    assert_eq!(state.current_model.as_deref(), Some("alpha-1"));
    assert_eq!(state.thinking_level.as_deref(), Some("low"));
    assert_eq!(state.config_options.len(), 2);

    // 2. Run capabilities turn: AvailableCommandsUpdate, Plan, terminal create/output/wait/kill/release + outside cwd rejection
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpPrompt {
                session_id,
                blocks: vec![ContentBlock::Text {
                    text: "capabilities".into()
                }],
                delivery: PromptDelivery::Immediate,
            }
        )
        .await,
        Op::Ack
    );
    let mut saw_commands = false;
    let mut saw_plan = false;
    let mut text = String::new();
    loop {
        let Op::AcpEvent { event, .. } = op(&mut ws).await else {
            panic!("expected AcpEvent")
        };
        match event {
            Event::SessionState { state } => {
                if state.slash_commands.iter().any(|c| c.name == "compact") {
                    saw_commands = true;
                }
            }
            Event::PlanUpdated { entries } => {
                assert_eq!(entries.len(), 2);
                assert_eq!(entries[0].content, "Inspect workspace");
                assert_eq!(entries[0].status, "completed");
                saw_plan = true;
            }
            Event::TextDelta { text: chunk } => text.push_str(&chunk),
            Event::TurnCompleted { stop_reason, .. } => {
                assert_eq!(stop_reason, "end_turn");
                break;
            }
            Event::Error { message, .. } => panic!("ACP error: {message}"),
            _ => {}
        }
    }
    assert!(saw_commands, "missing AvailableCommandsUpdate");
    assert!(saw_plan, "missing PlanUpdated");
    let summary: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(summary["exit"], 0);
    assert_eq!(summary["truncated"], true);
    assert!(summary["out"].as_str().unwrap().len() <= 10);
    assert!(summary["out"].as_str().unwrap().ends_with("ERR"));
    assert_eq!(summary["released_err"], true);
    assert!(summary["killed_signal"].is_string());
    assert!(summary["killed_out"].as_str().unwrap().contains("alive"));
    assert_eq!(summary["outside_rejected"], true);

    // 3. Test AcpSetMode, AcpSetModel, AcpSetThinking, AcpSetConfig, and AcpCompact (via advertised /compact)
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpSetMode {
                session_id,
                mode_id: "architect".into()
            }
        )
        .await,
        Op::Ack
    );
    // Probe emits CurrentModeUpdate notification and host also publishes after response
    loop {
        if let Op::AcpEvent {
            event: Event::SessionState { state },
            ..
        } = op(&mut ws).await
            && state.current_mode.as_deref() == Some("architect")
        {
            break;
        }
    }

    assert_eq!(
        execute(
            &mut ws,
            Op::AcpSetModel {
                session_id,
                model_id: "beta-2".into(),
                provider: None,
            }
        )
        .await,
        Op::Ack
    );
    loop {
        if let Op::AcpEvent {
            event: Event::SessionState { state },
            ..
        } = op(&mut ws).await
            && state.current_model.as_deref() == Some("beta-2")
        {
            break;
        }
    }

    assert_eq!(
        execute(
            &mut ws,
            Op::AcpSetConfig {
                session_id,
                option_id: "reasoning_effort".into(),
                value_id: "high".into(),
            }
        )
        .await,
        Op::Ack
    );
    loop {
        if let Op::AcpEvent {
            event: Event::SessionState { state },
            ..
        } = op(&mut ws).await
            && state.thinking_level.as_deref() == Some("high")
        {
            break;
        }
    }

    assert_eq!(
        execute(
            &mut ws,
            Op::AcpCompact {
                session_id,
                instructions: Some("keep diffs".into()),
            }
        )
        .await,
        Op::Ack
    );
    let mut compact_reply = String::new();
    loop {
        if let Op::AcpEvent { event, .. } = op(&mut ws).await {
            match event {
                Event::TextDelta { text } => compact_reply.push_str(&text),
                Event::TurnCompleted { .. } => break,
                Event::Error { message, .. } => panic!("{message}"),
                _ => {}
            }
        }
    }
    assert_eq!(compact_reply, "compacted:/compact keep diffs");

    assert_eq!(execute(&mut ws, Op::AcpClose { session_id }).await, Op::Ack);
    loop {
        if matches!(op(&mut ws).await, Op::AcpClosed { session_id: s, .. } if s == session_id) {
            break;
        }
    }

    // 4. Resume session via load_session
    let Op::AcpSpawned {
        session_id: resumed_sid,
        external_session_id: resumed_ext,
        ..
    } = execute(
        &mut ws,
        Op::AcpSpawn {
            agent: "acp-full".into(),
            cwd: root(&dir),
            resume_session: Some("acp-sess-1".into()),
            ssh_host_id: None,
        },
    )
    .await
    else {
        panic!("expected resumed AcpSpawned")
    };
    assert_eq!(resumed_ext.as_deref(), Some("acp-sess-1"));
    let Op::AcpEvent {
        event: Event::SessionState { state },
        ..
    } = op(&mut ws).await
    else {
        panic!("expected resumed SessionState")
    };
    assert_eq!(state.current_mode.as_deref(), Some("architect"));
    assert_eq!(state.current_model.as_deref(), Some("beta-2"));
    assert_eq!(state.thinking_level.as_deref(), Some("high"));

    assert_eq!(
        execute(
            &mut ws,
            Op::AcpPrompt {
                session_id: resumed_sid,
                blocks: vec![ContentBlock::Text {
                    text: "status".into()
                }],
                delivery: PromptDelivery::Immediate,
            }
        )
        .await,
        Op::Ack
    );
    let mut status_text = String::new();
    loop {
        if let Op::AcpEvent { event, .. } = op(&mut ws).await {
            match event {
                Event::TextDelta { text } => status_text.push_str(&text),
                Event::TurnCompleted { .. } => break,
                Event::Error { message, .. } => panic!("{message}"),
                _ => {}
            }
        }
    }
    let status: serde_json::Value = serde_json::from_str(&status_text).unwrap();
    assert_eq!(status["resumed"], "acp-sess-1");
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpClose {
                session_id: resumed_sid
            }
        )
        .await,
        Op::Ack
    );
}

#[cfg(unix)]
#[tokio::test]
async fn pi_rpc_host_streaming_controls_diffs_ui_compact_cancel_and_resume() {
    let dir = repo();
    let exe = build_example("pi_rpc_probe");
    let node = NodeHandle::new(config(&dir)).unwrap();
    let (url, mut ws) = serve(node).await;
    let agent = AgentDefinition {
        tui_command: None,
        tui_args: vec![],
        driver: AgentDriver::PiRpc,
        id: "pi-mock".into(),
        label: "Pi Mock".into(),
        command: exe,
        args: vec!["--mode".into(), "rpc".into()],
        env: Default::default(),
    };
    assert!(matches!(
        execute(&mut ws, Op::LocalAgentUpsert { agent }).await,
        Op::LocalConfigState { .. }
    ));
    assert!(matches!(op(&mut ws).await, Op::NodePresence { .. }));
    let mut observer = connect_async(url).await.unwrap().0;

    // 1. Spawn Pi RPC session and verify startup state discovery
    let Op::AcpSpawned {
        session_id,
        driver,
        external_session_id,
    } = execute(
        &mut ws,
        Op::AcpSpawn {
            agent: "pi-mock".into(),
            cwd: root(&dir),
            resume_session: None,
            ssh_host_id: None,
        },
    )
    .await
    else {
        panic!("expected Pi AcpSpawned")
    };
    assert_eq!(driver, AgentDriver::PiRpc);
    let saved_session_file = external_session_id.expect("missing pi sessionFile");
    assert!(saved_session_file.ends_with(".pi-session-1.jsonl"));

    let Op::AcpEvent {
        event: Event::SessionState { state },
        ..
    } = op(&mut ws).await
    else {
        panic!("expected initial Pi SessionState")
    };
    assert_eq!(state.driver, AgentDriver::PiRpc);
    assert_eq!(state.current_model.as_deref(), Some("claude-sonnet-4"));
    assert_eq!(state.current_provider.as_deref(), Some("anthropic"));
    assert_eq!(state.available_models.len(), 2);
    assert_eq!(state.thinking_level.as_deref(), Some("medium"));
    assert_eq!(
        state.available_thinking_levels,
        ["off", "minimal", "low", "medium", "high"]
    );
    assert_eq!(state.slash_commands.len(), 2);
    assert_eq!(state.context_tokens, Some(12_000));
    assert_eq!(state.context_window, Some(200_000));

    // 2. Switch model (which refreshes available thinking levels) and switch thinking level
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpSetModel {
                session_id,
                model_id: "gpt-5.4".into(),
                provider: None,
            }
        )
        .await,
        Op::Ack
    );
    let Op::AcpEvent {
        event: Event::SessionState { state },
        ..
    } = op(&mut ws).await
    else {
        panic!("expected SessionState after set_model")
    };
    assert_eq!(state.current_model.as_deref(), Some("gpt-5.4"));
    assert_eq!(state.current_provider.as_deref(), Some("openai"));
    assert!(state.available_thinking_levels.iter().any(|l| l == "xhigh"));

    assert_eq!(
        execute(
            &mut ws,
            Op::AcpSetThinking {
                session_id,
                level: "xhigh".into(),
            }
        )
        .await,
        Op::Ack
    );
    let Op::AcpEvent {
        event: Event::SessionState { state },
        ..
    } = op(&mut ws).await
    else {
        panic!("expected SessionState after set_thinking")
    };
    assert_eq!(state.thinking_level.as_deref(), Some("xhigh"));

    // 3. Prompt with text + image, U+2028/U+2029 preservation, live steer + follow_up,
    //    extension_ui confirm + select round-trips, write diff, usage & stats refresh
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpPrompt {
                session_id,
                blocks: vec![
                    ContentBlock::Text {
                        text: "full_run".into()
                    },
                    ContentBlock::Image {
                        mime_type: "image/png".into(),
                        data_base64: "iVBORw0KGgo=".into(),
                    },
                ],
                delivery: PromptDelivery::Immediate,
            }
        )
        .await,
        Op::Ack
    );

    let mut thinking = String::new();
    let mut text = String::new();
    let mut saw_diff = false;
    let mut saw_stats_refresh = false;
    let mut permissions_answered = 0;
    let mut sent_queue = false;
    let final_usage = loop {
        let Op::AcpEvent { event, .. } = op(&mut ws).await else {
            panic!("expected AcpEvent during Pi run")
        };
        match event {
            Event::ThinkingDelta { text: t, .. } => thinking.push_str(&t),
            Event::TextDelta { text: t } => text.push_str(&t),
            Event::PermissionRequired {
                request_id,
                options,
                ..
            } => {
                if !sent_queue {
                    sent_queue = true;
                    // Send live steer & follow_up while streaming!
                    send(
                        &mut observer,
                        Op::AcpPrompt {
                            session_id,
                            blocks: vec![ContentBlock::Text {
                                text: "adjust-now".into(),
                            }],
                            delivery: PromptDelivery::Steer,
                        },
                    )
                    .await;
                    send(
                        &mut observer,
                        Op::AcpPrompt {
                            session_id,
                            blocks: vec![ContentBlock::Text {
                                text: "check-after".into(),
                            }],
                            delivery: PromptDelivery::FollowUp,
                        },
                    )
                    .await;
                }
                let chosen = options
                    .iter()
                    .find(|o| o.kind == PermissionKind::AllowOnce)
                    .unwrap()
                    .id
                    .clone();
                send(
                    &mut observer,
                    Op::AcpDecide {
                        session_id,
                        request_id,
                        chosen_option_id: chosen,
                    },
                )
                .await;
                permissions_answered += 1;
            }
            Event::DiffGenerated {
                call_id,
                path,
                unified_diff,
            } => {
                assert_eq!(call_id, "call-write-1");
                assert!(path.ends_with("file.txt"));
                assert!(unified_diff.contains("+pi-edited"));
                saw_diff = true;
            }
            Event::SessionState { state } => {
                if state.context_tokens == Some(28_000) {
                    saw_stats_refresh = true;
                }
            }
            Event::TurnCompleted {
                usage, stop_reason, ..
            } => {
                assert_eq!(stop_reason, "end_turn");
                break usage;
            }
            Event::Error { message, .. } => panic!("Pi error: {message}"),
            _ => {}
        }
    };
    assert_eq!(thinking, "reasoning\u{2028}step\u{2029}1");
    assert!(text.contains("images=1\u{2028}resumed=None\u{2029}msgs=false"));
    assert!(text.contains("steer=Some(\"adjust-now\")"));
    assert!(text.contains("follow=Some(\"check-after\")"));
    assert!(text.contains("confirm=true"));
    assert!(text.contains("select=Some(\"Proceed\")"));
    assert_eq!(permissions_answered, 2);
    assert!(saw_diff);
    assert!(saw_stats_refresh);
    let usage = final_usage.expect("missing TokenUsage");
    assert_eq!(usage.input_tokens, 1200);
    assert_eq!(usage.output_tokens, 340);
    assert_eq!(usage.cache_read_input_tokens, 500);
    assert_eq!(usage.cache_creation_input_tokens, 100);

    // 4. Compact and verify refreshed context stats
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpCompact {
                session_id,
                instructions: Some("summarize".into()),
            }
        )
        .await,
        Op::Ack
    );
    let Op::AcpEvent {
        event: Event::SessionState { state },
        ..
    } = op(&mut ws).await
    else {
        panic!("expected SessionState after compact")
    };
    assert_eq!(state.context_tokens, Some(4_000));
    assert_eq!(state.context_percent, Some(1.0));

    // 5. Handled disposition completes immediately without agent_settled
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpPrompt {
                session_id,
                blocks: vec![ContentBlock::Text {
                    text: "/handled".into()
                }],
                delivery: PromptDelivery::Immediate,
            }
        )
        .await,
        Op::Ack
    );
    loop {
        if let Op::AcpEvent {
            event: Event::TurnCompleted { stop_reason, .. },
            ..
        } = op(&mut ws).await
        {
            assert_eq!(stop_reason, "handled");
            break;
        }
    }

    // 6. Cancel sends clear_queue + abort
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpPrompt {
                session_id,
                blocks: vec![ContentBlock::Text {
                    text: "wait_cancel".into()
                }],
                delivery: PromptDelivery::Immediate,
            }
        )
        .await,
        Op::Ack
    );
    loop {
        if let Op::AcpEvent {
            event: Event::TextDelta { .. },
            ..
        } = op(&mut ws).await
        {
            send(&mut observer, Op::AcpCancel { session_id }).await;
            break;
        }
    }
    loop {
        if let Op::AcpEvent {
            event: Event::TurnCompleted { stop_reason, .. },
            ..
        } = op(&mut ws).await
        {
            assert_eq!(stop_reason, "cancelled");
            break;
        }
    }

    assert_eq!(execute(&mut ws, Op::AcpClose { session_id }).await, Op::Ack);
    loop {
        if matches!(op(&mut ws).await, Op::AcpClosed { session_id: s, .. } if s == session_id) {
            break;
        }
    }

    // 7. Resume via --session and verify get_messages + get_state + external_session_id
    let Op::AcpSpawned {
        session_id: resumed_sid,
        driver,
        external_session_id,
    } = execute(
        &mut ws,
        Op::AcpSpawn {
            agent: "pi-mock".into(),
            cwd: root(&dir),
            resume_session: Some(saved_session_file.clone()),
            ssh_host_id: None,
        },
    )
    .await
    else {
        panic!("expected resumed Pi AcpSpawned")
    };
    assert_eq!(driver, AgentDriver::PiRpc);
    assert_eq!(
        external_session_id.as_deref(),
        Some(saved_session_file.as_str())
    );
    assert!(matches!(
        op(&mut ws).await,
        Op::AcpEvent {
            event: Event::SessionState { .. },
            ..
        }
    ));
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpPrompt {
                session_id: resumed_sid,
                blocks: vec![ContentBlock::Text {
                    text: "ping".into()
                }],
                delivery: PromptDelivery::Immediate,
            }
        )
        .await,
        Op::Ack
    );
    let mut resumed_text = String::new();
    loop {
        if let Op::AcpEvent { event, .. } = op(&mut ws).await {
            match event {
                Event::TextDelta { text } => resumed_text.push_str(&text),
                Event::TurnCompleted { .. } => break,
                Event::Error { message, .. } => panic!("{message}"),
                _ => {}
            }
        }
    }
    assert!(resumed_text.contains(&saved_session_file));
    assert!(resumed_text.contains("msgs=true"));
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpClose {
                session_id: resumed_sid
            }
        )
        .await,
        Op::Ack
    );
}

#[tokio::test]
async fn local_studio_session_transcript_crud_and_summary_isolation() {
    let dir = tempdir().unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().to_path_buf())).unwrap();
    let cfg = paths.load_or_init().unwrap();
    let node = NodeHandle::new(cfg).unwrap();
    let (_, mut ws) = serve(node.clone()).await;

    let record = StudioSessionRecord {
        id: "studio-sess-1".into(),
        node_id: "local".into(),
        ssh_host_id: None,
        cwd: root(&dir),
        worktree_path: None,
        agent_or_program: "pi".into(),
        kind: StudioKind::Acp,
        driver: Some(AgentDriver::PiRpc),
        external_session_id: Some("/tmp/pi-1.jsonl".into()),
        parent_id: None,
        recipe_id: None,
        title: "Refactor engine".into(),
        renamed: true,
        created_at_ms: 1000,
        updated_at_ms: 2000,
        closed_reason: None,
        turns: vec![SavedStudioTurn {
            prompt: "Add pi driver".into(),
            attachments: vec![SavedAttachment {
                name: "diagram.png".into(),
                mime_type: Some("image/png".into()),
                size_bytes: Some(1024),
            }],
            thinking: "Plan carefully".into(),
            text: "Done!".into(),
            tools: vec![SavedTool {
                call_id: "c1".into(),
                name: "write".into(),
                title: Some("Write file".into()),
                status: ToolStatus::Completed,
                output_preview: Some("ok".into()),
                locations: vec![FileLocation {
                    path: "src/lib.rs".into(),
                    line: Some(10),
                    column: None,
                }],
            }],
            diffs: vec![SavedDiff {
                call_id: "c1".into(),
                path: "src/lib.rs".into(),
                unified_diff: "+new\n".into(),
            }],
            permissions: vec![SavedPermission {
                request_id: "p1".into(),
                title: "Write file".into(),
                detail: Some("src/lib.rs".into()),
                chosen_option_id: "once".into(),
                decided_by: "local".into(),
            }],
            usage: Some(TokenUsage {
                input_tokens: 100,
                output_tokens: 50,
                ..Default::default()
            }),
            stop_reason: Some("end_turn".into()),
            model: Some("gpt-5.4".into()),
            cost_usd: Some(0.03),
            context_tokens: Some(4000),
            context_window: Some(400000),
            duration_ms: Some(850),
        }],
    };

    assert_eq!(
        execute(
            &mut ws,
            Op::LocalStudioSessionUpsert {
                session: record.clone()
            }
        )
        .await,
        Op::Ack
    );

    // Hub origin must be rejected for local studio history
    assert!(matches!(
        node.request(Origin::Hub, frame(Op::LocalStudioSessionsList)).await,
        Packet::Control(f) if matches!(f.payload, Op::Error { .. })
    ));

    // Listing returns lightweight summaries WITHOUT turns
    let Op::LocalStudioSessions { sessions } = execute(&mut ws, Op::LocalStudioSessionsList).await
    else {
        panic!("expected LocalStudioSessions")
    };
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].id, "studio-sess-1");
    assert_eq!(sessions[0].title, "Refactor engine");
    assert!(sessions[0].turns.is_empty());

    // Get returns the full record including turns, diffs, tools, permissions
    let Op::LocalStudioSession { session } = execute(
        &mut ws,
        Op::LocalStudioSessionGet {
            id: "studio-sess-1".into(),
        },
    )
    .await
    else {
        panic!("expected LocalStudioSession")
    };
    assert_eq!(session, record);

    // Path traversal ID is rejected
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalStudioSessionGet {
                id: "../node".into()
            }
        )
        .await,
        Op::Error { .. }
    ));

    // Delete removes the session
    assert_eq!(
        execute(
            &mut ws,
            Op::LocalStudioSessionDelete {
                id: "studio-sess-1".into()
            }
        )
        .await,
        Op::Ack
    );
    let Op::LocalStudioSessions { sessions } = execute(&mut ws, Op::LocalStudioSessionsList).await
    else {
        panic!()
    };
    assert!(sessions.is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn git_worktree_lifecycle_and_workspace_file_mutations() {
    use std::os::unix::fs::symlink;
    let dir = repo();
    git(&dir, &["config", "user.name", "test"]);
    git(&dir, &["config", "user.email", "test@example.org"]);
    git(&dir, &["config", "commit.gpgsign", "false"]);
    let node = NodeHandle::new(config(&dir)).unwrap();
    let (_, mut ws) = serve(node).await;
    let cwd = root(&dir);

    // 1. Untracked file unified diff + unstaged diff + staged diff + base_ref + flag injection rejection
    let new_file = format!("{cwd}/new.txt");
    let Op::LocalFsSaved { sha256 } = execute(
        &mut ws,
        Op::LocalFsSave {
            path: new_file.clone(),
            content: "hello\nworld\n".into(),
            expected_sha256: Some("absent".into()),
        },
    )
    .await
    else {
        panic!("expected LocalFsSaved")
    };
    // SHA-256 mismatch conflict detection
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalFsSave {
                path: new_file.clone(),
                content: "conflict".into(),
                expected_sha256: Some("wronghash".into()),
            }
        )
        .await,
        Op::Error { .. }
    ));
    // Valid SHA-256 update succeeds
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalFsSave {
                path: new_file.clone(),
                content: "hello\nupdated\n".into(),
                expected_sha256: Some(sha256),
            }
        )
        .await,
        Op::LocalFsSaved { .. }
    ));

    let Op::LocalGitDiffPreview {
        unified_diff,
        truncated,
        ..
    } = execute(
        &mut ws,
        Op::LocalGitDiff {
            cwd: cwd.clone(),
            path: Some("new.txt".into()),
            staged: false,
            base_ref: None,
            commit: None,
        },
    )
    .await
    else {
        panic!("expected untracked diff preview")
    };
    assert!(!truncated);
    assert!(unified_diff.contains("+updated"));

    // Reject git flag injection on base_ref and checkout branch
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalGitDiff {
                cwd: cwd.clone(),
                path: None,
                staged: false,
                base_ref: Some("--output=/tmp/pwn".into()),
                commit: None,
            }
        )
        .await,
        Op::Error { .. }
    ));
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalGitCheckout {
                cwd: cwd.clone(),
                branch: "-evil".into(),
                create: true,
            }
        )
        .await,
        Op::Error { .. }
    ));

    // Stage -> verify staged diff -> unstage -> stage -> commit
    let Op::LocalGitState { changes, .. } = execute(
        &mut ws,
        Op::LocalGitStage {
            cwd: cwd.clone(),
            paths: vec!["new.txt".into()],
            stage: true,
        },
    )
    .await
    else {
        panic!()
    };
    assert!(
        changes
            .iter()
            .any(|c| c.path == "new.txt" && c.index_status == 'A')
    );

    let Op::LocalGitDiffPreview { unified_diff, .. } = execute(
        &mut ws,
        Op::LocalGitDiff {
            cwd: cwd.clone(),
            path: Some("new.txt".into()),
            staged: true,
            base_ref: None,
            commit: None,
        },
    )
    .await
    else {
        panic!()
    };
    assert!(unified_diff.contains("+updated"));

    let Op::LocalGitState { changes, .. } = execute(
        &mut ws,
        Op::LocalGitStage {
            cwd: cwd.clone(),
            paths: vec!["new.txt".into()],
            stage: false,
        },
    )
    .await
    else {
        panic!()
    };
    assert!(
        changes
            .iter()
            .any(|c| c.path == "new.txt" && c.index_status == '?')
    );

    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalGitStage {
                cwd: cwd.clone(),
                paths: vec!["new.txt".into()],
                stage: true,
            }
        )
        .await,
        Op::LocalGitState { .. }
    ));
    let Op::LocalGitCommitted {
        commit_hash,
        summary,
    } = execute(
        &mut ws,
        Op::LocalGitCommit {
            cwd: cwd.clone(),
            message: "add new file".into(),
        },
    )
    .await
    else {
        panic!("expected LocalGitCommitted")
    };
    assert!(!commit_hash.is_empty());
    assert_eq!(summary, "add new file");

    // Diff against HEAD~1 shows the committed addition
    let Op::LocalGitDiffPreview { unified_diff, .. } = execute(
        &mut ws,
        Op::LocalGitDiff {
            cwd: cwd.clone(),
            path: None,
            staged: false,
            base_ref: Some("HEAD~1".into()),
            commit: None,
        },
    )
    .await
    else {
        panic!()
    };
    assert!(unified_diff.contains("+updated"));

    // Branch creation & checkout back to main
    let Op::LocalGitState { branch, .. } = execute(
        &mut ws,
        Op::LocalGitCheckout {
            cwd: cwd.clone(),
            branch: "feature/test".into(),
            create: true,
        },
    )
    .await
    else {
        panic!()
    };
    assert_eq!(branch.as_deref(), Some("feature/test"));
    let Op::LocalGitBranchList {
        current,
        branches,
        worktrees,
    } = execute(&mut ws, Op::LocalGitBranches { cwd: cwd.clone() }).await
    else {
        panic!()
    };
    assert_eq!(current.as_deref(), Some("feature/test"));
    assert!(branches.contains(&"main".to_owned()));
    assert!(branches.contains(&"feature/test".to_owned()));
    assert_eq!(worktrees.len(), 1);
    assert!(worktrees[0].is_main);

    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalGitCheckout {
                cwd: cwd.clone(),
                branch: "main".into(),
                create: false,
            }
        )
        .await,
        Op::LocalGitState { branch: Some(b), .. } if b == "main"
    ));

    // 2. Parallel Worktree Creation: .negiko/ must NEVER show up in git status!
    let Op::LocalWorktreeCreated { worktree } = execute(
        &mut ws,
        Op::LocalWorktreeCreate {
            cwd: cwd.clone(),
            name: "Parallel Task!".into(),
            base_ref: None,
        },
    )
    .await
    else {
        panic!("expected LocalWorktreeCreated")
    };
    assert_eq!(worktree.branch.as_deref(), Some("negiko/parallel-task"));
    assert!(worktree.is_managed);
    assert!(!worktree.is_main);

    let Op::LocalGitState { changes, .. } =
        execute(&mut ws, Op::LocalGitStatus { cwd: cwd.clone() }).await
    else {
        panic!()
    };
    assert!(
        changes.is_empty(),
        ".negiko/ must be excluded from git status, got: {changes:?}"
    );

    // Parallel edits in worktree vs main tree without collision
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalFsSave {
                path: format!("{}/parallel.txt", worktree.path),
                content: "from-worktree\n".into(),
                expected_sha256: None,
            }
        )
        .await,
        Op::LocalFsSaved { .. }
    ));
    assert!(!dir.path().join("parallel.txt").exists());

    // Merging a dirty worktree must fail
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalWorktreeMerge {
                cwd: cwd.clone(),
                worktree_path: worktree.path.clone(),
                remove_after: true,
            }
        )
        .await,
        Op::Error { message, .. } if message.contains("uncommitted")
    ));

    // Commit inside worktree, then merge + remove_after into main
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalGitStage {
                cwd: worktree.path.clone(),
                paths: vec!["parallel.txt".into()],
                stage: true,
            }
        )
        .await,
        Op::LocalGitState { .. }
    ));
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalGitCommit {
                cwd: worktree.path.clone(),
                message: "worktree commit".into(),
            }
        )
        .await,
        Op::LocalGitCommitted { .. }
    ));
    let Op::LocalWorktreeMerged {
        commit_hash,
        removed,
    } = execute(
        &mut ws,
        Op::LocalWorktreeMerge {
            cwd: cwd.clone(),
            worktree_path: worktree.path.clone(),
            remove_after: true,
        },
    )
    .await
    else {
        panic!("expected LocalWorktreeMerged")
    };
    assert!(!commit_hash.is_empty());
    assert!(removed);
    assert!(!Path::new(&worktree.path).exists());
    assert_eq!(
        fs::read_to_string(dir.path().join("parallel.txt")).unwrap(),
        "from-worktree\n"
    );

    // Refusing to remove main worktree
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalWorktreeRemove {
                cwd: cwd.clone(),
                worktree_path: cwd.clone(),
                force: true,
            }
        )
        .await,
        Op::Error { message, .. } if message.contains("main worktree")
    ));

    // 3. Rename, Delete, and symlink / allowed-root deletion refusal
    assert_eq!(
        execute(
            &mut ws,
            Op::LocalFsRename {
                from_path: new_file,
                to_path: format!("{cwd}/renamed.txt"),
            }
        )
        .await,
        Op::Ack
    );
    assert!(dir.path().join("renamed.txt").is_file());
    assert_eq!(
        execute(
            &mut ws,
            Op::LocalFsDelete {
                path: format!("{cwd}/renamed.txt"),
            }
        )
        .await,
        Op::Ack
    );
    assert!(!dir.path().join("renamed.txt").exists());
    // Refusing to delete allowed root itself
    assert!(matches!(
        execute(&mut ws, Op::LocalFsDelete { path: cwd.clone() }).await,
        Op::Error { .. }
    ));
    // Refusing symlink save/delete
    let outside = tempdir().unwrap();
    fs::write(outside.path().join("secret"), "nope").unwrap();
    symlink(outside.path().join("secret"), dir.path().join("link.txt")).unwrap();
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalFsSave {
                path: format!("{cwd}/link.txt"),
                content: "overwrite".into(),
                expected_sha256: None,
            }
        )
        .await,
        Op::Error { .. }
    ));
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalFsDelete {
                path: format!("{cwd}/link.txt"),
            }
        )
        .await,
        Op::Error { .. }
    ));
}

#[cfg(unix)]
#[tokio::test]
async fn ssrf_web_tools_and_workspace_rules() {
    use std::os::unix::fs::symlink;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    // 1. Default strict SSRF WebClient blocks loopback, metadata IP, file://, and non-global URLs
    let strict = negiko_llm::WebClient::new();
    for bad in [
        "http://127.0.0.1:80/",
        "http://169.254.169.254/latest/meta-data/",
        "http://localhost:8080/secret",
        "file:///etc/passwd",
    ] {
        assert!(
            matches!(
                strict.fetch_url(bad).await,
                Err(negiko_llm::WebError::Blocked(_))
            ),
            "expected SSRF block for {bad}"
        );
    }

    // 2. Local mock HTTP server proving redirect-following, HTML parsing, and DDG Lite search parsing
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        for _ in 0..4 {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                if reader.read_line(&mut line).await.unwrap_or(0) == 0 {
                    return;
                }
                let mut hdr = String::new();
                while reader.read_line(&mut hdr).await.unwrap_or(0) > 2 {
                    hdr.clear();
                }
                let path = line.split_whitespace().nth(1).unwrap_or("/");
                let resp = if path.starts_with("/redirect") {
                    "HTTP/1.1 302 Found\r\nLocation: /page\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned()
                } else if path.starts_with("/page") {
                    let body = "<html><head><title>Negiko &amp; Guide</title><style>.x{}</style></head><body><script>bad()</script><h1>Title</h1><p>Clean &lt;body&gt;</p></body></html>";
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else if path.starts_with("/search") {
                    let body = r#"<table>
                        <tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.rs%2Fnegiko">Negiko Docs</a></td></tr>
                        <tr><td class="result-snippet">Rust workspace engine</td></tr>
                    </table>"#;
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else {
                    "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        .to_owned()
                };
                let _ = reader.get_mut().write_all(resp.as_bytes()).await;
            });
        }
    });

    let dir = tempdir().unwrap();
    let outside = tempdir().unwrap();
    fs::write(dir.path().join("AGENTS.md"), "Always run cargo test.\n").unwrap();
    fs::write(outside.path().join("CLAUDE.md"), "Secret outside rule\n").unwrap();
    symlink(
        outside.path().join("CLAUDE.md"),
        dir.path().join("CLAUDE.md"),
    )
    .unwrap();

    let web = negiko_llm::WebClient::for_testing(format!("http://{addr}/search"));
    let node = NodeHandle::with_web_client(config(&dir), web).unwrap();
    let (_, mut ws) = serve(node).await;

    let Op::LocalWebFetched {
        url,
        title,
        content,
        truncated,
    } = execute(
        &mut ws,
        Op::LocalWebFetch {
            url: format!("http://{addr}/redirect"),
        },
    )
    .await
    else {
        panic!("expected LocalWebFetched")
    };
    assert!(url.ends_with("/page"));
    assert_eq!(title.as_deref(), Some("Negiko & Guide"));
    assert!(content.contains("Title") && content.contains("Clean <body>"));
    assert!(!content.contains("bad()"));
    assert!(!truncated);

    let Op::LocalWebSearchResults { results } = execute(
        &mut ws,
        Op::LocalWebSearch {
            query: "negiko".into(),
            max_results: Some(5),
        },
    )
    .await
    else {
        panic!("expected LocalWebSearchResults")
    };
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].title, "Negiko Docs");
    assert_eq!(results[0].url, "https://docs.rs/negiko");
    assert_eq!(results[0].snippet, "Rust workspace engine");

    // Workspace rules: reads AGENTS.md and ignores symlinked CLAUDE.md
    let workspace = dir
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let Op::LocalWorkspaceRulesLoaded {
        files,
        combined_prompt,
    } = execute(&mut ws, Op::LocalWorkspaceRules { workspace }).await
    else {
        panic!("expected LocalWorkspaceRulesLoaded")
    };
    assert_eq!(files, vec!["AGENTS.md"]);
    assert!(combined_prompt.contains("Always run cargo test."));
    assert!(!combined_prompt.contains("Secret outside rule"));

    server.abort();
}

#[tokio::test]
async fn stalled_mcp_keeps_socket_responsive() {
    let dir = tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut cfg = config(&dir);
    cfg.mcp_servers.push(McpServerDefinition {
        id: "slow".into(),
        label: "Slow HTTP".into(),
        enabled: true,
        transport: McpTransport::Http {
            url: format!("http://{}/mcp", listener.local_addr().unwrap()),
            headers: Default::default(),
        },
    });
    let (_, mut ws) = serve(NodeHandle::new(cfg).unwrap()).await;
    send(
        &mut ws,
        Op::LocalMcpResourcesList {
            server_id: "slow".into(),
        },
    )
    .await;
    let (blocked, _) = timeout(Duration::from_secs(3), listener.accept())
        .await
        .unwrap()
        .unwrap();
    let state = timeout(Duration::from_secs(2), execute(&mut ws, Op::SftpQueueQuery))
        .await
        .unwrap();
    assert!(matches!(state, Op::SftpQueueState { .. }));
    drop(blocked);
    assert!(matches!(op(&mut ws).await, Op::Error { .. }));
}

#[cfg(unix)]
#[tokio::test]
async fn mcp_stdio_http_persistence_and_acp_forwarding() {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    let dir = repo();
    let paths = ConfigPaths::resolve(Some(dir.path().join(".cfg"))).unwrap();
    let mut cfg = paths.load_or_init().unwrap();
    cfg.allowed_roots = vec![dir.path().into()];

    let mcp_exe = build_example("mcp_probe");
    let acp_exe = build_example("acp_full_probe");

    // Start a tiny mock HTTP MCP JSON-RPC server returning session ID + SSE tool result!
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http_addr = listener.local_addr().unwrap();
    let http_server = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut reader = BufReader::new(stream);
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).await.unwrap_or(0) == 0 {
                    return;
                }
                let mut content_len = 0usize;
                let mut session_hdr = String::new();
                let mut auth_hdr = String::new();
                loop {
                    let mut h = String::new();
                    let n = reader.read_line(&mut h).await.unwrap_or(0);
                    if n <= 2 {
                        break;
                    }
                    if let Some((k, v)) = h.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            content_len = v.trim().parse().unwrap_or(0);
                        } else if k.eq_ignore_ascii_case("mcp-session-id") {
                            session_hdr = v.trim().to_owned();
                        } else if k.eq_ignore_ascii_case("x-api-key") {
                            auth_hdr = v.trim().to_owned();
                        }
                    }
                }
                let mut body = vec![0u8; content_len];
                let _ = reader.read_exact(&mut body).await;
                let req: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                let resp = match req["method"].as_str().unwrap_or("") {
                    "initialize" => {
                        let json_body = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": req["id"],
                            "result": { "protocolVersion": "2024-11-05", "capabilities": { "tools": {} } }
                        })
                        .to_string();
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: sess-42\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            json_body.len(),
                            json_body
                        )
                    }
                    "notifications/initialized" => {
                        "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            .to_owned()
                    }
                    "tools/list" => {
                        let json_body = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": req["id"],
                            "result": {
                                "tools": [{
                                    "name": "http_echo",
                                    "description": "HTTP tool",
                                    "inputSchema": { "type": "object" }
                                }]
                            }
                        })
                        .to_string();
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            json_body.len(),
                            json_body
                        )
                    }
                    "tools/call" => {
                        let sse = format!(
                            "event: message\ndata: {}\n\n",
                            serde_json::json!({
                                "jsonrpc": "2.0",
                                "id": req["id"],
                                "result": {
                                    "content": [{
                                        "type": "text",
                                        "text": format!("http:{}:sid={session_hdr}:key={auth_hdr}", req["params"]["arguments"]["v"].as_str().unwrap_or(""))
                                    }],
                                    "isError": false
                                }
                            })
                        );
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            sse.len(),
                            sse
                        )
                    }
                    _ => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        .to_owned(),
                };
                let _ = reader.get_mut().write_all(resp.as_bytes()).await;
            });
        }
    });

    let node = NodeHandle::new(cfg).unwrap();
    let (_, mut ws) = serve(node).await;

    let stdio_server = McpServerDefinition {
        id: "stdio-mcp".into(),
        label: "Stdio Probe".into(),
        enabled: true,
        transport: McpTransport::Stdio {
            command: mcp_exe,
            args: vec![],
            env: [("MCP_PROBE_PREFIX".into(), "probe".into())].into(),
        },
    };
    let http_mcp = McpServerDefinition {
        id: "http-mcp".into(),
        label: "HTTP Probe".into(),
        enabled: true,
        transport: McpTransport::Http {
            url: format!("http://{http_addr}/mcp"),
            headers: [("x-api-key".into(), "tok123".into())].into(),
        },
    };

    for server in [&stdio_server, &http_mcp] {
        assert!(matches!(
            execute(
                &mut ws,
                Op::LocalMcpUpsert {
                    server: server.clone()
                }
            )
            .await,
            Op::LocalConfigState { mcp_servers, .. } if mcp_servers.iter().any(|m| m.id == server.id)
        ));
        assert!(matches!(op(&mut ws).await, Op::NodePresence { .. }));
    }

    // Persisted in node.toml across reload
    let reloaded = paths.load().unwrap();
    assert_eq!(reloaded.mcp_servers.len(), 2);

    let Op::LocalConfigState { mcp_servers, .. } = execute(&mut ws, Op::LocalConfigGet).await
    else {
        panic!()
    };
    let masked = mcp_servers
        .into_iter()
        .find(|s| s.id == "http-mcp")
        .unwrap();
    assert!(
        matches!(&masked.transport,McpTransport::Http{headers,..} if headers["x-api-key"]=="••••••••")
    );
    let mut changed = masked.clone();
    if let McpTransport::Http { url, .. } = &mut changed.transport {
        url.push_str("/different");
    }
    assert!(matches!(
        execute(&mut ws, Op::LocalMcpUpsert { server: changed }).await,
        Op::Error { .. }
    ));
    assert!(matches!(
        execute(&mut ws, Op::LocalMcpUpsert { server: masked }).await,
        Op::LocalConfigState { .. }
    ));
    assert!(matches!(op(&mut ws).await, Op::NodePresence { .. }));
    assert_eq!(paths.load().unwrap().mcp_servers, reloaded.mcp_servers);
    let sid = "stdio-mcp".to_string();
    assert!(
        matches!(execute(&mut ws,Op::LocalMcpResourcesList{server_id:sid.clone()}).await,Op::LocalMcpResources{resources} if resources[0]["uri"]=="mock://source")
    );
    let read = Op::LocalMcpResourceRead {
        server_id: sid.clone(),
        uri: "mock://source".into(),
    };
    assert!(
        matches!(execute(&mut ws,read.clone()).await,Op::LocalMcpResource{contents} if contents[0]["text"].as_str().unwrap().lines().count()==300)
    );
    assert!(
        matches!(execute(&mut ws,read).await,Op::LocalMcpResource{contents} if contents[0]["text"].as_str().unwrap().contains("unchanged since turn #1"))
    );
    assert!(
        matches!(execute(&mut ws,Op::TokenSavingsQuery).await,Op::TokenSavingsState{snapshot} if snapshot.dedup_hits==1)
    );
    assert!(
        matches!(execute(&mut ws,Op::LocalMcpPromptsList{server_id:sid.clone()}).await,Op::LocalMcpPrompts{prompts} if prompts[0]["name"]=="greet")
    );
    assert!(
        matches!(execute(&mut ws,Op::LocalMcpPromptGet{server_id:sid,name:"greet".into(),arguments:serde_json::json!({"name":"Ada"})}).await,Op::LocalMcpPrompt{messages,..} if messages[0]["content"]["text"]=="Ada")
    );

    // List tools across both stdio & HTTP servers
    let Op::LocalMcpTools { tools } =
        execute(&mut ws, Op::LocalMcpToolsList { server_id: None }).await
    else {
        panic!("expected LocalMcpTools")
    };
    assert!(
        tools
            .iter()
            .any(|t| t.server_id == "stdio-mcp" && t.name == "ping")
    );
    assert!(
        tools
            .iter()
            .any(|t| t.server_id == "http-mcp" && t.name == "http_echo")
    );

    // Call stdio tool & HTTP SSE tool
    let Op::LocalMcpToolResult { content, is_error } = execute(
        &mut ws,
        Op::LocalMcpToolCall {
            server_id: "stdio-mcp".into(),
            tool_name: "ping".into(),
            arguments: serde_json::json!({ "text": "world" }),
        },
    )
    .await
    else {
        panic!("expected stdio tool result")
    };
    assert!(!is_error);
    assert_eq!(content, "probe:world:init=true");

    let Op::LocalMcpToolResult { content, is_error } = execute(
        &mut ws,
        Op::LocalMcpToolCall {
            server_id: "http-mcp".into(),
            tool_name: "http_echo".into(),
            arguments: serde_json::json!({ "v": "ok" }),
        },
    )
    .await
    else {
        panic!("expected HTTP tool result")
    };
    assert!(!is_error);
    assert_eq!(content, "http:ok:sid=sess-42:key=tok123");

    // Verify enabled MCP servers are forwarded to ACP NewSessionRequest!
    let agent = AgentDefinition {
        tui_command: None,
        tui_args: vec![],
        driver: AgentDriver::Acp,
        id: "acp-mcp".into(),
        label: "ACP MCP".into(),
        command: acp_exe,
        args: vec![],
        env: Default::default(),
    };
    assert!(matches!(
        execute(&mut ws, Op::LocalAgentUpsert { agent }).await,
        Op::LocalConfigState { .. }
    ));
    assert!(matches!(op(&mut ws).await, Op::NodePresence { .. }));
    let Op::AcpSpawned { session_id, .. } = execute(
        &mut ws,
        Op::AcpSpawn {
            agent: "acp-mcp".into(),
            cwd: root(&dir),
            resume_session: None,
            ssh_host_id: None,
        },
    )
    .await
    else {
        panic!()
    };
    assert!(matches!(
        op(&mut ws).await,
        Op::AcpEvent {
            event: Event::SessionState { .. },
            ..
        }
    ));
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpPrompt {
                session_id,
                blocks: vec![ContentBlock::Text {
                    text: "status".into()
                }],
                delivery: PromptDelivery::Immediate,
            }
        )
        .await,
        Op::Ack
    );
    let mut status_text = String::new();
    loop {
        if let Op::AcpEvent { event, .. } = op(&mut ws).await {
            match event {
                Event::TextDelta { text } => status_text.push_str(&text),
                Event::TurnCompleted { .. } => break,
                Event::Error { message, .. } => panic!("{message}"),
                _ => {}
            }
        }
    }
    let status: serde_json::Value = serde_json::from_str(&status_text).unwrap();
    let forwarded = status["mcp_servers"].as_array().unwrap();
    assert!(forwarded.contains(&serde_json::json!("stdio:stdio-mcp")));
    assert!(forwarded.contains(&serde_json::json!("http:http-mcp")));

    assert_eq!(execute(&mut ws, Op::AcpClose { session_id }).await, Op::Ack);
    loop {
        if matches!(op(&mut ws).await, Op::AcpClosed { session_id: s, .. } if s == session_id) {
            break;
        }
    }
    assert!(matches!(
        execute(
            &mut ws,
            Op::LocalMcpRemove {
                server_id: "http-mcp".into()
            }
        )
        .await,
        Op::LocalConfigState { mcp_servers, .. } if mcp_servers.len() == 1
    ));

    http_server.abort();
}

#[cfg(unix)]
#[tokio::test]
async fn subagent_spawn_worktree_isolation_and_completion_report() {
    let dir = repo();
    let acp_exe = build_example("acp_full_probe");
    let node = NodeHandle::new(config(&dir)).unwrap();
    let (_, mut ws) = serve(node).await;
    let agent = AgentDefinition {
        tui_command: None,
        tui_args: vec![],
        driver: AgentDriver::Acp,
        id: "acp-worker".into(),
        label: "ACP Worker".into(),
        command: acp_exe,
        args: vec![],
        env: Default::default(),
    };
    assert!(matches!(
        execute(&mut ws, Op::LocalAgentUpsert { agent }).await,
        Op::LocalConfigState { .. }
    ));
    assert!(matches!(op(&mut ws).await, Op::NodePresence { .. }));

    let Op::SubagentSpawned {
        child_session_id,
        driver,
        cwd: child_cwd,
        worktree_path,
        branch,
        ..
    } = execute(
        &mut ws,
        Op::SubagentSpawn {
            parent_session_id: Some("parent-1".into()),
            agent: "acp-worker".into(),
            cwd: root(&dir),
            prompt: "subagent_edit".into(),
            isolate_worktree: true,
            worktree_name: Some("worker-a".into()),
        },
    )
    .await
    else {
        panic!("expected SubagentSpawned")
    };
    assert_eq!(driver, AgentDriver::Acp);
    assert_eq!(branch.as_deref(), Some("negiko/worker-a"));
    let wt = worktree_path.expect("expected isolated worktree path");
    assert_eq!(child_cwd, wt);

    let report = loop {
        match op(&mut ws).await {
            Op::SubagentCompleted { report } => break report,
            Op::AcpEvent { .. } => {}
            other => panic!("unexpected frame while waiting for subagent: {other:?}"),
        }
    };
    assert_eq!(report.child_session_id, child_session_id);
    assert_eq!(report.parent_session_id.as_deref(), Some("parent-1"));
    assert_eq!(report.branch.as_deref(), Some("negiko/worker-a"));
    assert_eq!(report.status, "end_turn");
    assert_eq!(report.summary_text, "subagent done");
    assert!(
        report
            .changed_files
            .contains(&"subagent_out.txt".to_owned())
    );
    // Isolated edit lives only in the worktree, not in main tree!
    assert!(!dir.path().join("subagent_out.txt").exists());
    assert!(Path::new(&wt).join("subagent_out.txt").is_file());
    assert_eq!(
        execute(
            &mut ws,
            Op::AcpClose {
                session_id: child_session_id
            }
        )
        .await,
        Op::Ack
    );
    loop {
        if matches!(op(&mut ws).await, Op::AcpClosed { session_id: s, .. } if s == child_session_id)
        {
            break;
        }
    }
}
