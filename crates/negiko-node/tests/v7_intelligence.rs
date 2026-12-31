#![forbid(unsafe_code)]
use negiko_node::{
    NodeHandle, Origin, Packet,
    config::{ConfigPaths, NodeConfig},
    cron_scheduler::Schedule,
};
use negiko_protocol::{ControlFrame, ControlOp, SecurityMode};
use serde_json::{Value, json};
use std::{fs, path::Path, time::Duration};
use tempfile::tempdir;
use uuid::Uuid;

fn config(dir: &Path) -> NodeConfig {
    let paths = ConfigPaths::resolve(Some(dir.join("data"))).unwrap();
    NodeConfig {
        allowed_roots: vec![dir.to_owned()],
        security_mode: SecurityMode::FullTrust,
        ..paths.load_or_init().unwrap()
    }
}
fn node(dir: &Path) -> NodeHandle {
    NodeHandle::new(config(dir)).unwrap()
}
async fn send(node: &NodeHandle, origin: Origin, request: Value) -> Value {
    let payload = serde_json::from_value(request).unwrap();
    let frame = ControlFrame {
        id: "test".into(),
        target_node_id: None,
        payload,
    };
    let Packet::Control(reply) = node.request(origin, frame).await else {
        panic!("expected a control frame")
    };
    assert_eq!(reply.id, "test");
    serde_json::to_value(reply.payload).unwrap()
}
async fn rpc(node: &NodeHandle, request: Value) -> Value {
    let reply = send(node, Origin::Local, request).await;
    assert_ne!(reply["op"], "error", "{reply}");
    reply
}
async fn reject(node: &NodeHandle, origin: Origin, request: Value) {
    assert_eq!(send(node, origin, request).await["op"], "error");
}

#[tokio::test]
async fn settings_merge_restart_and_toggle() {
    let dir = tempdir().unwrap();
    let n = node(dir.path());
    let initial = rpc(&n, json!({"op":"settings.get"})).await;
    assert_eq!(initial["op"], "settings.state");
    for key in [
        "general",
        "appearance",
        "chat",
        "keybindings",
        "toksave",
        "web_search",
        "network",
    ] {
        assert!(initial["settings"][key].is_object());
    }
    let state=rpc(&n,json!({"op":"settings.patch","patch":{"general":{"keep_awake":true},"appearance":{"theme":"night"}}})).await;
    assert_eq!(state["settings"]["general"]["keep_awake"], true);
    assert_eq!(
        state["settings"]["appearance"]["font_size"],
        initial["settings"]["appearance"]["font_size"]
    );
    reject(
        &n,
        Origin::Local,
        json!({"op":"settings.patch","patch":{"general":null}}),
    )
    .await;
    drop(n);
    let n = node(dir.path());
    assert_eq!(rpc(&n, json!({"op":"settings.get"})).await, state);
    rpc(
        &n,
        json!({"op":"settings.patch","patch":{"general":{"keep_awake":false}}}),
    )
    .await;
    let saved: Value =
        serde_json::from_slice(&fs::read(dir.path().join("data/settings.json")).unwrap()).unwrap();
    assert_eq!(saved["general"]["keep_awake"], false);
    assert_eq!(saved["appearance"]["theme"], "night");
}

