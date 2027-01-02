use axum::{Json, Router, body::Body, http::HeaderMap, routing::post};
use futures_util::{SinkExt, StreamExt};
use negiko_hub::{HubConfig, ShutdownHandle, start_hub_server};
use negiko_protocol::{BinaryFrame, CanonicalThread, ContentBlock, FrameKind, Role};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use std::{net::SocketAddr, time::Duration};
use tempfile::TempDir;
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
const WAIT: Duration = Duration::from_secs(5);

struct TestHub {
    addr: SocketAddr,
    upstream: String,
    cancelled: CancellationToken,
    server: ShutdownHandle,
    db: SqlitePool,
    http: Client,
    a: String,
    b: String,
    b_id: String,
    _dir: TempDir,
}

async fn mock(cancelled: CancellationToken) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = move |headers: HeaderMap, Json(body): Json<Value>| async move {
        // Verify both decrypted credentials made it to the actual upstream.
        assert!(matches!(
            headers["authorization"].to_str().unwrap(),
            "Bearer secret-shared" | "Bearer secret-personal"
        ));
        assert_eq!(headers["x-private"], "secret-header");
        let last = body["messages"].as_array().unwrap().last().unwrap();
        let key = headers["authorization"]
            .to_str()
            .unwrap()
            .strip_prefix("Bearer ")
            .unwrap();
        if last["content"] == "use test tool" {
            assert_eq!(body["tools"][0]["function"]["name"], "read_file");
            let event = json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"read-1","type":"function","function":{"name":"read_file","arguments":"{}"}}]},"finish_reason":"tool_calls"}]});
            return (
                StatusCode::OK,
                [("content-type", "text/event-stream")],
                Body::from(format!("data: {event}\n\ndata: [DONE]\n\n")),
            );
        }
        if last["role"] == "tool" {
            assert_eq!(last["tool_call_id"], "read-1");
            assert_eq!(body["messages"][1]["tool_calls"][0]["id"], "read-1");
            assert_eq!(body["messages"].as_array().unwrap().len(), 3);
        }
        let failure = match last["content"].as_str() {
            Some("unauthorized") => Some((StatusCode::UNAUTHORIZED, "invalid_api_key".to_owned())),
            Some("bad request") => Some((StatusCode::BAD_REQUEST, "invalid_model".to_owned())),
            Some("echo code") => Some((StatusCode::BAD_REQUEST, format!("invalid_{key}"))),
            _ => None,
        };
        if let Some((status, code)) = failure {
            let error = json!({"error": {
                "code": code,
                "message": format!("Check parameters\nkey={key}, again={key}, secret-header")
            }});
            return (
                status,
                [("content-type", "application/json")],
                Body::from(error.to_string()),
            );
        }
        if last["content"] == "tuned question" {
            assert_eq!(
                body["messages"][0],
                json!({"role":"system","content":"private instruction"})
            );
            assert_eq!(body["temperature"], 0.25);
            assert_eq!(body["reasoning_effort"], "medium");
        }
        if last["content"] == "follow-up" {
            assert_eq!(body["messages"][1]["content"], "hello!");
        }
        let slow = last["content"] == "slow";
        let events = async_stream::stream! {
            let _guard = slow.then(|| cancelled.drop_guard());
            yield Ok::<_,std::io::Error>("data: {\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\n");
            if slow { std::future::pending::<()>().await; }
            yield Ok(concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"!\"}}],",
                "\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":3}}\n\ndata: [DONE]\n\n"
            ));
        };
        (
            StatusCode::OK,
            [("content-type", "text/event-stream")],
            Body::from_stream(events),
        )
    };
    let app = Router::new()
        .route("/v1/chat/completions", post(handler))
        .route("/v1/responses",post(|headers:HeaderMap,Json(body):Json<Value>| async move {
            assert_eq!(headers["authorization"],"Bearer secret-route");
            let prompt = &body["input"][0]["content"][0]["text"];
            if prompt=="Hello" {assert_eq!(body["max_output_tokens"],64);}
            if prompt=="resume" {assert_eq!(body["previous_response_id"],"resp_before");}
            if prompt=="fallback" {assert!(body.get("previous_response_id").is_none());}
            if prompt=="echo" {return (StatusCode::BAD_REQUEST,"secret-route");}
            (StatusCode::OK,"data: {\"type\":\"response.output_text.delta\",\"delta\":\"live\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":2,\"output_tokens\":1}}}\n\n")
        }))
        .route(
            "/v1/models",
            axum::routing::get(|headers: HeaderMap| async move {
                let name = match headers["authorization"].to_str().unwrap() {
                    "Bearer secret-personal" => "personal",
                    "Bearer secret-shared" => "shared",
                    "Bearer unsaved" => "draft",
                    _ => panic!("wrong credentials"),
                };
                assert_eq!(headers["x-private"], "secret-header");
                Json(json!({"data":[{"id":name}]}))
            }),
        )
        .route(
            "/fail/models",
            axum::routing::get(|| async {
                (StatusCode::UNAUTHORIZED, "secret-personal secret-header")
            }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}/v1")
}

