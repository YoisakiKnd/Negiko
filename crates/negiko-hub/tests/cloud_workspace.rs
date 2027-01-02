//! Live, authenticated Cloud Server routing with no external Node process.
use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use negiko_hub::{HubConfig, start_hub_server};
use negiko_protocol::{BinaryFrame, ControlFrame, ControlOp as Op, FrameKind, NodeSummary};
use serde_json::{Value, json};
use std::{fs, net::SocketAddr, path::Path, process::Command, time::Duration};
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};
use tower_http::services::ServeDir;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
async fn next(ws: &mut Socket) -> Result<Message> {
    Ok(timeout(Duration::from_secs(10), ws.next())
        .await?
        .context("socket closed")??)
}
async fn control(ws: &mut Socket) -> Result<ControlFrame> {
    Ok(serde_json::from_str(next(ws).await?.to_text()?)?)
}
async fn presence(ws: &mut Socket) -> Result<Vec<NodeSummary>> {
    let Op::NodePresence { nodes } = control(ws).await?.payload else {
        anyhow::bail!("expected presence")
    };
    Ok(nodes)
}
async fn account(addr: SocketAddr, name: &str) -> Result<(String, String, Socket)> {
    let user: Value = reqwest::Client::new()
        .post(format!("http://{addr}/api/v1/auth/register"))
        .json(&json!({"username":name,"password":"cloud-test-password"}))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let token = user["token"].as_str().unwrap().to_string();
    let (ws, _) = connect_async(format!("ws://{addr}/api/v1/ws?token={token}")).await?;
    Ok((token, user["user"]["id"].as_str().unwrap().to_owned(), ws))
}
async fn call(ws: &mut Socket, payload: Op) -> Result<Op> {
    let f = ControlFrame {
        id: "cloud-test".into(),
        target_node_id: Some("cloud-server".into()),
        payload,
    };
    ws.send(Message::text(serde_json::to_string(&f)?)).await?;
    let reply = control(ws).await?;
    assert_eq!(reply.id, f.id);
    if !matches!(reply.payload, Op::Error { .. }) {
        assert_eq!(reply.target_node_id, f.target_node_id);
    }
    Ok(reply.payload)
}
fn config() -> HubConfig {
    HubConfig {
        bind_addr: "127.0.0.1:0".parse().unwrap(),
        database_url: "sqlite::memory:".into(),
        dev_master_key: Some([71; 32]),
        ..Default::default()
    }
}
fn check_cloud(nodes: &[NodeSummary]) -> String {
    assert_eq!(nodes.len(), 1);
    let cloud = &nodes[0];
    assert!(cloud.online && cloud.is_cloud_workspace);
    assert_eq!(cloud.node_id, "cloud-server");
    assert_eq!(cloud.display_name, "Cloud Server");
    assert_eq!(
        cloud.security_mode,
        negiko_protocol::SecurityMode::FullTrust
    );
    assert_eq!(cloud.allowed_roots.len(), 1);
    cloud.allowed_roots[0].clone()
}

#[tokio::test]
async fn memory_workspace_lifetime_and_explicit_opt_out() -> Result<()> {
    let (addr, hub) = start_hub_server(HubConfig {
        database_url: ":memory:".into(),
        ..config()
    })
    .await?;
    let (_, _, mut ws) = account(addr, "temporary").await?;
    let root = check_cloud(&presence(&mut ws).await?);
    assert!(Path::new(&root).is_dir());
    hub.shutdown().await?;
    assert!(!Path::new(&root).exists());
    let (addr, hub) = start_hub_server(HubConfig {
        enable_cloud_workspace: false,
        ..config()
    })
    .await?;
    let (_, _, mut ws) = account(addr, "disabled").await?;
    assert!(presence(&mut ws).await?.is_empty());
    assert!(matches!(
        call(
            &mut ws,
            Op::LocalMkdir {
                path: "/work".into()
            }
        )
        .await?,
        Op::Error { .. }
    ));
    hub.shutdown().await
}

