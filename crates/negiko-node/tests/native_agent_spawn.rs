#![cfg(unix)]
use anyhow::Result;
use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{
    AgentDriverMode, AgentRunState, AgentStateSource, ControlFrame, ControlOp as Op,
};
use serde_json::json;
use std::{fs, os::unix::fs::PermissionsExt, process::Command, time::Duration};

async fn call(node: &NodeHandle, op: Op) -> Op {
    let Packet::Control(f) = node
        .request(
            Origin::Local,
            ControlFrame {
                id: "native".into(),
                target_node_id: None,
                payload: op,
            },
        )
        .await
    else {
        panic!()
    };
    f.payload
}

#[tokio::test]
async fn catalog_and_isolated_worktree() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().canonicalize()?;
    for args in [
        vec!["init", "-q"],
        vec![
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "-qm",
            "base",
        ],
    ] {
        assert!(
            Command::new("git")
                .current_dir(&root)
                .args(args)
                .status()?
                .success()
        );
    }
    let stub = root.join("test-cli");
    fs::write(
        &stub,
        r#"#!/bin/sh
set -eu
if [ "$1" = --version ]; then echo 'codex-cli 0.157.1'; exit 0; fi
[ "$1" = task ]
[ "$2" = -c ]
case "$3" in notify=*) ;; *) exit 11;; esac
[ -n "$NEGIKO_NOTIFY_TOKEN" ]
umask 077
printf '%s\n%s\n' "$NEGIKO_NOTIFY_URL" "$NEGIKO_NOTIFY_TOKEN" > .stub-channel
pwd > native-cwd
printf '• Working (0s • esc to interrupt)'
read line
"#,
    )?;
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o755))?;
    let mut cfg = NodeConfig {
        allowed_roots: vec![root.clone()],
        ..Default::default()
    };
    for id in ["claude", "codex", "gemini", "pi"] {
        let a = cfg.acp_agents.get_mut(id).unwrap();
        a.tui_command = Some(stub.display().to_string());
        a.tui_args = vec!["task".into()];
    }
    let node = NodeHandle::new(cfg)?;
    let Op::AgentNativeCatalogState { agents } = call(&node, Op::AgentNativeCatalog).await else {
        panic!()
    };
    assert_eq!(agents.len(), 4);
    for a in agents {
        assert!(a.available);
        assert_eq!(a.version.as_deref(), Some("codex-cli 0.157.1"));
        assert_eq!(
            a.default_mode == AgentDriverMode::NativePty,
            matches!(a.id.as_str(), "claude" | "codex")
        );
    }
    let mut events = node.subscribe();
    let mut spawn = json!({"op":"agent.native_spawn","agent":"codex","cwd":root,"rows":24,"cols":80,"isolate_worktree":true,"worktree_name":"native-test","initial_prompt":"bad\u{1b}[201~\r"});
    assert!(matches!(
        call(&node, serde_json::from_value(spawn.clone())?).await,
        Op::Error { .. }
    ));
    spawn["initial_prompt"] = serde_json::Value::Null;
    let result = call(&node, serde_json::from_value(spawn)?).await;
    let Op::AgentNativeSpawned {
        cwd,
        pty_session_id,
        ..
    } = result
    else {
        panic!("{result:?}")
    };
    let path = root.join(".negiko/worktrees/native-test");
    assert_eq!(cwd, path.display().to_string());
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Packet::Control(f) = events.recv().await.unwrap()
                && let Op::AgentStateEvent { info } = f.payload
            {
                assert_ne!(info.state, AgentRunState::Error);
                if info.state == AgentRunState::Working {
                    break;
                }
            }
        }
    })
    .await?;
    assert_eq!(fs::read_to_string(path.join("native-cwd"))?.trim(), cwd);
    assert!(!root.join("native-cwd").exists());
    // Post as the configured helper would, while the old working screen is
    // still visible. The private fixture never prints the session capability.
    let endpoint = fs::read_to_string(path.join(".stub-channel"))?;
    fs::remove_file(path.join(".stub-channel"))?;
    let mut lines = endpoint.lines();
    let resp = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(2))
        .build()?
        .post(lines.next().unwrap())
        .bearer_auth(lines.next().unwrap())
        .json(&json!({"state":"idle","message":"Finished task"}))
        .send()
        .await?;
    assert_eq!(resp.status(), 204);
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if let Packet::Control(f) = events.recv().await.unwrap()
                && let Op::AgentStateEvent { info } = f.payload
            {
                assert_eq!(info.state, AgentRunState::Idle);
                assert_eq!(info.source, AgentStateSource::Hook);
                assert_eq!(info.last_reply_excerpt.as_deref(), Some("Finished task"));
                break;
            }
        }
    })
    .await?;
    assert_eq!(
        call(
            &node,
            Op::PtyClose {
                session_id: pty_session_id
            }
        )
        .await,
        Op::Ack
    );
    Ok(())
}