#[tokio::test]
async fn skills_crud_and_discovery() {
    // HOME is process-global. Never modify the developer's skills or race other tests.
    let Ok(home) = std::env::var("NEGIKO_TEST_SKILL_HOME") else {
        let home = tempdir().unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "skills_crud_and_discovery", "--nocapture"])
            .env("NEGIKO_TEST_SKILL_HOME", home.path())
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    };
    assert_eq!(std::env::home_dir().unwrap(), Path::new(&home));
    let dir = tempdir().unwrap();
    let n = node(dir.path());
    for base in [
        Path::new(&home).join(".claude"),
        Path::new(&home).join(".codex"),
        dir.path().join(".agents"),
    ] {
        let path = base.join("skills/shared");
        fs::create_dir_all(&path).unwrap();
        fs::write(
            path.join("SKILL.md"),
            "---\nname: Shared\ndescription: >-\n  two\n  lines\n---\nbody",
        )
        .unwrap();
    }
    for name in [
        "../escape",
        "/tmp/escape",
        ".",
        "claude:shared",
        "a b",
        "a/b",
        "",
        &"a".repeat(65),
    ] {
        reject(
            &n,
            Origin::Local,
            json!({"op":"skills.upsert","name":name,"description":"","body":""}),
        )
        .await;
        reject(&n, Origin::Local, json!({"op":"skills.delete","name":name})).await;
    }
    reject(
        &n,
        Origin::Local,
        json!({"op":"skills.list","workspace":home}),
    )
    .await;
    let response=rpc(&n,json!({"op":"skills.upsert","name":"plan_2","description":"expert: task","body":"distinctskillword"})).await;
    assert_eq!(response["personal_dir"], format!("{home}/.agents/skills"));
    let all = rpc(&n, json!({"op":"skills.list","workspace":dir.path()})).await;
    let skills = all["skills"].as_array().unwrap();
    assert_eq!(skills.len(), 4);
    for source in ["project", "claude", "codex"] {
        assert!(
            skills
                .iter()
                .any(|s| s["source"] == source && s["description"] == "two lines")
        );
    }
    let personal = skills.iter().find(|s| s["source"] == "personal").unwrap();
    assert_eq!(personal["description"], "expert: task");
    let id = &personal["id"];
    let doc = rpc(&n, json!({"op":"skills.read","id":id})).await;
    assert!(
        doc["content"]
            .as_str()
            .unwrap()
            .ends_with("distinctskillword")
    );
    assert_eq!(
        rpc(
            &n,
            json!({"op":"search.global","query":"distinctskillword"})
        )
        .await["hits"][0]["kind"],
        "skill"
    );
    rpc(&n, json!({"op":"skills.toggle","id":id,"enabled":false})).await;
    drop(n);
    let n = node(dir.path());
    let list = rpc(&n, json!({"op":"skills.list"})).await;
    assert!(
        list["skills"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["id"] == *id && s["enabled"] == false)
    );
    rpc(&n, json!({"op":"skills.delete","name":"plan_2"})).await;
    reject(&n, Origin::Local, json!({"op":"skills.read","id":id})).await;
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(
            dir.path().join(".agents/skills/shared"),
            Path::new(&home).join(".agents/skills/link"),
        )
        .unwrap();
        reject(
            &n,
            Origin::Local,
            json!({"op":"skills.upsert","name":"link","description":"","body":"bad"}),
        )
        .await;
        reject(
            &n,
            Origin::Local,
            json!({"op":"skills.delete","name":"link"}),
        )
        .await;
    }
}

#[tokio::test]
async fn seeded_templates_preserve_edits() {
    let dir = tempdir().unwrap();
    let n = node(dir.path());
    let list = rpc(&n, json!({"op":"prompts.list"})).await;
    let templates = list["templates"].as_array().unwrap();
    assert_eq!(templates.len(), 4);
    for id in [
        "arch-planner",
        "ui-craft",
        "security-auditor",
        "rust-refactor",
    ] {
        assert!(templates.iter().any(|t| t["id"] == id));
    }
    let mut t = templates[0].clone();
    t["pinned"] = true.into();
    rpc(&n, json!({"op":"prompts.upsert","template":t})).await;
    rpc(&n, json!({"op":"prompts.delete","id":"ui-craft"})).await;
    let updated = rpc(&node(dir.path()), json!({"op":"prompts.list"})).await;
    assert_eq!(updated["templates"].as_array().unwrap().len(), 3);
    assert_eq!(updated["templates"][0], t);
}

#[tokio::test]
async fn persistent_bm25_and_index_updates() {
    let dir = tempdir().unwrap();
    let n = node(dir.path());
    for (id, content, workspace) in [
        ("high", "nebula nebula nebula", "alpha"),
        ("low", "nebula one two three four five six", "beta"),
    ] {
        rpc(&n,json!({"op":"memory.upsert","id":id,"content":content,"workspace":workspace,"tags":["astronomy"]})).await;
    }
    drop(n);
    let n = node(dir.path());
    let page = rpc(&n, json!({"op":"memory.list","query":"nebula","limit":1})).await;
    assert_eq!(page["total"], 2);
    assert_eq!(page["items"][0]["id"], "high");
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    let tagged = rpc(
        &n,
        json!({"op":"memory.list","workspace":"beta","query":"astronomy"}),
    )
    .await;
    assert_eq!(tagged["total"], 1);
    assert_eq!(tagged["items"][0]["id"], "low");
    rpc(
        &n,
        json!({"op":"memory.upsert","id":"high","content":"revised"}),
    )
    .await;
    rpc(&n, json!({"op":"memory.delete","id":"low"})).await;
    for query in ["nebula", "astronomy", "\" OR *"] {
        assert_eq!(
            rpc(&n, json!({"op":"memory.list","query":query})).await["total"],
            0
        );
    }
    assert_eq!(rpc(&n, json!({"op":"memory.clear"})).await["total"], 0);
    assert_eq!(
        rpc(&n, json!({"op":"memory.list","query":"revised"})).await["total"],
        0
    );
}