#[tokio::test]
async fn cloud_and_paired_desktop_coexist_without_tenant_bleed() -> Result<()> {
    let data = tempfile::tempdir()?;
    let (addr, hub) = start_hub_server(HubConfig {
        database_url: format!("sqlite://{}/test.db", data.path().display()),
        ..config()
    })
    .await?;
    let (token, uid, mut a) = account(addr, "alice").await?;
    let (_, _, mut b) = account(addr, "bob").await?;
    let root = check_cloud(&presence(&mut a).await?);
    let other = check_cloud(&presence(&mut b).await?);
    assert_eq!(
        Path::new(&root),
        data.path()
            .canonicalize()?
            .join("cloud-workspaces")
            .join(uid)
    );
    assert_ne!(root, other);
    fs::write(format!("{other}/secret"), "other-tenant")?;
    let mkdir = |path| Op::LocalMkdir { path };
    assert_eq!(
        call(&mut a, mkdir(format!("{root}/project"))).await?,
        Op::Ack
    );
    assert!(Path::new(&root).join("project").is_dir());
    let alias: Op = serde_json::from_value(
        json!({"op":"local.fs_mkdir","path":format!("{root}/project/sub")}),
    )?;
    assert_eq!(call(&mut a, alias).await?, Op::Ack);
    let original = format!("{root}/project/notes");
    let renamed = format!("{root}/project/sub/notes");
    let save = |path| Op::LocalFsSave {
        path,
        content: "mobile".into(),
        expected_sha256: Some("absent".into()),
    };
    assert!(matches!(
        call(&mut a, save(original.clone())).await?,
        Op::LocalFsSaved { .. }
    ));
    assert_eq!(
        call(
            &mut a,
            Op::LocalFsRename {
                from_path: original,
                to_path: renamed.clone()
            }
        )
        .await?,
        Op::Ack
    );
    assert_eq!(
        call(
            &mut a,
            Op::LocalFsRead {
                path: renamed.clone(),
                max_bytes: Some(3)
            }
        )
        .await?,
        Op::LocalFsContent {
            content: "mob".into(),
            truncated: true
        }
    );
    assert_eq!(
        call(&mut a, Op::LocalFsDelete { path: renamed }).await?,
        Op::Ack
    );
    for op in [
        save(format!("{other}/escape")),
        Op::LocalFsRename {
            from_path: format!("{root}/project"),
            to_path: format!("{other}/project"),
        },
        Op::LocalFsDelete {
            path: format!("{other}/secret"),
        },
        mkdir(format!("{other}/escape")),
        mkdir(format!("{root}/../escape")),
        Op::LocalExec {
            workspace: other.clone(),
            command: "pwd".into(),
            timeout_ms: None,
        },
        Op::LocalFsRead {
            path: format!("{other}/secret"),
            max_bytes: None,
        },
        Op::SshHostList,
        Op::ComputerListApps,
        Op::AgentNativeCatalog,
        Op::AgentNativeSpawn {
            agent: "codex".into(),
            cwd: root.clone(),
            rows: 24,
            cols: 80,
            ssh_host_id: None,
            initial_prompt: None,
            isolate_worktree: false,
            worktree_name: None,
        },
        Op::PtyOpen {
            shell_integration: None,
            cwd: other.clone(),
            program: None,
            args: vec![],
            rows: 24,
            cols: 80,
            ssh_host_id: None,
            env: Default::default(),
        },
    ] {
        assert!(matches!(call(&mut a, op).await?, Op::Error { .. }));
    }
    let clone = |url: &str, name: Option<&str>, parent: Option<&str>| Op::LocalGitClone {
        url: url.into(),
        directory_name: name.map(str::to_owned),
        target_parent: parent.map(str::to_owned),
    };
    for url in [
        "ext::bad",
        "--upload-pack=bad",
        "file:///etc",
        "ssh://-bad/project",
        "git@host:-bad",
    ] {
        assert!(matches!(
            call(&mut a, clone(url, None, None)).await?,
            Op::Error { .. }
        ));
    }
    for op in [
        clone(
            "https://example.invalid/project.git",
            Some("../other"),
            None,
        ),
        clone("git@host:org/repo", None, Some(&other)),
    ] {
        assert!(matches!(call(&mut a, op).await?, Op::Error { .. }));
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&other, format!("{root}/link"))?;
        assert!(matches!(
            call(
                &mut a,
                clone("https://example.invalid/project.git", None, Some("link"))
            )
            .await?,
            Op::Error { .. }
        ));
        assert!(matches!(
            call(&mut a, mkdir(format!("{root}/link/escape"))).await?,
            Op::Error { .. }
        ));
    }
    assert!(!Path::new(&other).join("escape").exists());
    let base = format!("http://{addr}");
    let pair: Value = reqwest::Client::new()
        .post(format!("{base}/api/v1/nodes/pair/create"))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let paths = negiko_node::config::ConfigPaths::resolve(Some(data.path().join("desktop")))?;
    let creds = paths
        .claim_pairing_code(&base, pair["code"].as_str().unwrap(), "MacBook", "macos")
        .await?;
    call(&mut a, Op::NodePing { timestamp_ms: 42 }).await?;
    let node = negiko_node::NodeHandle::new(negiko_node::config::NodeConfig {
        node_name: "MacBook".into(),
        ..Default::default()
    })?;
    let desktop = tokio::spawn(async move { node.connect_hub(creds).await });
    let nodes = presence(&mut a).await?;
    assert_eq!(nodes.len(), 2);
    assert!(nodes.iter().any(|n| n.is_cloud_workspace && n.online));
    assert!(
        nodes
            .iter()
            .any(|n| !n.is_cloud_workspace && n.display_name == "MacBook" && n.online)
    );
    assert_eq!(
        call(&mut b, Op::NodePing { timestamp_ms: 123 }).await?,
        Op::NodePong { timestamp_ms: 123 }
    );
    desktop.abort();
    hub.shutdown().await
}