#[tokio::test]
async fn remote_tui_ssh_argv_and_no_local_hooks() -> Result<()> {
    // Use a child harness so the SSH override never affects other tests.
    let Ok(home) = std::env::var("NEGIKO_NATIVE_STUB_HOME") else {
        let dir = tempfile::tempdir()?;
        let script = dir.path().join("test-ssh");
        fs::write(
            &script,
            r#"#!/bin/sh
set -eu
[ "$1" = -tt ]
[ -z "${NEGIKO_NOTIFY_TOKEN-}" ]
while [ "$1" != -- ]; do shift; done
[ "$2" = stub.test ]
[ "$#" = 3 ]
exec /bin/sh -c "$3"
"#,
        )?;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755))?;
        let status = Command::new(std::env::current_exe()?)
            .args(["--exact", "remote_tui_ssh_argv_and_no_local_hooks"])
            .env("NEGIKO_NATIVE_STUB_HOME", dir.path())
            .env("NEGIKO_TEST_SSH_PROGRAM", script)
            .env_remove("NEGIKO_NOTIFY_TOKEN")
            .status()?;
        assert!(status.success());
        return Ok(());
    };
    let cwd = std::path::Path::new(&home).join("agent's dir");
    fs::create_dir(&cwd)?;
    let mut cfg = NodeConfig::default();
    cfg.ssh_hosts.push(serde_json::from_value(
        json!({"id":"remote","host":"stub.test","label":"SSH"}),
    )?);
    let agent = cfg.acp_agents.get_mut("claude").unwrap();
    agent.tui_command = Some("/bin/sh".into());
    agent.tui_args = vec![
        "-c".into(),
        r#"[ "$#" = 0 ] || exit 1; pwd > actual; printf '❯'; read ignored"#.into(),
    ];
    let node = NodeHandle::new(cfg)?;
    let mut events = node.subscribe();
    let request = json!({
        "op":"agent.native_spawn", "agent":"claude", "ssh_host_id":"remote",
        "cwd":cwd, "cols":80, "rows":24
    });
    let result = call(&node, serde_json::from_value(request)?).await;
    let Op::AgentNativeSpawned { pty_session_id, .. } = result else {
        panic!("{result:?}")
    };
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if let Packet::Control(f) = events.recv().await.unwrap()
                && let Op::AgentStateEvent { info } = f.payload
            {
                assert_ne!(info.state, AgentRunState::Error);
                if info.state == AgentRunState::Idle {
                    assert_eq!(info.source, AgentStateSource::Screen);
                    break;
                }
            }
        }
    })
    .await?;
    let Op::PtyEntries { sessions } = call(&node, Op::PtyList).await else {
        panic!()
    };
    assert_eq!(sessions[0].ssh_host_id.as_deref(), Some("remote"));
    assert_eq!(sessions[0].cwd, cwd.display().to_string());
    assert_eq!(
        fs::canonicalize(fs::read_to_string(cwd.join("actual"))?.trim())?,
        cwd.canonicalize()?
    );
    assert_eq!(
        call(
            &node,
            Op::PtyClose {
                session_id: pty_session_id
            }
        )
        .await,
        Op::Ack
    );
    Ok(())
}
