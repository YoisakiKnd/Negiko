#![forbid(unsafe_code)]
use negiko_node::{
    NodeHandle, Origin, Packet,
    config::{ConfigPaths, NodeConfig},
};
use negiko_protocol::ControlFrame;
use serde_json::{Value, json};
use std::{fs, path::Path};
use tempfile::tempdir;

fn config(root: &Path) -> NodeConfig {
    NodeConfig {
        allowed_roots: vec![root.into()],
        ..Default::default()
    }
}
async fn send(node: &NodeHandle, origin: Origin, payload: Value) -> Value {
    let frame: ControlFrame =
        serde_json::from_value(json!({"id":"studio","payload":payload})).unwrap();
    let Packet::Control(reply) = node.request(origin, frame).await else {
        panic!("expected control reply")
    };
    assert_eq!(reply.id, "studio");
    serde_json::to_value(reply.payload).unwrap()
}
async fn rpc(node: &NodeHandle, payload: Value) -> Value {
    let result = send(node, Origin::Local, payload).await;
    assert_ne!(result["op"], "error", "{result}");
    result
}

#[tokio::test]
async fn provider_plan_is_validated_and_cannot_supply_runtime_fields_or_shell_commands() {
    use axum::{Json, Router, routing::post};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let router = Router::new().route("/v1/chat/completions", post(|Json(body):Json<Value>| async move {
        let mut tasks = json!([
            {"id":"build","title":"Build","prompt":"Build API","verify_command":"untrusted","isolate_worktree":false,"status":"merged"},
            {"id":"check","title":"Check","prompt":"Test API","depends_on":["build"]}
        ]);
        if body["model"] == "bad" {tasks[0]["depends_on"]=json!(["check"]);}
        let data=json!({"choices":[{"delta":{"content":tasks.to_string()}}]});
        let finish=json!({"choices":[{"delta":{},"finish_reason":"stop"}]});
        ([("content-type","text/event-stream")],format!("data: {data}\n\ndata: {finish}\n\ndata: [DONE]\n\n"))
    }));
    let server = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    let tmp = tempdir().unwrap();
    let mut cfg = config(tmp.path());
    cfg.providers.push(serde_json::from_value(json!({"provider_id":"mock","display_name":"LLM","scope":"local","protocol":"openai_completions","api_key":"dummy","base_url":endpoint,"models":[{"id":"good"},{"id":"bad"}]})).unwrap());
    let node = NodeHandle::new(cfg).unwrap();
    for (model, first) in [("good", "build"), ("bad", "T1")] {
        let plan=rpc(&node,json!({"op":"missions.plan_ai","workspace_dir":tmp.path(),"goal":"Ship API","provider_id":"mock","model":model,"preferred_agents":["mock-pi"]})).await;
        let tasks = &plan["mission"]["tasks"];
        assert_eq!(tasks[0]["id"], first, "{plan}");
        assert_eq!(tasks[1]["depends_on"], json!([first]));
        assert_eq!(tasks[0]["status"], "pending");
        assert_eq!(tasks[0]["agent"], "mock-pi");
        assert_eq!(tasks[0]["isolate_worktree"], true);
        assert!(tasks[0]["verify_command"].is_null());
    }
    server.abort();
}