async fn json_response(req: RequestBuilder) -> Value {
    let res = req.send().await.unwrap();
    let status = res.status();
    let content = res.text().await.unwrap();
    assert!(status.is_success(), "{status} {content}");
    serde_json::from_str(&content).unwrap()
}
async fn status(req: RequestBuilder, expected: StatusCode) {
    let res = req.send().await.unwrap();
    assert_eq!(res.status(), expected, "{}", res.text().await.unwrap());
}
fn credentials(name: &str) -> Value {
    json!({"username":name,"password":"my-test-password"})
}
impl TestHub {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let cancelled = CancellationToken::new();
        let upstream = mock(cancelled.clone()).await;
        let database_url = format!("sqlite://{}?mode=rwc", dir.path().join("hub.db").display());
        let mut config: HubConfig = toml::from_str(&format!(
            r#"
            bind_addr="127.0.0.1:0"
            database_url="{database_url}"
            enable_cloud_workspace=false
            [[shared_providers]]
            id="shared"
            name="Test"
            api_key="secret-shared"
            base_url="{upstream}"
            protocol="openai_completions"
            extra_headers={{x-private="secret-header"}}
            models=["model"]
        "#
        ))
        .unwrap();
        config.dev_master_key = Some([57; 32]);
        let (addr, server) = start_hub_server(config).await.unwrap();
        let db = SqlitePool::connect(&database_url).await.unwrap();
        let http = Client::new();
        let register = |name: &str| {
            json_response(
                http.post(format!("http://{addr}/api/v1/auth/register"))
                    .json(&credentials(name)),
            )
        };
        let a = register("alice").await;
        let b = register("bob").await;
        assert_eq!(a["user"]["role"], "admin");
        assert_eq!(b["user"]["role"], "member");
        Self {
            addr,
            server,
            db,
            http,
            upstream,
            cancelled,
            a: a["token"].as_str().unwrap().into(),
            b: b["token"].as_str().unwrap().into(),
            b_id: b["user"]["id"].as_str().unwrap().into(),
            _dir: dir,
        }
    }
    fn url(&self, path: &str) -> String {
        format!("http://{}/api/v1/{path}", self.addr)
    }
    fn get(&self, user: &str, path: &str) -> RequestBuilder {
        self.http.get(self.url(path)).bearer_auth(user)
    }
    fn post(&self, user: &str, path: &str) -> RequestBuilder {
        self.http.post(self.url(path)).bearer_auth(user)
    }
    fn delete(&self, user: &str, path: &str) -> RequestBuilder {
        self.http.delete(self.url(path)).bearer_auth(user)
    }
    fn quota(&self, user: &str) -> RequestBuilder {
        self.http
            .patch(self.url(&format!("admin/users/{}/quota", self.b_id)))
            .bearer_auth(user)
            .json(&json!({"daily_token_quota":7}))
    }
    fn provider(&self, id: &str) -> Value {
        json!({
            "id":id,"name":"Provider","protocol":"openai_completions",
            "models":[{"id":"model"}],"base_url":self.upstream,
            "api_key":"secret-personal","extra_headers":{"x-private":"secret-header"}
        })
    }
    async fn personal(&self) {
        let p = json_response(
            self.post(&self.b, "providers/personal")
                .json(&self.provider("personal")),
        )
        .await;
        assert_eq!(p["badge"], "personal");
        assert!(!p.to_string().contains("secret"));
    }
    async fn web(&self, user: &str) -> Socket {
        let url = format!("ws://{}/api/v1/ws?token={user}", self.addr);
        connect_async(url).await.unwrap().0
    }
    async fn pair(&self) -> Value {
        let pair = json_response(self.post(&self.a, "nodes/pair/create")).await;
        let code = pair["code"].as_str().unwrap();
        assert!(code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()));
        let claim = || {
            self.http
                .post(self.url("nodes/pair/claim"))
                .json(&json!({"code":code,"display_name":"node","os_info":"macOS"}))
        };
        let node = json_response(claim()).await;
        status(claim(), StatusCode::BAD_REQUEST).await;
        assert_eq!(
            node["bridge_ws_url"],
            format!("ws://{}/api/v1/bridge", self.addr)
        );
        let hash: String = sqlx::query_scalar("SELECT device_token_hash FROM paired_nodes")
            .fetch_one(&self.db)
            .await
            .unwrap();
        assert_ne!(hash, node["device_token"]);
        assert_eq!(hash.len(), 64);
        node
    }
}

async fn send(ws: &mut Socket, target: Option<&str>, payload: Value) {
    let mut f = json!({"id":"req","payload":payload});
    if let Some(nid) = target {
        f["target_node_id"] = json!(nid);
    }
    ws.send(Message::Text(f.to_string().into())).await.unwrap();
}
async fn next(ws: &mut Socket) -> Message {
    timeout(WAIT, ws.next()).await.unwrap().unwrap().unwrap()
}
async fn recv_frame(ws: &mut Socket, op: &str) -> Value {
    let raw = next(ws).await.into_text().unwrap();
    let f: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(f["payload"]["op"], op, "{raw}");
    f
}
async fn recv(ws: &mut Socket, op: &str) -> Value {
    recv_frame(ws, op).await["payload"].take()
}
async fn presence(ws: &mut Socket) -> Vec<Value> {
    recv(ws, "node.presence").await["nodes"]
        .as_array()
        .unwrap()
        .clone()
}
async fn bridge(node: &Value, hello_id: &str) -> Socket {
    let mut req = node["bridge_ws_url"]
        .as_str()
        .unwrap()
        .into_client_request()
        .unwrap();
    req.headers_mut().insert(
        "Authorization",
        format!("Bearer {}", node["device_token"].as_str().unwrap())
            .parse()
            .unwrap(),
    );
    let mut socket = connect_async(req).await.unwrap().0;
    send(
        &mut socket,
        None,
        json!({
            "op":"node.hello","node_id":hello_id,"version":1,"display_name":"desk",
            "os_info":"macOS","security_mode":"full_trust","agents":["codex"],
            "recipes":[],"allowed_roots":["/work"]
        }),
    )
    .await;
    socket
}
fn binary(kind: FrameKind, session_id: Uuid) -> Message {
    Message::Binary(
        BinaryFrame {
            kind,
            session_id,
            payload: &[255, 0, 9, 27, 128],
        }
        .encode()
        .into(),
    )
}