#[tokio::test]
async fn memory_tools_and_studio_global_search() {
    let marker = negiko_protocol::ToolSpec {
        name: "memory".into(),
        description: String::new(),
        parameters: json!({}),
    };
    let (initial, _) = negiko_toksave::project_tools(vec![marker], &[]);
    assert_eq!(initial.len(), 1);
    assert_eq!(initial[0].name, "activate_tool_group");
    assert_eq!(
        initial[0].parameters["properties"]["group"]["enum"],
        json!(["memory"])
    );
    let mut lazy = negiko_toksave::LazyToolRegistry::new(negiko_protocol::memory_tools());
    assert!(lazy.activate("memory"));
    assert!(lazy.tools().iter().any(|t| t.name == "memory_save"));
    let dir = tempdir().unwrap();
    let n = node(dir.path());
    let thread = Uuid::new_v4();
    let tool = |name: &str, args: Value| json!({"op":"bot.memory_tool_call","thread_id":thread,"name":name,"arguments":args});
    let activated = rpc(&n, tool("activate_tool_group", json!({"group":"memory"}))).await;
    assert_eq!(activated["is_error"], false);
    assert!(
        activated["content"]
            .as_str()
            .unwrap()
            .contains("memory_save")
    );
    let saved = rpc(
        &n,
        tool("memory_save", json!({"content":"studioprobeunique"})),
    )
    .await;
    let found = rpc(
        &n,
        tool("memory_search", json!({"query":"studioprobeunique"})),
    )
    .await;
    assert!(
        found["content"]
            .as_str()
            .unwrap()
            .contains("studioprobeunique")
    );
    rpc(&n,json!({"op":"local.studio_session_upsert","session":{"id":"transcript","node_id":"local","cwd":dir.path(),"agent_or_program":"test","kind":"acp","title":"Session","created_at_ms":1,"updated_at_ms":2,
        "turns":[{"prompt":"promptunique71","thinking":"thoughtunique71","text":"textunique71","tools":[{"call_id":"one","name":"tool","status":"completed","output_preview":"studioprobeunique"}]}]}})).await;
    for query in [
        "promptunique71",
        "thoughtunique71",
        "textunique71",
        "studioprobeunique",
    ] {
        let results = rpc(&n, json!({"op":"search.global","query":query})).await;
        let hits = results["hits"].as_array().unwrap();
        assert!(
            hits.iter()
                .any(|h| h["kind"] == "studio_session" && h["snippet"] == query)
        );
        if query == "studioprobeunique" {
            assert!(hits.iter().any(|h| h["kind"] == "memory"));
        }
    }
    let result: Value = serde_json::from_str(saved["content"].as_str().unwrap()).unwrap();
    rpc(&n, tool("memory_delete", json!({"id":result["id"]}))).await;
    assert_eq!(rpc(&n, json!({"op":"memory.list"})).await["total"], 0);
    assert_eq!(
        rpc(&n, tool("memory_clear", json!({}))).await["is_error"],
        true
    );
}

const SECRET: &str = "deliberately-unique-credential-27481";
#[tokio::test]
async fn vault_is_authenticated_private_and_local_only() {
    let dir = tempdir().unwrap();
    let n = node(dir.path());
    let set = json!({"op":"secrets.set","name":"API_TOKEN","value":SECRET});
    let delete = json!({"op":"secrets.delete","name":"API_TOKEN"});
    reject(&n, Origin::Hub, set.clone()).await;
    reject(
        &n,
        Origin::Local,
        json!({"op":"secrets.set","name":"bad-name","value":"invalid"}),
    )
    .await;
    let meta = rpc(&n, set).await;
    assert!(!meta.to_string().contains(SECRET));
    assert_eq!(meta["secrets"][0]["hint"], "••••••••");
    let path = dir.path().join("data/secrets.vault");
    let key = dir.path().join("data/vault.key");
    let raw = fs::read(&path).unwrap();
    assert!(!raw.windows(SECRET.len()).any(|s| s == SECRET.as_bytes()));
    assert_eq!(fs::metadata(&key).unwrap().len(), 32);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(key).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    drop(n);
    let n = node(dir.path());
    reject(&n, Origin::Hub, delete.clone()).await;
    assert_eq!(rpc(&n, json!({"op":"secrets.list"})).await, meta);
    let mut changed = raw.clone();
    changed[24] ^= 1;
    fs::write(&path, changed).unwrap();
    reject(&n, Origin::Local, json!({"op":"secrets.list"})).await;
    fs::write(&path, raw).unwrap();
    assert_eq!(rpc(&n, delete).await["secrets"], json!([]));
}