#[tokio::test]
async fn offline_plans_persist_and_reject_invalid_graphs_and_remote_access() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let mut cfg = config(root);
    cfg.paths = Some(ConfigPaths::resolve(Some(root.join("data"))).unwrap());
    let n = NodeHandle::new(cfg.clone()).unwrap();
    let plan = json!({"op":"missions.plan_ai","workspace_dir":root,"provider_id":"offline","goal":"Create UI;Implement API","preferred_agents":["a","b"]});
    let mut board = rpc(&n, plan.clone()).await["mission"].clone();
    assert_eq!(board["status"], "draft");
    assert_eq!(board["max_parallel"], 3);
    assert_eq!(board["tasks"][1]["agent"], "b");
    assert_eq!(board["tasks"][2]["depends_on"], json!(["T1", "T2"]));
    assert!(root.join("data/missions.json").exists());
    drop(n);
    let n = NodeHandle::new(cfg).unwrap();
    assert_eq!(
        rpc(&n, json!({"op":"missions.list","workspace_dir":root})).await["missions"][0],
        board
    );
    for dependency in ["T3", "nonexistent"] {
        board["tasks"][0]["depends_on"] = json!([dependency]);
        let reply = send(
            &n,
            Origin::Local,
            json!({"op":"missions.upsert","mission":board}),
        )
        .await;
        assert_eq!(reply["op"], "error");
        if dependency == "T3" {
            assert!(reply["message"].as_str().unwrap().contains("cycle"));
        }
    }
    board["tasks"][0]["depends_on"] = json!([]);
    board["tasks"][0]["worktree_path"] = json!(root);
    board["tasks"][0]["status"] = json!("review");
    for (input, expected) in [(0, 1), (99, 6)] {
        board["max_parallel"] = json!(input);
        let saved = rpc(&n, json!({"op":"missions.upsert","mission":board})).await;
        assert_eq!(saved["mission"]["max_parallel"], expected);
        assert!(saved["mission"]["tasks"][0]["worktree_path"].is_null());
        assert_eq!(saved["mission"]["tasks"][0]["status"], "pending");
    }
    let cloud = NodeHandle::cloud_workspace(root.to_owned()).unwrap();
    for op in [
        plan,
        json!({"op":"missions.list"}),
        json!({"op":"ssh.daemon_probe","ssh_host_id":"unknown"}),
        json!({"op":"preview.resolve_element","workspace_dir":root,"tag":"div"}),
    ] {
        assert_eq!(send(&n, Origin::Hub, op.clone()).await["op"], "error");
        assert_eq!(send(&cloud, Origin::Local, op).await["op"], "error");
    }
    assert_eq!(
        rpc(&n, json!({"op":"missions.delete","mission_id":board["id"]})).await["missions"],
        json!([])
    );
}

#[tokio::test]
async fn preview_prioritizes_locations_and_exact_dom_literals_without_leaving_root() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("ui");
    fs::create_dir_all(root.join("src")).unwrap();
    for (name, body) in [
        (
            "Index.tsx",
            "  <button testID=\"signup\" className=\"btn signup-cta\">Join now</button>  ",
        ),
        ("Login.tsx", "<button id = {'login'}>Join now</button>"),
        ("Other.vue", "<button class='other-cta'>Join now</button>"),
        ("View.rs", "let label = \"Join now\";"),
    ] {
        fs::write(root.join("src").join(name), format!("// source\n{body}\n")).unwrap();
    }
    for skip in [".git", "target", "node_modules", ".nsh"] {
        fs::create_dir(root.join(skip)).unwrap();
        fs::write(root.join(skip).join("secret.ts"), "<div id='hidden'>").unwrap();
    }
    fs::write(tmp.path().join("outside.tsx"), "<div id='hidden'>").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(tmp.path().join("outside.tsx"), root.join("link.tsx")).unwrap();
    fs::write(
        root.join("huge.html"),
        format!("<div id='hidden'>{}", "a".repeat(512 * 1024)),
    )
    .unwrap();
    let n = NodeHandle::new(config(&root)).unwrap();
    for (mut pick, expected) in [
        (json!({"element_id":"signup"}), "src/Index.tsx"),
        (json!({"element_id":"login"}), "src/Login.tsx"),
        (json!({"classes":["signup-cta"]}), "src/Index.tsx"),
        (json!({"classes":["other-cta"]}), "src/Other.vue"),
        (
            json!({"text":"Join now","element_id":"signup","data_source":"src/View.rs:2"}),
            "src/View.rs",
        ),
        (json!({"text":"Join now"}), "src/Index.tsx"),
        (
            json!({"element_id":"hidden","data_source":"../outside.tsx:1"}),
            "",
        ),
        (
            json!({"element_id":"hidden","data_source":"link.tsx:1"}),
            "",
        ),
        (json!({"classes":["signup"],"text":"Join"}), ""),
    ] {
        pick["op"] = json!("preview.resolve_element");
        pick["workspace_dir"] = json!(root);
        pick["tag"] = json!("button");
        let res = rpc(&n, pick.clone()).await;
        let context = &res["context"];
        let files = context["matched_files"].as_array().unwrap();
        if expected.is_empty() {
            assert!(files.is_empty(), "{res}");
            continue;
        }
        assert_eq!(files[0]["path"], expected, "{res}");
        assert_eq!(files[0]["line"], 2);
        let snippet = files[0]["snippet"].as_str().unwrap();
        assert_eq!(snippet, snippet.trim());
        if pick["text"] == "Join now" {
            assert_eq!(files.len(), 3);
        }
        assert!(
            context["prompt_snippet"]
                .as_str()
                .unwrap()
                .contains(&format!("{expected}:2"))
        );
    }
    assert_eq!(
        send(
            &n,
            Origin::Local,
            json!({"op":"preview.resolve_element","workspace_dir":tmp.path(),"tag":"div"})
        )
        .await["op"],
        "error"
    );
}

