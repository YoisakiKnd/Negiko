use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{ControlFrame, ControlOp as Op};
use std::fs;
async fn run(node: &NodeHandle, origin: Origin, payload: Op) -> Op {
    let Packet::Control(f) = node
        .request(
            origin,
            ControlFrame {
                id: "op".into(),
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
async fn sibling_workspace_is_not_a_capability() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let a = root.join("bot_a");
    let b = root.join("bot_b");
    fs::create_dir(&b).unwrap();
    fs::write(b.join("secret"), "private").unwrap();
    let w = a.to_string_lossy().to_string();
    let node = NodeHandle::new(NodeConfig {
        allowed_roots: vec![root.clone()],
        ..Default::default()
    })
    .unwrap();
    let local = |op| run(&node, Origin::Local, op);
    assert_eq!(local(Op::LocalMkdir { path: w.clone() }).await, Op::Ack);
    assert!(matches!(
        local(Op::LocalMkdir {
            path: format!("{w}/../../escape")
        })
        .await,
        Op::Error { .. }
    ));
    #[cfg(unix)]
    std::os::unix::fs::symlink(&b, a.join("link")).unwrap();
    for p in [
        "../bot_b/secret",
        b.join("secret").to_str().unwrap(),
        "link/secret",
    ] {
        if !cfg!(unix) && p.starts_with("link") {
            continue;
        }
        for op in [
            Op::LocalWorkspaceRead {
                workspace: w.clone(),
                path: p.into(),
            },
            Op::LocalFsWrite {
                revision: "absent".into(),
                workspace: w.clone(),
                path: p.into(),
                content: "bad".into(),
            },
            Op::LocalFsDiff {
                workspace: w.clone(),
                path: p.into(),
                content: "bad".into(),
            },
        ] {
            assert!(matches!(local(op).await, Op::Error { .. }));
        }
    }
    let path = "src/new.txt".to_owned();
    let content = "new text\n".to_owned();
    let Op::LocalFsDiffPreview {
        revision,
        unified_diff,
        ..
    } = local(Op::LocalFsDiff {
        workspace: w.clone(),
        path: path.clone(),
        content: content.clone(),
    })
    .await
    else {
        panic!("missing diff")
    };
    assert!(unified_diff.contains("+new text"));
    let write = Op::LocalFsWrite {
        revision,
        workspace: w.clone(),
        path: path.clone(),
        content: content.clone(),
    };
    assert!(matches!(
        run(&node, Origin::Hub, write.clone()).await,
        Op::Error { .. }
    ));
    assert!(!a.join("src").exists());
    assert_eq!(local(write.clone()).await, Op::Ack);
    assert!(
        matches!(local(write).await, Op::Error { .. }),
        "stale preview reused"
    );
    assert_eq!(
        local(Op::LocalWorkspaceRead {
            workspace: w.clone(),
            path
        })
        .await,
        Op::LocalFsContent {
            content,
            truncated: false
        }
    );
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let exec = |cmd: &str, ms| Op::LocalExec {
            workspace: w.clone(),
            command: cmd.into(),
            timeout_ms: ms,
        };
        assert!(matches!(
            run(&node, Origin::Hub, exec("echo bad", None)).await,
            Op::Error { .. }
        ));
        #[cfg(target_os = "macos")]
        {
            // Check the sandbox policy without attempting to mutate any installed tool.
            let check = local(exec(
                "command -v sh && head -c 1 /dev/urandom >/dev/null && head -c 1 /dev/random >/dev/null && \
                 case $PATH in /opt/homebrew/bin:/usr/local/bin:*) echo ready;; *) exit 1;; esac",
                None,
            )).await;
            assert!(
                matches!(&check,Op::LocalExecOutput{stdout,exit_code:Some(0),..} if stdout.contains("ready")),
                "{check:?}"
            );
            if ["/opt/homebrew/bin/rg", "/usr/local/bin/rg"]
                .iter()
                .any(|p| std::path::Path::new(p).is_file())
            {
                let rg = local(exec("rg --version", None)).await;
                assert!(
                    matches!(&rg,Op::LocalExecOutput{stdout,exit_code:Some(0),..} if stdout.contains("ripgrep")),
                    "{rg:?}"
                );
            }
        }
        let result = local(exec(
            "cat src/new.txt; cat ../bot_b/secret; echo bad > ../bot_b/secret",
            None,
        ))
        .await;
        if cfg!(target_os = "linux") && !std::path::Path::new("/usr/bin/bwrap").exists() {
            assert!(matches!(result, Op::Error { .. }));
            return;
        }
        assert!(
            matches!(&result,Op::LocalExecOutput{stdout,exit_code:Some(n),timed_out:false,..} if stdout=="new text\n"&&*n!=0),
            "{result:?}"
        );
        assert_eq!(fs::read_to_string(b.join("secret")).unwrap(), "private");
        assert!(matches!(
            local(exec("sleep 5", Some(50))).await,
            Op::LocalExecOutput {
                timed_out: true,
                ..
            }
        ));
        // The sandbox still cuts at 256 KiB (65536 records) before compression.
        assert!(
            matches!(local(exec("yes abc | head -c 400000",None)).await,Op::LocalExecOutput{stdout,stderr,..} if stdout=="abc\n[... repeated 65535 times]\n" && stderr.is_empty())
        );
        let op=local(exec(r#"i=0; while [ $i -lt 250 ]; do echo "test sample_$i ... ok"; i=$((i+1)); done; echo 'FAILED at tests.rs:42'"#,None)).await;
        assert!(
            matches!(op,Op::LocalExecOutput{stdout,..} if stdout.contains("250 passing tests") && stdout.contains("FAILED at tests.rs:42"))
        );
        assert!(
            matches!(local(Op::TokenSavingsQuery).await,Op::TokenSavingsState{snapshot} if snapshot.saved_tool_tokens>1000)
        );
        assert!(
            std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(&a)
                .status()
                .unwrap()
                .success()
        );
        let status = local(Op::LocalWorkspaceGit { workspace: w }).await;
        assert!(
            matches!(&status,Op::LocalExecOutput{stdout,exit_code:Some(0),..} if stdout.contains("src")),
            "{status:?}"
        );
    }
}

#[tokio::test]
async fn workspace_rules_loads_soul_user_memory_identity_agents_claude_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let ws = root.join("muse_bot");
    fs::create_dir(&ws).unwrap();
    let expected = [
        ("SOUL.md", "Warm companion soul"),
        ("USER.md", "Owner prefers Rust"),
        ("MEMORY.md", "Remember dark titanium theme"),
        ("IDENTITY.md", "Identity block"),
        ("AGENTS.md", "Agent rules block"),
        ("CLAUDE.md", "Claude notes block"),
    ];
    for (name, body) in expected {
        fs::write(ws.join(name), body).unwrap();
    }
    let mut cfg = NodeConfig::default();
    cfg.allowed_roots = vec![root];
    let node = NodeHandle::new(cfg).unwrap();
    let reply = node
        .request(
            Origin::Local,
            ControlFrame {
                id: "rules".into(),
                target_node_id: None,
                payload: Op::LocalWorkspaceRules {
                    workspace: ws.to_string_lossy().into_owned(),
                },
            },
        )
        .await;
    let Packet::Control(frame) = reply else {
        panic!("expected control frame");
    };
    let Op::LocalWorkspaceRulesLoaded {
        files,
        combined_prompt,
    } = frame.payload
    else {
        panic!("expected LocalWorkspaceRulesLoaded, got {:?}", frame.payload);
    };
    assert_eq!(
        files,
        vec![
            "SOUL.md",
            "USER.md",
            "MEMORY.md",
            "IDENTITY.md",
            "AGENTS.md",
            "CLAUDE.md",
        ]
    );
    let mut last_idx = 0usize;
    for (name, body) in expected {
        let header = format!("# {name}");
        let pos = combined_prompt
            .find(&header)
            .unwrap_or_else(|| panic!("missing {header}"));
        assert!(pos >= last_idx, "{header} appeared out of order");
        assert!(combined_prompt.contains(body), "missing body for {name}");
        last_idx = pos;
    }
}