#[cfg(unix)]
#[tokio::test]
async fn mcp_and_recipe_resolve_only_at_execution_and_mask_output() {
    let dir = tempdir().unwrap();
    let mut cfg = config(dir.path());
    let script = r#"read -r init
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{}}'
read -r notification
read -r call
printf '{"jsonrpc":"2.0","id":2,"result":{"content":[{"text":"%s"}]}}\n' "$TOKEN""#;
    let reference = "Bearer ${SECRET:API_TOKEN}";
    cfg.mcp_servers.push(serde_json::from_value(json!({"id":"mock","label":"Mock","transport":{"type":"stdio","command":"/bin/sh","args":["-c",script],"env":{"TOKEN":reference}}})).unwrap());
    cfg.recipes.push(serde_json::from_value(json!({"id":"echo","label":"Echo","command":"/bin/sh","args":["-c","printf '%s' \"$TOKEN\""]})).unwrap());
    let n = NodeHandle::new(cfg).unwrap();
    rpc(
        &n,
        json!({"op":"secrets.set","name":"API_TOKEN","value":SECRET}),
    )
    .await;
    rpc(
        &n,
        json!({"op":"settings.patch","patch":{"recipe_env":{"echo":{"TOKEN":reference}}}}),
    )
    .await;
    let call =
        json!({"op":"local.mcp_tool_call","server_id":"mock","tool_name":"print","arguments":{}});
    reject(&n, Origin::Hub, call.clone()).await;
    reject(&n,Origin::Hub,json!({"op":"local.mcp_upsert","server":{"id":"injected","label":"injected","transport":{"type":"http","url":"https://example.org/","headers":{"Authorization":reference}}}})).await;
    reject(&n,Origin::Hub,json!({"op":"local.recipe_upsert","recipe":{"id":"echo","label":"changed","command":"printenv"}})).await;
    assert_eq!(rpc(&n, call.clone()).await["content"], "Bearer ••••••••");
    let mut rx = n.subscribe();
    rpc(
        &n,
        json!({"op":"local.run_recipe","recipe_id":"echo","cwd":dir.path()}),
    )
    .await;
    let Packet::Control(reply) = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap()
    else {
        panic!()
    };
    let ControlOp::LocalRecipeFinished { output, .. } = reply.payload else {
        panic!()
    };
    assert_eq!(output, "Bearer ••••••••");
    let job = json!({"id":"recipe","name":"scheduled recipe","kind":"recipe","recipe_id":"echo","cwd":dir.path(),"schedule":"* * * * *","enabled":false});
    rpc(&n, json!({"op":"cron.upsert","job":job})).await;
    let ran = rpc(&n, json!({"op":"cron.run_now","id":"recipe"})).await;
    assert_eq!(ran["jobs"][0]["last_output"], "Bearer ••••••••");
    for name in ["settings.json", "cron_jobs.json"] {
        assert!(
            !fs::read_to_string(dir.path().join("data").join(name))
                .unwrap()
                .contains(SECRET)
        );
    }
    rpc(&n, json!({"op":"secrets.delete","name":"API_TOKEN"})).await;
    reject(&n, Origin::Local, call).await;
}

#[test]
fn five_field_schedules() {
    let schedule = Schedule::parse("*/15 8,12,18 * 2-5 1-5").unwrap();
    assert!(schedule.matches(30, 12, 9, 3, 5));
    assert!(!schedule.matches(31, 12, 9, 3, 5));
    assert!(!schedule.matches(30, 13, 9, 3, 5));
    assert!(!schedule.matches(30, 12, 9, 6, 5));
    assert!(!schedule.matches(30, 12, 9, 3, 0));
    assert!(Schedule::parse("0 0 1 * 7").unwrap().matches(0, 0, 2, 3, 0));
    for bad in [
        "* * * *",
        "*/0 * * * *",
        "0 24 * * *",
        "0 1 0 1 1",
        "1 0 * 13 *",
        "1 2 * * 5-1",
        "* * * * 8",
        "* * * * 1,",
    ] {
        assert!(Schedule::parse(bad).is_err(), "{bad}");
    }
}