#[cfg(unix)]
fn script(file: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(file, format!("#!/bin/sh\nset -eu\n{body}\n")).unwrap();
    fs::set_permissions(file, fs::Permissions::from_mode(0o700)).unwrap();
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tokio::test]
async fn isolated_pi_dag_pauses_verifies_retries_and_merges_on_main() {
    use negiko_node::config::AgentConfig;
    use negiko_protocol::{AgentDriver, ControlOp as Op};
    use std::{process::Command, time::Duration};
    use tokio::time::timeout;
    if cfg!(target_os = "linux") && !Path::new("/usr/bin/bwrap").exists() {
        return;
    }
    let tmp = tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let repo = dir.join("repo");
    fs::create_dir(&repo).unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    git(&["init", "-b", "main"]);
    git(&["config", "user.email", "tester@example.invalid"]);
    git(&["config", "user.name", "Mission Test"]);
    git(&["config", "commit.gpgsign", "false"]);
    fs::write(repo.join("one"), "old\n").unwrap();
    git(&["add", "one"]);
    git(&["commit", "-m", "base"]);
    let cli = dir.join("fake-pi");
    // Both initial turns must reach the barrier in different worktrees. A
    // serialized runner cannot produce either task's output before timeout.
    script(
        &cli,
        r#"
while IFS= read -r request; do
  id=$(printf '%s' "$request" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
  printf '{"id":"%s","type":"response","success":true,"data":{}}\n' "$id"
  case "$request" in *'"type":"prompt"'*)
    echo '{"type":"agent_start"}'
    case "$request" in
      *FIRST*) echo "$PWD" >"$GATE/first";;
      *SECOND*) echo "$PWD" >"$GATE/second";;
    esac
    until test -f "$GATE/first" && test -f "$GATE/second" && test -f "$GATE/go"; do sleep 0.03; done
    case "$request" in
      *FIRST*) printf 'new\nextra\n' >one;;
      *SECOND*) echo two >two;;
      *THIRD*) cat one two >three;;
    esac
    echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"finished"}}'
    echo '{"type":"agent_settled"}'
  esac