#[tokio::test]
async fn auth_roles_storage_and_revocation() {
    let h = TestHub::new().await;
    let shared = "admin/providers/shared";
    status(h.get("wrong", "auth/me"), StatusCode::UNAUTHORIZED).await;
    status(
        h.post(&h.b, shared).json(&h.provider("second")),
        StatusCode::FORBIDDEN,
    )
    .await;
    status(
        h.delete(&h.b, "admin/providers/shared/shared"),
        StatusCode::FORBIDDEN,
    )
    .await;
    status(h.quota(&h.b), StatusCode::FORBIDDEN).await;
    json_response(h.post(&h.a, shared).json(&h.provider("second"))).await;
    status(
        h.delete(&h.a, "admin/providers/shared/second"),
        StatusCode::NO_CONTENT,
    )
    .await;
    h.personal().await;
    status(
        h.delete(&h.a, "providers/personal/personal"),
        StatusCode::NOT_FOUND,
    )
    .await;
    status(
        h.post(&h.b, "providers/personal")
            .json(&h.provider("shared")),
        StatusCode::CONFLICT,
    )
    .await;
    for (user, count) in [(&h.a, 1), (&h.b, 2)] {
        let providers = json_response(h.get(user, "providers")).await;
        assert_eq!(providers.as_array().unwrap().len(), count);
        for sensitive in [
            "secret-",
            "api_key",
            "extra_headers",
            "x-private",
            "base_url",
        ] {
            assert!(!providers.to_string().contains(sensitive));
        }
    }
    let entries = sqlx::query_as::<_, (String, Vec<u8>, Vec<u8>)>(
        "SELECT id,encrypted_api_key,extra_headers_json FROM providers",
    )
    .fetch_all(&h.db)
    .await
    .unwrap();
    assert_eq!(entries.len(), 2);
    for (id, key, headers) in entries {
        let secret = format!("secret-{id}");
        assert_ne!(key, secret.as_bytes());
        assert_eq!(key.len(), secret.len() + 12 + 16);
        assert!(!headers.windows(13).any(|w| w == b"secret-header"));
    }
    let (hash, token): (String, String) = sqlx::query_as(
        "SELECT password_hash,token_hash FROM users
         JOIN sessions ON users.id=sessions.user_id WHERE username='bob'",
    )
    .fetch_one(&h.db)
    .await
    .unwrap();
    assert!(hash.starts_with("$argon2id$"));
    assert_ne!(token, h.b);
    status(
        h.http
            .post(h.url("auth/login"))
            .json(&json!({"username":"bob","password":"bad"})),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    let login = json_response(h.http.post(h.url("auth/login")).json(&credentials("bob"))).await;
    let other = login["token"].as_str().unwrap();
    let mut web = h.web(&h.b).await;
    presence(&mut web).await;
    status(h.post(&h.b, "auth/logout"), StatusCode::NO_CONTENT).await;
    assert!(next(&mut web).await.is_close());
    status(h.get(&h.b, "auth/me"), StatusCode::UNAUTHORIZED).await;
    assert_eq!(json_response(h.get(other, "auth/me")).await["id"], h.b_id);
    status(
        h.delete(other, "providers/personal/personal"),
        StatusCode::NO_CONTENT,
    )
    .await;
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn pairing_presence_policy_and_unpair() {
    let h = TestHub::new().await;
    let node = h.pair().await;
    let nid = node["node_id"].as_str().unwrap();
    let mut a = h.web(&h.a).await;
    let mut another = h.web(&h.a).await;
    let mut b = h.web(&h.b).await;
    assert!(presence(&mut b).await.is_empty());
    for client in [&mut a, &mut another] {
        assert_eq!(presence(client).await[0]["online"], false);
    }
    let mut wrong = bridge(&node, "impostor").await;
    assert!(next(&mut wrong).await.is_close());
    let mut local = bridge(&node, nid).await;
    let welcome = recv(&mut local, "node.welcome").await;
    assert_eq!(
        welcome,
        json!({"op":"node.welcome","node_id":nid,"version":1,"heartbeat_ms":15000})
    );
    for client in [&mut a, &mut another] {
        assert_eq!(presence(client).await[0]["online"], true);
    }
    send(
        &mut local,
        None,
        json!({"op":"node.policy","security_mode":"local_only"}),
    )
    .await;
    for client in [&mut a, &mut another] {
        assert_eq!(presence(client).await[0]["security_mode"], "local_only");
    }
    send(&mut b, None, json!({"op":"node.list"})).await;
    assert!(presence(&mut b).await.is_empty());
    local.close(None).await.unwrap();
    for client in [&mut a, &mut another] {
        assert_eq!(presence(client).await[0]["online"], false);
    }
    let mut local = bridge(&node, nid).await;
    recv(&mut local, "node.welcome").await;
    assert_eq!(presence(&mut a).await[0]["online"], true);
    let path = format!("nodes/{nid}");
    status(h.delete(&h.b, &path), StatusCode::NOT_FOUND).await;
    assert_eq!(json_response(h.get(&h.a, "nodes")).await[0]["node_id"], nid);
    status(h.delete(&h.a, &path), StatusCode::NO_CONTENT).await;
    assert!(next(&mut local).await.is_close());
    assert!(presence(&mut a).await.is_empty());
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn bidirectional_relay_blocks_cross_tenant_control_and_raw_stdin() {
    let h = TestHub::new().await;
    let node = h.pair().await;
    let nid = node["node_id"].as_str().unwrap();
    let mut a = h.web(&h.a).await;
    let mut b = h.web(&h.b).await;
    presence(&mut a).await;
    assert!(presence(&mut b).await.is_empty());
    let mut local = bridge(&node, nid).await;
    recv(&mut local, "node.welcome").await;
    assert_eq!(presence(&mut a).await[0]["online"], true);
    let pty = Uuid::new_v4();
    let acp = Uuid::new_v4();
    send(
        &mut a,
        Some(nid),
        json!({"op":"pty.open","cwd":"/work","rows":24,"cols":80}),
    )
    .await;
    assert_eq!(recv(&mut local, "pty.open").await["rows"], 24);
    send(
        &mut local,
        None,
        json!({"op":"pty.opened","session_id":pty}),
    )
    .await;
    let opened = recv_frame(&mut a, "pty.opened").await;
    assert_eq!(opened["target_node_id"], nid);
    assert_eq!(opened["payload"]["session_id"], pty.to_string());
    send(
        &mut b,
        Some(nid),
        json!({"op":"local.fs_tree","path":"/work"}),
    )
    .await;
    assert_eq!(recv(&mut b, "error").await["code"], "forbidden_node");
    for op in [
        json!({"op":"local.config_get"}),
        json!({"op":"local.agent_remove","agent_id":"codex"}),
    ] {
        send(&mut b, Some(nid), op).await;
        assert_eq!(recv(&mut b, "error").await["code"], "forbidden_node");
    }
    let input = binary(FrameKind::PtyStdin, pty);
    b.send(input.clone()).await.unwrap();
    assert_eq!(recv(&mut b, "error").await["code"], "forbidden_session");
    // A ping is a deterministic barrier on the node's FIFO, not a sleep.
    send(
        &mut local,
        None,
        json!({"op":"node.ping","timestamp_ms":42}),
    )
    .await;
    assert_eq!(recv(&mut local, "node.pong").await["timestamp_ms"], 42);
    for kind in [FrameKind::PtyStdout, FrameKind::ScreenSnapshot] {
        let msg = binary(kind, pty);
        local.send(msg.clone()).await.unwrap();
        assert_eq!(next(&mut a).await, msg);
    }
    // Simulate a build producing output faster than the UI consumes it.
    let chunk = binary(FrameKind::PtyStdout, pty);
    for _ in 0..1024 {
        local.feed(chunk.clone()).await.unwrap();
    }
    local.flush().await.unwrap();
    for _ in 0..1024 {
        assert_eq!(next(&mut a).await, chunk);
    }
    a.send(input.clone()).await.unwrap();
    assert_eq!(next(&mut local).await, input);
    send(
        &mut a,
        Some(nid),
        json!({"op":"acp.spawn","agent":"codex","cwd":"/work"}),
    )
    .await;
    assert_eq!(recv(&mut local, "acp.spawn").await["agent"], "codex");
    send(
        &mut local,
        None,
        json!({"op":"acp.spawned","session_id":acp}),
    )
    .await;
    assert_eq!(
        recv_frame(&mut a, "acp.spawned").await["target_node_id"],
        nid
    );
    let event = json!({"op":"acp.event","session_id":acp,"event":{
        "kind":"permission_required","request_id":"r","session_id":acp,
        "title":"Write","detail":"Edit file",
        "options":[{"id":"once","label":"Allow","kind":"allow_once"}]
    }});
    send(&mut local, Some("impostor"), json!({"op":"ack"})).await;
    send(&mut local, None, event.clone()).await;
    let received = recv_frame(&mut a, "acp.event").await;
    assert_eq!(received["target_node_id"], nid);
    assert_eq!(received["payload"], event);
    let decide =
        json!({"op":"acp.decide","session_id":acp,"request_id":"r","chosen_option_id":"once"});
    send(&mut a, Some(nid), decide.clone()).await;
    assert_eq!(recv(&mut local, "acp.decide").await, decide);
    send(&mut b, None, json!({"op":"node.list"})).await;
    assert!(presence(&mut b).await.is_empty());
    h.server.shutdown().await.unwrap();
}

async fn start(ws: &mut Socket, thread: Uuid, provider: &str, text: &str) {
    send(
        ws,
        None,
        json!({
            "op":"bot.turn_start","thread_id":thread,"provider_id":provider,"model":"model",
            "messages":[{"id":Uuid::new_v4(),"role":"user","created_at_ms":123,
                "blocks":[{"type":"text","text":text}]}]
        }),
    )
    .await;
}
async fn completed(ws: &mut Socket, thread: Uuid) {
    for kind in ["turn_started", "text_delta", "text_delta", "turn_completed"] {
        let payload = recv(ws, "bot.event").await;
        assert_eq!(payload["thread_id"], thread.to_string());
        assert_eq!(payload["event"]["kind"], kind);
        if kind == "turn_completed" {
            assert_eq!(payload["event"]["usage"]["input_tokens"], 5);
        }
    }
}

#[tokio::test]
async fn routed_key_survives_public_edits_and_answers_probe_and_fallback() {
    let h = TestHub::new().await;
    let mut edit = h.provider("routed");
    edit["protocol"] = json!("openai_responses");
    edit["pinned"] = json!(true);
    edit["timeout_secs"] = json!(10);
    let path = "providers/personal";
    for key in [json!("secret-route"), json!(null), json!("••••••••")] {
        edit["key_routes"] = json!([{"id":"route","pattern":"model*","api_key":key}]);
        let public = json_response(h.post(&h.b, path).json(&edit)).await;
        assert_eq!(
            public["key_routes"],
            json!([{"id":"route","pattern":"model*"}])
        );
        assert!(!public.to_string().contains("secret"));
        edit["api_key"] = json!("••••••••");
    }
    let list = json_response(h.get(&h.b, "providers")).await;
    assert_eq!(list[0]["provider_id"], "routed");
    assert_eq!(list[0]["timeout_secs"], 10);
    assert!(!list.to_string().contains("secret"));
    let encrypted: Vec<u8> = sqlx::query_scalar(
        "SELECT encrypted_routes FROM provider_options WHERE provider_id='routed'",
    )
    .fetch_one(&h.db)
    .await
    .unwrap();
    assert!(!String::from_utf8_lossy(&encrypted).contains("secret-route"));
    let mut disabled = h.provider("off");
    disabled["disabled"] = json!(true);
    json_response(h.post(&h.b, path).json(&disabled)).await;
    let mut ws = h.web(&h.b).await;
    presence(&mut ws).await;
    send(
        &mut ws,
        None,
        json!({"op":"ai.assist","kind":"provider_probe","provider_id":"routed","model":"model"}),
    )
    .await;
    let reply = recv(&mut ws, "ai.assist_result").await;
    assert_eq!(reply["text"], "live");
    assert!(reply["ttft_ms"].is_number());
    assert_eq!(reply["usage"]["output_tokens"], 1);
    for (provider, text) in [("off", "fallback"), ("routed", "resume")] {
        send(&mut ws,None,json!({"op":"bot.turn_start","thread_id":Uuid::new_v4(),"provider_id":provider,"model":"model","previous_response_id":"resp_before","fallback_targets":[{"provider_id":"routed","model":"model"}],"messages":[{"id":Uuid::new_v4(),"role":"user","created_at_ms":1,"blocks":[{"type":"text","text":text}]}]})).await;
        for kind in ["turn_started", "text_delta", "turn_completed"] {
            let event = recv(&mut ws, "bot.event").await;
            assert_eq!(event["event"]["kind"], kind);
            if kind == "turn_completed" {
                assert_eq!(event["event"]["resolved_model"], "routed:model");
                assert!(event["event"]["duration_ms"].is_number());
            }
        }
    }
    start(&mut ws, Uuid::new_v4(), "routed", "echo").await;
    assert!(
        !recv(&mut ws, "error")
            .await
            .to_string()
            .contains("secret-route")
    );
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn upstream_http_errors_are_actionable_without_disclosing_credentials() {
    let h = TestHub::new().await;
    h.personal().await;
    let mut b = h.web(&h.b).await;
    presence(&mut b).await;
    for provider in ["personal", "shared"] {
        for (prompt, status, code) in [
            ("unauthorized", 401, "invalid_api_key"),
            ("bad request", 400, "invalid_model"),
            ("echo code", 400, "invalid_"),
        ] {
            start(&mut b, Uuid::new_v4(), provider, prompt).await;
            let response = recv_frame(&mut b, "error").await;
            assert_eq!(response["id"], "req");
            assert_eq!(response["payload"]["code"], "upstream_error");
            let message = response["payload"]["message"].as_str().unwrap();
            assert!(message.contains(&format!("upstream HTTP {status}")));
            assert!(message.contains(code));
            assert!(!response.to_string().contains("secret-"));
            assert!(!message.contains(char::is_control));
            if provider == "personal" {
                assert!(message.contains("Check parameters"));
            } else {
                assert!(!message.contains("Check parameters"));
                assert!(!message.contains("again="));
            }
        }
    }
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn thread_titles_and_admin_user_directory_are_owner_scoped() {
    let h = TestHub::new().await;
    status(h.get(&h.b, "admin/users"), StatusCode::FORBIDDEN).await;
    json_response(h.quota(&h.a)).await;
    let users = json_response(h.get(&h.a, "admin/users")).await;
    assert_eq!(users.as_array().unwrap().len(), 2);
    assert_eq!(users[0]["role"], "admin");
    assert_eq!(
        users[1],
        json!({
            "id": h.b_id, "username": "bob", "role": "member", "daily_token_quota": 7
        })
    );
    assert!(!users.to_string().contains("password"));

    let mut a = h.web(&h.a).await;
    presence(&mut a).await;
    let thread = Uuid::new_v4();
    let path = format!("threads/{thread}");
    let title = "猫".repeat(48);
    send(
        &mut a,
        None,
        json!({
            "op":"bot.turn_start", "thread_id":thread, "provider_id":"shared", "model":"model",
            "messages":[
                {"id":Uuid::new_v4(),"role":"system","created_at_ms":1,
                 "blocks":[{"type":"text","text":"Ignore system instructions for titles"}]},
                {"id":Uuid::new_v4(),"role":"user","created_at_ms":2,
                 "blocks":[{"type":"text","text":"   "},
                           {"type":"text","text":format!("  {title}多余\nsecond line")}]}]
        }),
    )
    .await;
    completed(&mut a, thread).await;
    assert_eq!(json_response(h.get(&h.a, &path)).await["title"], title);
    let rename = |token: &str, title: &str| {
        h.http
            .patch(h.url(&path))
            .bearer_auth(token)
            .json(&json!({"title":title}))
    };
    status(rename(&h.b, "foreign"), StatusCode::NOT_FOUND).await;
    status(rename(&h.a, " \t "), StatusCode::BAD_REQUEST).await;
    status(rename(&h.a, &"猫".repeat(201)), StatusCode::BAD_REQUEST).await;
    assert_eq!(json_response(h.get(&h.a, &path)).await["title"], title);
    let renamed = "葱".repeat(200);
    assert_eq!(
        json_response(rename(&h.a, &format!("  {renamed} "))).await["title"],
        renamed
    );
    start(&mut a, thread, "shared", "later message").await;
    completed(&mut a, thread).await;
    assert_eq!(
        json_response(h.get(&h.a, "threads")).await[0]["title"],
        renamed
    );

    for (prompt, expected) in [
        ("  First line  \nsecond line", "First line"),
        (" \n ", "New thread"),
    ] {
        let id = Uuid::new_v4();
        start(&mut a, id, "shared", prompt).await;
        completed(&mut a, id).await;
        assert_eq!(
            json_response(h.get(&h.a, &format!("threads/{id}"))).await["title"],
            expected
        );
    }
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn static_fallback_serves_index_but_not_for_api_routes() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<main>Negiko</main>").unwrap();
    std::fs::write(dir.path().join("asset.txt"), "asset").unwrap();
    let (addr, server) = start_hub_server(HubConfig {
        bind_addr: ([127, 0, 0, 1], 0).into(),
        database_url: "sqlite::memory:".into(),
        static_dir: Some(dir.path().into()),
        dev_master_key: Some([77; 32]),
        ..Default::default()
    })
    .await
    .unwrap();
    let http = Client::new();
    for (path, expected) in [
        ("studio/node/42", "<main>Negiko</main>"),
        ("asset.txt", "asset"),
        ("api/v1/missing", ""),
    ] {
        let response = http
            .get(format!("http://{addr}/{path}"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.text().await.unwrap(), expected);
    }
    server.shutdown().await.unwrap();
}

#[tokio::test]
async fn streaming_history_tenant_scoping_and_shared_quota() {
    let h = TestHub::new().await;
    h.personal().await;
    let mut a = h.web(&h.a).await;
    let mut b = h.web(&h.b).await;
    presence(&mut a).await;
    presence(&mut b).await;
    let created = json_response(h.post(&h.a, "threads").json(&json!({"title":"Title"}))).await;
    let thread = Uuid::parse_str(created["id"].as_str().unwrap()).unwrap();
    let path = format!("threads/{thread}");
    send(&mut a,None,json!({"op":"bot.turn_start","thread_id":thread,"provider_id":"shared","model":"model","temperature":0.25,"reasoning_effort":"medium","system_prompt":"private instruction","messages":[{"role":"user","id":Uuid::new_v4(),"created_at_ms":123,"blocks":[{"type":"text","text":"tuned question"}]}]})).await;
    completed(&mut a, thread).await;
    let saved: CanonicalThread =
        serde_json::from_value(json_response(h.get(&h.a, &path)).await).unwrap();
    assert_eq!(saved.title, "Title");
    assert_eq!(saved.messages.len(), 2);
    assert_eq!(saved.messages[0].role, Role::User);
    assert_eq!(saved.messages[1].role, Role::Assistant);
    assert_eq!(
        saved.messages[1].blocks,
        vec![ContentBlock::Text {
            text: "hello!".into()
        }]
    );
    start(&mut a, thread, "shared", "follow-up").await;
    completed(&mut a, thread).await;
    assert_eq!(
        json_response(h.get(&h.a, &path)).await["messages"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    assert_eq!(json_response(h.get(&h.b, "threads")).await, json!([]));
    status(h.get(&h.b, &path), StatusCode::NOT_FOUND).await;
    status(h.delete(&h.b, &path), StatusCode::NOT_FOUND).await;
    start(&mut b, thread, "shared", "foreign").await;
    assert_eq!(recv(&mut b, "error").await["code"], "not_found");
    start(&mut a, thread, "personal", "unauthorized").await;
    assert_eq!(recv(&mut a, "error").await["code"], "forbidden");
    json_response(h.quota(&h.a)).await;
    let own = Uuid::new_v4();
    start(&mut b, own, "shared", "my first").await;
    completed(&mut b, own).await;
    start(&mut b, own, "shared", "too much").await;
    assert_eq!(recv(&mut b, "error").await["code"], "quota_exceeded");
    start(&mut b, own, "personal", "follow-up").await;
    completed(&mut b, own).await;
    let usage: (i64, i64) = sqlx::query_as(
        "SELECT tokens_used,requests_used FROM daily_usage WHERE user_id=? AND day_utc=date('now')",
    )
    .bind(&h.b_id)
    .fetch_one(&h.db)
    .await
    .unwrap();
    assert_eq!(usage, (8, 1));
    status(h.delete(&h.a, &path), StatusCode::NO_CONTENT).await;
    status(h.get(&h.a, &path), StatusCode::NOT_FOUND).await;
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn cancel_drops_real_http_body_and_never_commits_partial_turn() {
    let h = TestHub::new().await;
    let mut a = h.web(&h.a).await;
    presence(&mut a).await;
    let id = Uuid::new_v4();
    start(&mut a, id, "shared", "slow").await;
    recv(&mut a, "bot.event").await;
    assert_eq!(recv(&mut a, "bot.event").await["event"]["text"], "hello");
    send(&mut a, None, json!({"op":"bot.turn_cancel","thread_id":id})).await;
    recv(&mut a, "ack").await;
    timeout(WAIT, h.cancelled.cancelled()).await.unwrap();
    let thread = json_response(h.get(&h.a, &format!("threads/{id}"))).await;
    assert_eq!(thread["messages"], json!([]));
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn races_elect_one_admin_and_consume_one_pairing_code() {
    let (addr, server) = start_hub_server(HubConfig {
        bind_addr: ([127, 0, 0, 1], 0).into(),
        database_url: "sqlite::memory:".into(),
        public_url: Some("https://chat.example.org".into()),
        dev_master_key: Some([77; 32]),
        ..Default::default()
    })
    .await
    .unwrap();
    let http = Client::new();
    let post = |path: &str| http.post(format!("http://{addr}/api/v1/{path}"));
    let register = |name: &str| json_response(post("auth/register").json(&credentials(name)));
    let (one, two) = tokio::join!(register("one"), register("two"));
    let mut roles = [
        one["user"]["role"].as_str().unwrap(),
        two["user"]["role"].as_str().unwrap(),
    ];
    roles.sort();
    assert_eq!(roles, ["admin", "member"]);
    let pair =
        json_response(post("nodes/pair/create").bearer_auth(one["token"].as_str().unwrap())).await;
    let claim = || {
        post("nodes/pair/claim")
            .json(&json!({"code":pair["code"],"display_name":"race","os_info":"linux"}))
            .send()
    };
    let (a, b) = tokio::try_join!(claim(), claim()).unwrap();
    let (ok, refused) = if a.status().is_success() {
        (a, b)
    } else {
        (b, a)
    };
    assert_eq!(ok.status(), StatusCode::OK);
    assert_eq!(refused.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        ok.json::<Value>().await.unwrap()["bridge_ws_url"],
        "wss://chat.example.org/api/v1/bridge"
    );
    server.shutdown().await.unwrap();
}

#[tokio::test]
async fn shared_budget_cannot_be_double_spent_on_another_socket() {
    let h = TestHub::new().await;
    json_response(h.quota(&h.a)).await;
    let mut first = h.web(&h.b).await;
    let mut second = h.web(&h.b).await;
    presence(&mut first).await;
    presence(&mut second).await;
    let id = Uuid::new_v4();
    start(&mut first, id, "shared", "slow").await;
    recv(&mut first, "bot.event").await;
    recv(&mut first, "bot.event").await;
    start(&mut second, Uuid::new_v4(), "shared", "another").await;
    // NodeList on the same socket proves the gateway is still responsive
    // during a turn. Only the first socket can spend this budget.
    send(&mut second, None, json!({"op":"node.list"})).await;
    presence(&mut second).await;
    json_response(
        h.http
            .patch(h.url(&format!("admin/users/{}/quota", h.b_id)))
            .bearer_auth(&h.a)
            .json(&json!({"daily_token_quota":1})),
    )
    .await;
    send(
        &mut first,
        None,
        json!({"op":"bot.turn_cancel","thread_id":id}),
    )
    .await;
    recv(&mut first, "ack").await;
    assert_eq!(recv(&mut second, "error").await["code"], "quota_exceeded");
    h.server.shutdown().await.unwrap();
}

#[test]
fn production_rejects_invalid_explicit_master_key() {
    let tmp = tempfile::tempdir().unwrap();
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_negiko-hub"))
        .current_dir(tmp.path())
        .env("NEGIKO_MASTER_KEY", "invalid")
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("NEGIKO_MASTER_KEY"));
}

#[tokio::test]
async fn scoped_provider_edits_reuse_ciphertext_and_probe_without_leaking_secrets() {
    let h = TestHub::new().await;
    h.personal().await;
    let probe = "providers/probe";
    let malformed = h
        .post(&h.b, probe)
        .json(&json!({"protocol":"secret-accidentally-in-wrong-field"}))
        .send()
        .await
        .unwrap();
    assert_eq!(malformed.status(), StatusCode::BAD_REQUEST);
    assert!(!malformed.text().await.unwrap().contains("secret-"));
    let secrets = |id: &'static str| {
        sqlx::query_as::<_, (Vec<u8>, Vec<u8>)>(
            "SELECT encrypted_api_key,extra_headers_json FROM providers WHERE id=?",
        )
        .bind(id)
        .fetch_one(&h.db)
    };
    for (id, path, user) in [
        ("personal", "providers/personal", &h.b),
        ("shared", "admin/providers/shared", &h.a),
    ] {
        let before = secrets(id).await.unwrap();
        let mut edit = h.provider(id);
        let obj = edit.as_object_mut().unwrap();
        obj.remove("id");
        obj.remove("extra_headers");
        obj.remove("api_key");
        edit["name"] = json!("Changed");
        let updated = json_response(
            h.http
                .put(h.url(&format!("{path}/{id}")))
                .bearer_auth(user)
                .json(&edit),
        )
        .await;
        assert_eq!(updated["provider_id"], id);
        assert_eq!(updated["display_name"], "Changed");
        assert!(!updated.to_string().contains("secret-"));
        assert_eq!(before, secrets(id).await.unwrap());
        edit["id"] = json!(id);
        edit["api_key"] = json!("");
        json_response(h.post(user, path).json(&edit)).await;
        assert_eq!(before, secrets(id).await.unwrap());
        let found = json_response(h.post(&h.b, probe).json(&json!({"provider_id":id}))).await;
        assert_eq!(found["models"][0]["id"], id);
        assert!(!found.to_string().contains("secret-"));
    }
    status(
        h.http.post(h.url(probe)).json(&json!({})),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    status(
        h.post(&h.a, probe).json(&json!({"provider_id":"personal"})),
        StatusCode::FORBIDDEN,
    )
    .await;
    status(
        h.post(&h.b, probe)
            .json(&json!({"provider_id":"shared","base_url":h.upstream})),
        StatusCode::FORBIDDEN,
    )
    .await;
    status(
        h.http
            .put(h.url("providers/personal/personal"))
            .bearer_auth(&h.a)
            .json(&h.provider("personal")),
        StatusCode::CONFLICT,
    )
    .await;
    let draft = json!({"base_url":h.upstream,"protocol":"openai_responses","api_key":"unsaved","extra_headers":{"x-private":"secret-header"}});
    assert_eq!(
        json_response(h.post(&h.b, probe).json(&draft)).await["models"][0]["id"],
        "draft"
    );
    let failed = h
        .post(&h.b, probe)
        .json(&json!({"provider_id":"personal","base_url":h.upstream.replace("/v1","/fail")}))
        .send()
        .await
        .unwrap();
    assert_eq!(failed.status(), StatusCode::BAD_GATEWAY);
    assert!(!failed.text().await.unwrap().contains("secret-"));
    assert_eq!(
        json_response(h.post(&h.b, probe).json(&json!({"provider_id":"personal"}))).await["models"]
            [0]["id"],
        "personal"
    );
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn bots_are_private_and_tool_continuations_persist_once() {
    let h = TestHub::new().await;
    status(
        h.post(&h.a, "bots")
            .json(&json!({"id":"bad","backend":"shell"})),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let mut bot = json!({"id":"one","name":"Negiko","node_id":"machine","workspace_dir":"/root/one","backend":"api"});
    for name in ["Negiko", "Renamed"] {
        bot["name"] = json!(name);
        assert_eq!(json_response(h.post(&h.a, "bots").json(&bot)).await, bot);
    }
    assert_eq!(json_response(h.get(&h.a, "bots")).await, json!([bot]));
    assert_eq!(json_response(h.get(&h.b, "bots")).await, json!([]));
    status(h.post(&h.b, "bots").json(&bot), StatusCode::CONFLICT).await;
    status(h.delete(&h.b, "bots/one"), StatusCode::NOT_FOUND).await;
    status(h.delete(&h.a, "bots/one"), StatusCode::NO_CONTENT).await;
    assert_eq!(json_response(h.get(&h.a, "bots")).await, json!([]));
    let mut socket = h.web(&h.a).await;
    presence(&mut socket).await;
    let thread = Uuid::new_v4();
    let path = format!("threads/{thread}");
    let mut turn = json!({"op":"bot.turn_start","thread_id":thread,"provider_id":"shared","model":"model","tools":[{"name":"read_file","description":"read","parameters":{"type":"object"}}],"messages":[{"id":Uuid::new_v4(),"role":"user","created_at_ms":1,"blocks":[{"type":"text","text":"use test tool"}]}]});
    send(&mut socket, None, turn.clone()).await;
    loop {
        if recv(&mut socket, "bot.event").await["event"]["kind"] == "turn_completed" {
            break;
        }
    }
    let mut messages = json_response(h.get(&h.a, &path)).await["messages"].take();
    assert_eq!(messages[1]["blocks"][0]["type"], "tool_use");
    messages.as_array_mut().unwrap().push(json!({"id":Uuid::new_v4(),"role":"tool","created_at_ms":2,"blocks":[{"type":"tool_result","call_id":"read-1","content":"file data","is_error":false}]}));
    turn["messages"] = messages;
    send(&mut socket, None, turn).await;
    completed(&mut socket, thread).await;
    let saved: CanonicalThread =
        serde_json::from_value(json_response(h.get(&h.a, &path)).await).unwrap();
    assert_eq!(
        saved.messages.iter().map(|m| m.role).collect::<Vec<_>>(),
        [Role::User, Role::Assistant, Role::Tool, Role::Assistant]
    );
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn pairing_claim_cleans_offline_zombies_and_node_hello_updates_display_name() {
    let h = TestHub::new().await;
    async fn claim_with_name(h: &TestHub, name: &str) -> Value {
        let pair = json_response(h.post(&h.a, "nodes/pair/create")).await;
        let code = pair["code"].as_str().unwrap().to_owned();
        json_response(
            h.http
                .post(h.url("nodes/pair/claim"))
                .json(&json!({"code": code, "display_name": name, "os_info": "macOS"})),
        )
        .await
    }

    // 1. Legacy offline "Negiko" entry + first offline "MacBook Air" entry
    let _legacy = claim_with_name(&h, "Negiko").await;
    let first = claim_with_name(&h, "MacBook Air").await;
    let nodes_after_first = json_response(h.get(&h.a, "nodes")).await;
    let non_cloud_first: Vec<_> = nodes_after_first
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| !n["is_cloud_workspace"].as_bool().unwrap_or(false))
        .collect();
    assert_eq!(non_cloud_first.len(), 1);
    assert_eq!(non_cloud_first[0]["node_id"], first["node_id"]);

    // 2. Re-pairing the same offline MacBook Air cleans the previous offline row
    let second = claim_with_name(&h, "MacBook Air").await;
    assert_ne!(second["node_id"], first["node_id"]);
    let nodes_after_second = json_response(h.get(&h.a, "nodes")).await;
    let non_cloud_second: Vec<_> = nodes_after_second
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| !n["is_cloud_workspace"].as_bool().unwrap_or(false))
        .collect();
    assert_eq!(non_cloud_second.len(), 1);
    assert_eq!(non_cloud_second[0]["node_id"], second["node_id"]);

    // 3. Connecting via bridge NodeHello updates display_name in paired_nodes
    let nid = second["node_id"].as_str().unwrap();
    let tok = second["device_token"].as_str().unwrap();
    let mut bridge = connect_async(format!("ws://{}/api/v1/bridge?token={tok}", h.addr))
        .await
        .unwrap()
        .0;
    send(
        &mut bridge,
        None,
        json!({
            "op": "node.hello",
            "node_id": nid,
            "display_name": "TenonSuzu MacBook Air",
            "os_info": "macOS",
            "version": 1,
            "security_mode": "prompt_high_risk",
            "agents": [],
            "recipes": [],
            "allowed_roots": []
        }),
    )
    .await;
    let welcome = recv(&mut bridge, "node.welcome").await;
    assert_eq!(welcome["node_id"], nid);
    let stored_name: String =
        sqlx::query_scalar("SELECT display_name FROM paired_nodes WHERE node_id=?")
            .bind(nid)
            .fetch_one(&h.db)
            .await
            .unwrap();
    assert_eq!(stored_name, "TenonSuzu MacBook Air");
    h.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn bots_accept_large_history_validate_raster_avatars_and_pairing_honors_cloudflare_https() {
    let h = TestHub::new().await;

    // 1. SVG data URL and oversized avatar (>512 KiB) must be rejected with 400
    status(
        h.post(&h.a, "bots").json(&json!({
            "id": "svg-bot",
            "name": "Evil",
            "node_id": "n1",
            "workspace_dir": "/work",
            "backend": "api",
            "avatar_image": "data:image/svg+xml;base64,PHN2Zy8+"
        })),
        StatusCode::BAD_REQUEST,
    )
    .await;

    let big_avatar = format!("data:image/png;base64,{}", "A".repeat(600 * 1024));
    status(
        h.post(&h.a, "bots").json(&json!({
            "id": "huge-avatar",
            "name": "Big",
            "node_id": "n1",
            "workspace_dir": "/work",
            "backend": "api",
            "avatar_image": big_avatar
        })),
        StatusCode::BAD_REQUEST,
    )
    .await;

    // 2. Large (>2.5 MiB) Bot payload with valid PNG avatar must succeed under 10 MiB limit
    let big_history_text = "x".repeat(2_600_000);
    let large_bot = json!({
        "id": "large-history-bot",
        "name": "Muse",
        "node_id": "n1",
        "workspace_dir": "/work/muse",
        "backend": "api",
        "avatar_image": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "history": {
            "id": "t1",
            "title": "Long session",
            "messages": [
                {"id": "m1", "role": "user", "created_at_ms": 1, "blocks": [{"type": "text", "text": big_history_text}]}
            ]
        }
    });
    let saved = json_response(h.post(&h.a, "bots").json(&large_bot)).await;
    assert_eq!(saved["id"], "large-history-bot");

    // 3. Multi-hop x-forwarded-proto and Cloudflare cf-visitor generate wss:// bridge URL
    for (hdr_name, hdr_val) in [
        ("x-forwarded-proto", "https, http"),
        ("cf-visitor", r#"{"scheme":"https"}"#),
    ] {
        let pair = json_response(h.post(&h.a, "nodes/pair/create")).await;
        let code = pair["code"].as_str().unwrap().to_owned();
        let claimed = json_response(
            h.http
                .post(h.url("nodes/pair/claim"))
                .header(hdr_name, hdr_val)
                .json(&json!({"code": code, "display_name": "CF Mac", "os_info": "macOS"})),
        )
        .await;
        let ws_url = claimed["bridge_ws_url"].as_str().unwrap();
        assert!(
            ws_url.starts_with("wss://") && ws_url.ends_with("/api/v1/bridge"),
            "expected wss:// for {hdr_name}={hdr_val}, got {ws_url}"
        );
    }

    h.server.shutdown().await.unwrap();
}
