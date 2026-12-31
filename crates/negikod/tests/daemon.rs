use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    time::timeout,
};

fn cli(config: &Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_negikod"));
    cmd.arg("--config").arg(config).kill_on_drop(true);
    cmd
}
#[cfg(unix)]
#[tokio::test]
async fn exec_dehydrates_both_streams_and_preserves_failure() {
    let dir = tempfile::tempdir().unwrap();
    let output=cli(dir.path()).args(["exec","--budget","100","--","sh","-c",r#"i=0; while [ $i -lt 250 ]; do echo "test example_$i ... ok"; i=$((i+1)); done; echo 'panic: broken' >&2; exit 37"#]).output().await.unwrap();
    assert_eq!(output.status.code(), Some(37));
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(
        text.contains("250 passing tests") && text.contains("panic: broken"),
        "{text}"
    );
    let s = negiko_node::savings::cumulative(dir.path()).unwrap();
    assert!(s.saved_tool_tokens > 1000);
    negiko_node::savings::append(dir.path(), s.clone()).unwrap();
    let stats = cli(dir.path()).arg("tok-stats").output().await.unwrap();
    assert!(
        String::from_utf8(stats.stdout)
            .unwrap()
            .contains(&format!("saved: {}", 2 * s.saved_tool_tokens))
    );
}

#[cfg(unix)]
#[tokio::test]
async fn concurrent_wrappers_preserve_unterminated_lines_and_merge_stats() {
    let dir = tempfile::tempdir().unwrap();
    let mut children = Vec::new();
    for _ in 0..4 {
        children.push(
            cli(dir.path())
                .args(["exec", "--", "sh", "-c", "printf 'hello'"])
                .stdout(Stdio::piped())
                .spawn()
                .unwrap(),
        );
    }
    for child in children {
        let out = child.wait_with_output().await.unwrap();
        assert!(out.status.success());
        assert_eq!(out.stdout, b"hello");
    }
    assert_eq!(
        negiko_node::savings::cumulative(dir.path())
            .unwrap()
            .raw_tool_tokens,
        4 * negiko_toksave::estimate_tokens("hello")
    );
}

async fn status(config: &Path) -> String {
    let output = cli(config).arg("status").output().await.unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout).unwrap()
}
#[tokio::test]
async fn daemon_reports_live_endpoint_locks_instance_and_rejects_public_listeners() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("node.toml");
    std::fs::write(&config, "node_name='probe'\nsecurity_mode='local_only'\n").unwrap();
    assert!(status(dir.path()).await.contains("stopped"));
    let invalid = cli(&config)
        .args(["start", "--listen", "0.0.0.0:0"])
        .output()
        .await
        .unwrap();
    assert!(!invalid.status.success());
    let mut child = cli(&config)
        .args(["start", "--listen", "127.0.0.1:0"])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap()).lines();
    let line = timeout(Duration::from_secs(5), stdout.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let url = line.strip_prefix("negikod listening on ").unwrap();
    assert!(url.starts_with("ws://127.0.0.1:") && url.ends_with("/ws"));
    assert!(status(&config).await.contains(&format!("running: {url}")));
    let another = timeout(Duration::from_secs(5), cli(&config).arg("start").output())
        .await
        .unwrap()
        .unwrap();
    assert!(!another.status.success());
    child.kill().await.unwrap();
    assert!(status(&config).await.contains("stopped"));
}

#[tokio::test]
async fn first_run_and_disabled_hub_never_dial_saved_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("new");
    assert!(status(&root).await.contains("unpaired"));
    assert!(root.join("node.toml").is_file());
    std::fs::write(root.join("node.toml"), "[hub]\nenabled=false").unwrap();
    let trap = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::fs::write(
        root.join("credentials.toml"),
        format!(
            "node_id='n'\ndevice_token='private'\nbridge_ws_url='ws://{}/bridge'",
            trap.local_addr().unwrap()
        ),
    )
    .unwrap();
    let mut child = cli(&root)
        .arg("start")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap()).lines();
    assert!(
        timeout(Duration::from_secs(5), out.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .contains("listening")
    );
    assert!(
        timeout(Duration::from_millis(500), trap.accept())
            .await
            .is_err()
    );
    assert!(child.try_wait().unwrap().is_none());
    child.kill().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn vscode_and_code_share_safe_launcher_and_macos_bundle_fallback() {
    use futures_util::{SinkExt, StreamExt};
    use std::{fs, os::unix::fs::PermissionsExt};
    use tokio_tungstenite::{connect_async, tungstenite::Message};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let target = root.join("with space.txt");
    fs::write(&target, "").unwrap();
    fs::write(root.join("node.toml"), format!("allowed_roots=[{root:?}]")).unwrap();
    let log = root.join("args");
    // Isolate the daemon's PATH, not the test runner's. The two small programs
    // capture the real argv without starting an editor on the test machine.
    for name in ["code", "open"] {
        let script = root.join(name);
        fs::write(
            &script,
            "#!/bin/sh\nprintf '%s\\n' \"$0\" \"$@\" > \"$LOG\"\n",
        )
        .unwrap();
        fs::set_permissions(script, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let mut child = cli(&root)
        .arg("start")
        .env("PATH", &root)
        .env("LOG", &log)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap()).lines();
    let line = timeout(Duration::from_secs(5), out.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let (mut ws, _) = connect_async(line.strip_prefix("negikod listening on ").unwrap())
        .await
        .unwrap();
    let mut cases = vec![("vscode", None), ("code", None)];
    if cfg!(target_os = "macos") {
        cases.extend([
            ("vscode", Some("Visual Studio Code")),
            ("cursor", Some("Cursor")),
            ("zed", Some("Zed")),
        ]);
    }
    for (app, bundle) in cases {
        if bundle.is_some() && root.join("code").exists() {
            fs::remove_file(root.join("code")).unwrap();
        }
        let request = serde_json::json!({"id":"app","payload":{"op":"local.open_app","app":app,"target":target,"line":4,"column":9}});
        ws.send(Message::Text(request.to_string().into()))
            .await
            .unwrap();
        let response = timeout(Duration::from_secs(5), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let reply: serde_json::Value = serde_json::from_str(response.to_text().unwrap()).unwrap();
        assert_eq!(reply["payload"]["op"], "ack", "{reply}");
        let expected = match bundle {
            Some(name) => format!(
                "{}\n-a\n{name}\n{}\n",
                root.join("open").display(),
                target.display()
            ),
            None => format!(
                "{}\n--goto\n{}:4:9\n",
                root.join("code").display(),
                target.display()
            ),
        };
        timeout(Duration::from_secs(3), async {
            while fs::read_to_string(&log).ok().as_ref() != Some(&expected) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        fs::remove_file(&log).unwrap();
    }
    child.kill().await.unwrap();
}
