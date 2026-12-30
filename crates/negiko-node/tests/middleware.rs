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
            agent: "probe".into(),
            cwd: root(&dir),
        },
    )
    .await;
    let Op::AcpSpawned { session_id } = reply else {
        panic!("{reply:?}")
    };
    for round in 0..2 {
        let prompt = Op::AcpPrompt {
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
    let Op::AcpSpawned { session_id } = execute(
        &mut ws,
        Op::AcpSpawn {
            agent: "probe".into(),
            cwd: root(&dir),
        },
    )
    .await
    else {
        panic!("second session not created")
    };
    for cancel in [false, true] {
        let prompt = Op::AcpPrompt {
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
        cwd: root(dir),
        program: Some("/bin/sh".into()),
        args: vec![],
        rows: 10,
        cols: 60,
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
                cwd: path.clone(),
                program: None,
                args: vec![],
                rows: 20,
                cols: 80,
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
    assert_eq!(cfg.acp_agents.len(), 4);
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
