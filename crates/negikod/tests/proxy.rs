use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{ControlFrame, ControlOp as Op, McpServerDefinition, McpTransport};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};
fn server(dir: &Path) -> McpServerDefinition {
    McpServerDefinition {
        id: "proxy".into(),
        label: "proxy".into(),
        enabled: true,
        transport: McpTransport::Stdio {
            command: env!("CARGO_BIN_EXE_negikod").into(),
            args: vec![
                "--config".into(),
                dir.display().to_string(),
                "mcp-proxy".into(),
            ],
            env: Default::default(),
        },
    }
}
async fn request(node: &NodeHandle, payload: Op) -> Op {
    let Packet::Control(f) = node
        .request(
            Origin::Local,
            ControlFrame {
                id: "q".into(),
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
async fn tool(node: &NodeHandle, name: &str, arguments: Value, expected_error: bool) -> String {
    let reply = request(
        node,
        Op::LocalMcpToolCall {
            server_id: "proxy".into(),
            tool_name: name.into(),
            arguments,
        },
    )
    .await;
    let Op::LocalMcpToolResult { content, is_error } = reply else {
        panic!("{reply:?}")
    };
    assert_eq!(is_error, expected_error, "{content}");
    content
}
#[tokio::test]
async fn actual_proxy_session_and_breaker() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let mut broken = server(dir);
    let McpTransport::Stdio { command, .. } = &mut broken.transport else {
        panic!()
    };
    *command = dir.join("missing").display().to_string();
    let node = NodeHandle::new(NodeConfig {
        mcp_servers: vec![broken],
        ..Default::default()
    })
    .unwrap();
    let list = Op::LocalMcpToolsList {
        server_id: Some("proxy".into()),
    };
    for _ in 0..3 {
        assert!(
            matches!(request(&node,list.clone()).await,Op::Error{message,..} if message.contains("spawn MCP"))
        );
    }
    assert!(
        matches!(request(&node,list.clone()).await,Op::Error{message,..} if message.contains("circuit open"))
    );
    assert!(
        matches!(request(&node,Op::LocalMcpProbe{server_id:"proxy".into()}).await,Op::Error{message,..} if message.contains("spawn MCP"))
    );
    for _ in 0..2 {
        request(&node, list.clone()).await;
    }
    assert!(matches!(
        request(
            &node,
            Op::LocalMcpUpsert {
                server: server(dir)
            }
        )
        .await,
        Op::LocalConfigState { .. }
    ));
    let reply = request(&node, list).await;
    let Op::LocalMcpTools { tools } = reply else {
        panic!("{reply:?}")
    };
    assert_eq!(
        tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(),
        [
            "browser_act",
            "browser_batch",
            "browser_close",
            "browser_open",
            "browser_screenshot",
            "browser_snapshot",
            "computer_batch",
            "computer_close",
            "computer_doctor",
            "computer_list_apps",
            "computer_screenshot",
            "computer_snapshot",
            "toksave_exec",
            "toksave_read",
            "toksave_stats"
        ]
    );
    let doctor: Value =
        serde_json::from_str(&tool(&node, "computer_doctor", json!({}), false).await).unwrap();
    assert_eq!(doctor["platform"], std::env::consts::OS);
    assert!(doctor["ax_trusted"].is_boolean());
    assert!(
        tool(
            &node,
            "computer_batch",
            json!({"allow":true,"steps":[]}),
            true
        )
        .await
        .contains("unknown computer tool field")
    );
    assert!(
        tool(
            &node,
            "browser_open",
            json!({"url":"http://169.254.169.254/"}),
            true
        )
        .await
        .contains("blocked")
    );
    assert!(
        tool(
            &node,
            "browser_open",
            json!({"url":"http://127.0.0.1/","allow_private_network":true}),
            true
        )
        .await
        .contains("unknown browser tool field")
    );
    let path = dir.join("source.rs");
    let mut lines: Vec<_> = (1..=400)
        .map(|i| format!("    // implementation detail {i}\n"))
        .collect();
    lines[199] = "pub fn test() {}\n".into();
    let original = lines.concat();
    fs::write(&path, &original).unwrap();
    let read = json!({"path":path});
    let first = tool(&node, "toksave_read", read.clone(), false).await;
    assert!(first.contains("L200: pub fn test()"));
    let second = tool(&node, "toksave_read", read, false).await;
    assert!(second.contains("unchanged since turn #1"));
    let ratio = 1.
        - negiko_toksave::estimate_tokens(&second) as f64
            / negiko_toksave::estimate_tokens(&original) as f64;
    println!("proxy reread: {:.2}% savings", ratio * 100.);
    assert!(ratio > 0.90);
    assert_eq!(
        tool(
            &node,
            "toksave_read",
            json!({"path":path,"start_line":200,"end_line":200}),
            false
        )
        .await,
        lines[199]
    );
    assert_eq!(
        tool(
            &node,
            "toksave_read",
            json!({"path":path,"force_full":true}),
            false
        )
        .await,
        original
    );
    #[cfg(unix)]
    {
        let out=tool(&node,"toksave_exec",json!({"command":"sh","args":["-c","i=0; while [ $i -lt 100 ]; do echo test example ... ok; i=$((i+1)); done; echo FAILED >&2; exit 39"],"cwd":dir}),true).await;
        assert!(
            out.contains("100 passing tests")
                && out.contains("FAILED")
                && out.contains("exit_code: 39")
        );
    }
    let stats: Value =
        serde_json::from_str(&tool(&node, "toksave_stats", json!({}), false).await).unwrap();
    assert_eq!(stats["session"]["dedup_hits"], 1);
    assert_eq!(stats["cumulative"]["dedup_hits"], 1);
}
#[test]
fn isolated_user_service_lifecycle() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("launch agents");
    let invoke = |action: &str, dry: bool| {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_negikod"));
        cmd.arg("--config")
            .arg(tmp.path().join("config & space"))
            .arg("service")
            .arg(action)
            .arg("--service-dir")
            .arg(&dir);
        if dry {
            cmd.arg("--dry-run");
        }
        let out = cmd.output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    assert!(invoke("install", true).contains("Managed by negikod"));
    assert!(!dir.exists());
    invoke("install", false);
    assert!(invoke("status", false).starts_with("installed:"));
    let path = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains("Managed by negikod"));
    #[cfg(target_os = "macos")]
    {
        assert!(text.contains("config &amp; space"));
        assert!(
            Command::new("plutil")
                .arg("-lint")
                .arg(&path)
                .status()
                .unwrap()
                .success()
        );
    }
    #[cfg(target_os = "linux")]
    assert!(text.contains("WantedBy=default.target"));
    invoke("uninstall", true);
    assert!(path.exists());
    invoke("uninstall", false);
    assert!(!path.exists());
    assert!(invoke("status", false).starts_with("not installed"));
}