#[tokio::test]
async fn confined_exec_clone_and_interactive_pty() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (addr, hub) = start_hub_server(HubConfig {
        cloud_workspaces_dir: Some(dir.path().join("tenants")),
        ..config()
    })
    .await?;
    let (_, _, mut a) = account(addr, "alice").await?;
    let (_, _, mut b) = account(addr, "bob").await?;
    let root = check_cloud(&presence(&mut a).await?);
    let other = check_cloud(&presence(&mut b).await?);
    fs::write(format!("{other}/secret"), "tenant-b-secret")?;
    let result = call(
        &mut a,
        Op::LocalExec {
            workspace: root.clone(),
            command: format!(
                "pwd; echo yes > mine; cat '{other}/secret'; echo no > '{other}/secret'"
            ),
            timeout_ms: None,
        },
    )
    .await?;
    if !cfg!(any(target_os = "linux", target_os = "macos"))
        || (cfg!(target_os = "linux") && !Path::new("/usr/bin/bwrap").exists())
    {
        assert!(matches!(result, Op::Error { .. }));
        return hub.shutdown().await;
    }
    assert!(
        matches!(&result,Op::LocalExecOutput{stdout,exit_code:Some(code),..} if stdout.trim()==root && *code!=0),
        "{result:?}"
    );
    assert_eq!(fs::read_to_string(format!("{root}/mine"))?.trim(), "yes");
    assert_eq!(
        fs::read_to_string(format!("{other}/secret"))?,
        "tenant-b-secret"
    );
    // A real local dumb HTTP remote: no file:// exception, internet or credentials.
    let repo = dir.path().join("fixture.git");
    fs::create_dir(&repo)?;
    fs::write(repo.join("README"), "mobile")?;
    for args in [
        vec!["init", "-q"],
        vec!["add", "README"],
        vec![
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "user.name=Test",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "initial",
        ],
        vec!["update-server-info"],
    ] {
        assert!(
            Command::new("git")
                .current_dir(&repo)
                .args(args)
                .status()?
                .success()
        );
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/fixture.git", listener.local_addr()?);
    let api = axum::Router::new().nest_service("/fixture.git", ServeDir::new(repo.join(".git")));
    let remote = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
    assert_eq!(
        call(
            &mut a,
            Op::LocalGitClone {
                url,
                directory_name: None,
                target_parent: None
            }
        )
        .await?,
        Op::LocalGitCloned {
            path: format!("{root}/fixture")
        }
    );
    assert_eq!(
        fs::read_to_string(format!("{root}/fixture/README")).context("missing cloned checkout")?,
        "mobile"
    );
    remote.abort();
    let open = call(
        &mut a,
        Op::PtyOpen {
            shell_integration: None,
            cwd: root.clone(),
            program: Some("/bin/sh".into()),
            args: vec![],
            rows: 24,
            cols: 80,
            ssh_host_id: None,
            env: Default::default(),
        },
    )
    .await?;
    let Op::PtyOpened { session_id } = open else {
        anyhow::bail!("PTY open failed: {open:?}")
    };
    let input = |s: &str| {
        Message::binary(
            BinaryFrame {
                kind: FrameKind::PtyStdin,
                session_id,
                payload: s.as_bytes(),
            }
            .encode(),
        )
    };
    b.send(input("exit\n")).await?;
    assert!(
        matches!(control(&mut b).await?.payload,Op::Error{code,..} if code=="forbidden_session")
    );
    assert!(matches!(
        call(&mut b, Op::PtyClose { session_id }).await?,
        Op::Error { .. }
    ));
    a.send(input(&format!(
        "pwd; cat '{other}/secret'; echo bad > '{other}/secret'; echo local > from-pty; exit\n"
    )))
    .await?;
    let mut output = String::new();
    loop {
        match next(&mut a).await? {
            Message::Binary(bytes) => {
                let f = BinaryFrame::decode(&bytes)?;
                assert_eq!(f.kind, FrameKind::PtyStdout);
                assert_eq!(f.session_id, session_id);
                output.push_str(&String::from_utf8_lossy(f.payload));
            }
            Message::Text(text) => {
                let frame: ControlFrame = serde_json::from_str(&text)?;
                match frame.payload {
                    Op::PtySessionUpdated { session } => assert_eq!(session.session_id, session_id),
                    Op::PtyClosed {
                        session_id: closed, ..
                    } if closed == session_id => break,
                    _ => panic!("{frame:?}"),
                }
            }
            _ => (),
        }
    }
    assert!(
        output.contains(&root) && !output.contains("tenant-b-secret"),
        "{output}"
    );
    assert_eq!(
        fs::read_to_string(format!("{root}/from-pty"))
            .with_context(|| format!("missing terminal file: {output}"))?
            .trim(),
        "local"
    );
    assert_eq!(
        fs::read_to_string(format!("{other}/secret"))?,
        "tenant-b-secret"
    );
    hub.shutdown().await
}