done
"#,
    );
    let mut cfg = config(&repo);
    cfg.acp_agents.insert(
        "mock".into(),
        AgentConfig {
            tui_command: None,
            tui_args: vec![],
            driver: AgentDriver::PiRpc,
            command: cli.to_string_lossy().into_owned(),
            args: vec![],
            label: "mock".into(),
            env: [("GATE".into(), dir.to_string_lossy().into_owned())].into(),
        },
    );
    let node = NodeHandle::new(cfg).unwrap();
    let mut events = node.subscribe();
    let board = json!({"id":"board","title":"Test","goal":"integration","workspace_dir":repo,"max_parallel":2,"base_branch":"main","tasks":[
        {"id":"T1","title":"one","prompt":"FIRST","agent":"mock","verify_command":"test -f one && ! cat ../../../one && echo confined"},
        {"id":"T2","title":"two","prompt":"SECOND","agent":"mock","verify_command":"echo deliberate failure >&2; exit 7"},
        {"id":"T3","title":"three","prompt":"THIRD","agent":"mock","depends_on":["T1","T2"],"verify_command":"grep -q extra three && grep -q two three"}
    ]});
    rpc(&node, json!({"op":"missions.upsert","mission":board})).await;
    let start = json!({"op":"missions.start","mission_id":"board"});
    let started = rpc(&node, start.clone()).await;
    assert_eq!(started["mission"]["tasks"][2]["status"], "pending");
    timeout(Duration::from_secs(15), async {
        while !dir.join("first").exists() || !dir.join("second").exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_ne!(
        fs::read_to_string(dir.join("first")).unwrap(),
        fs::read_to_string(dir.join("second")).unwrap()
    );
    let paused = rpc(&node, json!({"op":"missions.pause","mission_id":"board"})).await;
    assert_eq!(paused["mission"]["status"], "paused");
    assert_eq!(
        send(
            &node,
            Origin::Local,
            json!({"op":"missions.delete","mission_id":"board"})
        )
        .await["op"],
        "error"
    );
    fs::write(dir.join("go"), "").unwrap();
    let mut saw_verify = false;
    timeout(Duration::from_secs(15), async {
        loop {
            let Packet::Control(f) = events.recv().await.unwrap() else {
                continue;
            };
            if let Op::MissionsEvent { mission } = f.payload {
                use negiko_protocol::MissionTaskStatus::*;
                saw_verify |= mission.tasks.iter().any(|t| t.status == Verifying);
                if mission.tasks[..2]
                    .iter()
                    .all(|t| matches!(t.status, Review | Failed))
                {
                    assert_eq!(mission.tasks[2].status, Pending);
                    break;
                }
            }
        }
    })
    .await
    .unwrap();
    assert!(saw_verify);
    let mut failed = rpc(&node, start).await["mission"].clone();
    assert_eq!(failed["status"], "failed", "{failed}");
    let first = &failed["tasks"][0];
    assert_eq!(first["verify_passed"], true, "{failed}");
    assert!(
        first["verify_output"]
            .as_str()
            .unwrap()
            .contains("confined")
    );
    assert_eq!(first["diff_additions"], 2);
    assert_eq!(first["diff_deletions"], 1);
    assert_eq!(first["changed_files"], json!(["one"]));
    assert_eq!(first["summary_text"], "finished");
    assert_eq!(failed["tasks"][1]["verify_passed"], false);
    assert!(
        failed["tasks"][1]["verify_output"]
            .as_str()
            .unwrap()
            .contains("deliberate failure")
    );
    assert_eq!(failed["tasks"][2]["status"], "skipped");
    assert_eq!(fs::read_to_string(repo.join("one")).unwrap(), "old\n");
    failed["tasks"][1]["verify_command"] = json!("test -f two");
    rpc(&node, json!({"op":"missions.upsert","mission":failed})).await;
    rpc(
        &node,
        json!({"op":"missions.task_retry","mission_id":"board","task_id":"T2"}),
    )
    .await;
    let done = timeout(Duration::from_secs(20), async {
        loop {
            let b = rpc(&node, json!({"op":"missions.list"})).await["missions"][0].clone();
            if b["status"] != "running" {
                break b;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(done["status"], "completed", "{done}");
    assert_eq!(
        done["tasks"][1]["worktree_path"],
        failed["tasks"][1]["worktree_path"]
    );
    assert_ne!(
        done["tasks"][1]["session_id"],
        failed["tasks"][1]["session_id"]
    );
    assert_eq!(done["tasks"][2]["changed_files"], json!(["three"]));
    for (i, id) in ["T1", "T2", "T3"].iter().enumerate() {
        let remove = i < 2;
        let merged = rpc(
            &node,
            json!({
                "op":"missions.task_merge", "mission_id":"board", "task_id":id,
                "remove_worktree":remove
            }),
        )
        .await;
        assert_eq!(merged["mission"]["tasks"][i]["status"], "merged");
        assert_eq!(
            Path::new(done["tasks"][i]["worktree_path"].as_str().unwrap()).exists(),
            !remove
        );
    }
    rpc(
        &node,
        json!({"op":"missions.delete","mission_id":"board","cleanup_worktrees":true}),
    )
    .await;
    assert!(!Path::new(done["tasks"][2]["worktree_path"].as_str().unwrap()).exists());
    assert_eq!(git(&["branch", "--show-current"]).trim(), "main");
    assert_eq!(
        fs::read_to_string(repo.join("three")).unwrap(),
        "new\nextra\ntwo\n"
    );
    assert_eq!(git(&["status", "--porcelain"]), "");
}

#[cfg(unix)]
#[tokio::test]
async fn ssh_probe_and_deploy_keep_the_vault_token_off_argv_and_replies() {
    use std::os::unix::fs::PermissionsExt;
    // Only the child gets the SSH override; no unsafe process-global env writes.
    let Ok(home) = std::env::var("NEGIKO_MOCK_REMOTE_HOME") else {
        let tmp = tempdir().unwrap();
        let ssh = tmp.path().join("ssh");
        script(
            &ssh,
            r#"
export HOME="$NEGIKO_MOCK_REMOTE_HOME"
export PATH="$HOME/.local/bin:/usr/bin:/bin"
test -x "$SSH_ASKPASS"
printf '%s\n' "$@" >>"$HOME/argv"
for arg do cmd=$arg; done
if test -e "$HOME/fail"; then cat "$HOME/.config/negiko/credentials.toml" >&2; exit 1; fi
exec /bin/sh -c "$cmd"
"#,
        );
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "ssh_probe_and_deploy_keep_the_vault_token_off_argv_and_replies",
                "--nocapture",
            ])
            .env("NEGIKO_MOCK_REMOTE_HOME", tmp.path())
            .env("NEGIKO_TEST_SSH_PROGRAM", &ssh)
            .status()
            .unwrap();
        assert!(result.success());
        return;
    };
    let home = Path::new(&home);
    let bin = home.join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    script(&bin.join("pgrep"), r#"test -f "$HOME/running""#);
    script(&bin.join("systemctl"), "exit 1");
    let mut cfg = config(home);
    cfg.ssh_hosts.push(
        serde_json::from_value(json!({"id":"node_123","host":"mock","label":"SSH"})).unwrap(),
    );
    let n = NodeHandle::new(cfg).unwrap();
    let deploy = json!({"op":"ssh.daemon_deploy","ssh_host_id":"node_123"});
    let missing = rpc(&n, deploy.clone()).await;
    assert_eq!(missing["status"]["negikod_installed"], false);
    assert!(
        missing["status"]["detail"]
            .as_str()
            .unwrap()
            .contains("cargo_install")
    );
    script(
        &bin.join("negikod"),
        r#"
case "$1" in
 --version) echo 'negikod 1.2.3'; if test -f "$HOME/running"; then echo 'version=TEST_NODE_SECRET_42'; fi;;
 start) touch "$HOME/running";;
 service) test "$2" = install; touch "$HOME/service" "$HOME/running";;
 *) exit 1;;
esac
"#,
    );
    let probe = rpc(
        &n,
        json!({"op":"ssh.daemon_probe","ssh_host_id":"node_123"}),
    )
    .await;
    assert_eq!(probe["status"]["negikod_version"], "negikod 1.2.3");
    assert_eq!(probe["status"]["daemon_running"], false);
    assert!(
        probe["status"]["arch"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
    );
    let token = "TEST_NODE_SECRET_42";
    rpc(
        &n,
        json!({"op":"secrets.set","name":"NODE_KEY","value":token}),
    )
    .await;
    let mut deploy = deploy;
    deploy["node_token_secret"] = json!("NODE_KEY");
    deploy["hub_url"] = json!("https://example.invalid");
    let result = rpc(&n, deploy.clone()).await;
    assert_eq!(result["status"]["daemon_running"], true);
    assert!(!result.to_string().contains(token));
    assert!(
        !fs::read_to_string(home.join("argv"))
            .unwrap()
            .contains(token)
    );
    let credentials = home.join(".config/negiko/credentials.toml");
    let creds = fs::read_to_string(&credentials).unwrap();
    assert!(creds.contains(token) && creds.contains("wss://example.invalid/api/v1/bridge"));
    assert_eq!(
        fs::metadata(&credentials).unwrap().permissions().mode() & 0o077,
        0
    );
    assert!(home.join(".negiko/negikod.log").is_file());
    // Both bootstraps use a fake installer and fake service manager. No
    // network, real user services, or actual host credentials are involved.
    let install = r#"cp "$HOME/release" "$HOME/.local/bin/negikod""#;
    script(&home.join(".negiko/install-negikod.sh"), install);
    script(&bin.join("cargo"), install);
    script(&bin.join("systemctl"), "exit 0");
    let paired = json!({"node_id":"issued_by_hub", "device_token":token, "bridge_ws_url":"wss://hub.invalid/api/v1/bridge"});
    rpc(
        &n,
        json!({"op":"secrets.set","name":"PAIR","value":paired.to_string()}),
    )
    .await;
    for method in ["release_script", "cargo_install"] {
        fs::remove_file(home.join("running")).unwrap();
        fs::rename(bin.join("negikod"), home.join("release")).unwrap();
        let result=rpc(&n,json!({"op":"ssh.daemon_deploy","ssh_host_id":"node_123","install_method":method,"node_token_secret":"PAIR"})).await;
        assert_eq!(result["status"]["daemon_running"], true);
        assert!(!result.to_string().contains(token));
        assert!(home.join("service").exists());
        assert!(
            fs::read_to_string(&credentials)
                .unwrap()
                .contains("issued_by_hub")
        );
    }
    fs::write(home.join("fail"), "").unwrap();
    let err = send(&n, Origin::Local, deploy).await;
    assert_eq!(err["op"], "error");
    assert!(!err.to_string().contains(token));
}
