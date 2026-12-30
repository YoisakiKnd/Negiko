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