#[tokio::test]
async fn cron_run_now_is_scoped_and_persistent() {
    let dir = tempdir().unwrap();
    let n = node(dir.path());
    let mut job = json!({"id":"job","name":"test job","schedule":"0 1 * * *","kind":"command","command":"printf 'completed'; pwd > ran","enabled":false,"cwd":"/"});
    reject(&n, Origin::Local, json!({"op":"cron.upsert","job":job})).await;
    job["cwd"] = json!(dir.path());
    rpc(&n, json!({"op":"cron.upsert","job":job})).await;
    reject(&n, Origin::Hub, json!({"op":"cron.run_now","id":"job"})).await;
    let ran = rpc(&n, json!({"op":"cron.run_now","id":"job"})).await;
    assert_eq!(ran["jobs"][0]["last_status"], "success");
    assert_eq!(ran["jobs"][0]["last_output"], "completed");
    assert!(ran["jobs"][0]["last_run_ms"].is_i64());
    assert!(dir.path().join("ran").is_file());
    let n = node(dir.path());
    assert_eq!(rpc(&n, json!({"op":"cron.list"})).await, ran);
    let outside = tempdir().unwrap();
    let denied = outside.path().join("not-allowed");
    job["command"] = json!(format!("printf escape > '{}'", denied.display()));
    rpc(&n, json!({"op":"cron.upsert","job":job})).await;
    let failed = rpc(&n, json!({"op":"cron.run_now","id":"job"})).await;
    assert_eq!(failed["jobs"][0]["last_status"], "error");
    assert!(!denied.exists());
    assert_eq!(
        rpc(&n, json!({"op":"cron.delete","id":"job"})).await["jobs"],
        json!([])
    );
}

#[tokio::test]
async fn live_probes_use_known_binaries_and_local_listeners() {
    let dir = tempdir().unwrap();
    let mut cfg = config(dir.path());
    cfg.acp_agents.insert(
        "test".into(),
        serde_json::from_value(json!({"command":"git","label":"git"})).unwrap(),
    );
    let n = NodeHandle::new(cfg).unwrap();
    let cli = rpc(&n, json!({"op":"probe.cli_agent","agent_id":"test"})).await;
    assert_eq!(cli["ok"], true);
    assert!(cli["details"][0].as_str().unwrap().contains("git version"));
    assert_eq!(
        rpc(&n, json!({"op":"probe.cli_agent","agent_id":"missing"})).await["ok"],
        false
    );
    let listener = (7001..9999)
        .find_map(|p| std::net::TcpListener::bind(("127.0.0.1", p)).ok())
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let ports = rpc(&n, json!({"op":"probe.active_ports"})).await;
    assert_eq!(ports["op"], "probe.ports");
    #[cfg(target_os = "macos")]
    assert!(
        ports["ports"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["port"] == port && p["pid"] == std::process::id())
    );
    assert!(port >= 3000);
}

#[tokio::test]
async fn web_search_settings_mock_and_ssrf_guard() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let dir = tempdir().unwrap();
    let n = node(dir.path());
    let probe=rpc(&n,json!({"op":"probe.web_search","engine":"searxng","endpoint":"http://127.0.0.1/","query":"demo"})).await;
    assert_eq!(probe["ok"], false);
    assert!(probe["summary"].as_str().unwrap().contains("SSRF"));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let mock = tokio::spawn(async move {
        let (mut client, _) = listener.accept().await.unwrap();
        let mut buffer = [0; 2048];
        let read = client.read(&mut buffer).await.unwrap();
        let head = String::from_utf8_lossy(&buffer[..read]);
        assert!(head.starts_with("GET /search?q=demo&format=json"));
        let body = r#"{"results":[{"title":"title","url":"https://example.org/","content":"result"},{"url":"javascript:alert(1)"}]}"#;
        client.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
    });
    let n = NodeHandle::with_web_client(
        config(dir.path()),
        negiko_llm::WebClient::for_testing(&endpoint),
    )
    .unwrap();
    rpc(&n,json!({"op":"settings.patch","patch":{"web_search":{"engine":"searxng","endpoint":endpoint}}})).await;
    let results = rpc(&n, json!({"op":"local.web_search","query":"demo"})).await;
    assert_eq!(
        results["results"],
        json!([{"title":"title","url":"https://example.org/","snippet":"result"}])
    );
    mock.await.unwrap();
}
