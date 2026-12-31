#![forbid(unsafe_code)]
use axum::{
    Json, Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::post,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use negiko_node::{
    NodeHandle, Origin, Packet,
    config::{ConfigPaths, NodeConfig},
};
use negiko_protocol::{ControlFrame, SecurityMode};
use serde_json::{Value, json};
use std::{fs, path::Path, time::Duration};
use tempfile::tempdir;
use tokio::{net::TcpListener, sync::mpsc, time::timeout};

const TOKEN: &str = "123456:Private-Bot_Token";
fn node(dir: &Path, base: &str) -> NodeHandle {
    let paths = ConfigPaths::resolve(Some(dir.join("data"))).unwrap();
    NodeHandle::new(NodeConfig{
        node_name:"Test Station".into(),security_mode:SecurityMode::FullTrust,allowed_roots:vec![dir.into()],
        providers:vec![serde_json::from_value(json!({"id":"local","name":"mock","scope":"local","protocol":"openai_completions","api_key":"model-key","base_url":format!("{base}/v1"),"models":[{"id":"test-model","display_name":null,"context_window":null}]})).unwrap()],
        ..paths.load_or_init().unwrap()
    }).unwrap()
}
async fn request(node: &NodeHandle, origin: Origin, op: Value) -> Value {
    let Packet::Control(frame) = node
        .request(
            origin,
            ControlFrame {
                id: "rpc".into(),
                target_node_id: None,
                payload: serde_json::from_value(op).unwrap(),
            },
        )
        .await
    else {
        panic!("expected control frame")
    };
    assert_eq!(frame.id, "rpc");
    serde_json::to_value(frame.payload).unwrap()
}
async fn rpc(n: &NodeHandle, op: Value) -> Value {
    let value = request(n, Origin::Local, op).await;
    assert_ne!(value["op"], "error", "{value}");
    value
}
async fn secret(n: &NodeHandle) {
    rpc(
        n,
        json!({"op":"secrets.set","name":"BOT_TOKEN","value":TOKEN}),
    )
    .await;
}
async fn upsert(n: &NodeHandle, p: Value) -> Value {
    let reply = rpc(n, json!({"op":"channels.upsert","channel":p})).await;
    assert_eq!(reply["op"], "channels.entries");
    reply
}
fn wav() -> Vec<u8> {
    // 10 ms of mono, 16-bit, 8 kHz PCM.
    let mut data=b"RIFF\xc4\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\xa0\0\0\0".to_vec();
    data.resize(204, 0);
    data
}
#[derive(Debug)]
struct Call {
    path: String,
    headers: HeaderMap,
    body: Bytes,
    json: Value,
}
struct Mock {
    base: String,
    calls: mpsc::UnboundedReceiver<Call>,
}
impl Mock {
    async fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, calls) = mpsc::unbounded_channel();
        let app = Router::new().fallback(post(mock)).with_state(tx);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { base, calls }
    }
    async fn next(&mut self, path: &str) -> Call {
        let call = timeout(Duration::from_secs(5), self.calls.recv())
            .await
            .expect("mock request timed out")
            .unwrap();
        assert_eq!(call.path, path, "{call:?}");
        call
    }
    async fn quiet(&mut self) {
        assert!(
            timeout(Duration::from_millis(350), self.calls.recv())
                .await
                .is_err()
        );
    }
}
async fn mock(
    State(tx): State<mpsc::UnboundedSender<Call>>,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let path = uri.path();
    let data: Value = serde_json::from_slice(&body).unwrap_or_default();
    let _ = tx.send(Call {
        path: path.into(),
        headers,
        body,
        json: data.clone(),
    });
    match path {
        "/v1/audio/transcriptions"=>Json(json!({"text":"  test transcript  "})).into_response(),
        "/v1/audio/speech"=>([("content-type","audio/wav")],wav()).into_response(),
        "/v1/chat/completions"=>([("content-type","text/event-stream")],"data: {\"choices\":[{\"delta\":{\"content\":\"LLM reply\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").into_response(),
        path if path.starts_with("/broken/")=>(StatusCode::UNAUTHORIZED,format!("refused {TOKEN} {uri}")).into_response(),
        path if path.ends_with("/getUpdates")=>{
            let result=if data["offset"]==0 {json!([
                {"update_id":10,"message":{"from":{"id":555,"username":"unknown"},"chat":{"id":42},"text":"steal this"}},
                {"update_id":11,"message":{"chat":{"id":42},"text":"/help"}},
                {"update_id":12,"message":{"from":{"id":7,"username":"ALIce"},"chat":{"id":-100},"text":"/status"}},
                {"update_id":13,"message":{"from":{"id":42},"chat":{"id":89},"text":"hello model"}},
                {"update_id":14,"message":{"from":{"id":42},"chat":{"id":89},"text":"/help"}}
            ])} else {json!([])};
            Json(json!({"ok":true,"result":result})).into_response()
        }
        _=>Json(json!({"ok":true})).into_response(),
    }
}
#[tokio::test]
async fn formats_runtime_secrets_and_redacted_failures() {
    let dir = tempdir().unwrap();
    let mut m = Mock::new().await;
    let n = node(dir.path(), &m.base);
    secret(&n).await;
    let base = m.base.clone();
    let profiles = [
        (
            json!({"id":"tg","name":"Telegram","api_base":base,"token_secret":"BOT_TOKEN","target_kind":"cron_only","default_chat_id":"1"}),
            format!("/bot{TOKEN}/sendMessage"),
            json!({"chat_id":"99","text":"hello"}),
        ),
        (
            json!({"id":"di","name":"Discord","kind":"discord","webhook_url":format!("{base}/discord")}),
            "/discord".into(),
            json!({"content":"hello"}),
        ),
        (
            json!({"id":"bot","name":"Discord Bot","kind":"discord","api_base":base,"token_secret":"${SECRET:BOT_TOKEN}","default_chat_id":"99"}),
            "/channels/99/messages".into(),
            json!({"content":"hello"}),
        ),
        (
            json!({"id":"fs","name":"Feishu","kind":"feishu","webhook_url":base.clone()+"/feishu/${SECRET:BOT_TOKEN}"}),
            format!("/feishu/{TOKEN}"),
            json!({"msg_type":"text","content":{"text":"hello"}}),
        ),
        (
            json!({"id":"hook","name":"Hook","kind":"webhook","webhook_url":format!("{base}/hook")}),
            "/hook".into(),
            json!({"source":"negiko","channel_id":"hook","text":"hello"}),
        ),
    ];
    for (profile, path, expected) in profiles {
        let id = profile["id"].clone();
        upsert(&n, profile).await;
        let result = rpc(
            &n,
            json!({"op":"channels.test_send","channel_id":id,"chat_id":"99","text":"hello"}),
        )
        .await;
        assert_eq!(result["ok"], true, "{result}");
        let call = m.next(&path).await;
        assert_eq!(call.json, expected);
        if id == "bot" {
            assert_eq!(call.headers["authorization"], format!("Bot {TOKEN}"));
        }
    }
    upsert(&n,json!({"id":"broken","name":"Failed","api_base":format!("{base}/broken"),"token_secret":"BOT_TOKEN","default_chat_id":"1","enabled":false,"last_error":TOKEN})).await;
    let failed = rpc(
        &n,
        json!({"op":"channels.test_send","channel_id":"broken","text":"test"}),
    )
    .await;
    assert_eq!(failed["ok"], false);
    assert!(failed["detail"].as_str().unwrap().contains("401"));
    assert!(!failed.to_string().contains(TOKEN));
    for bad in [
        json!({"token_secret":TOKEN}),
        json!({"webhook_url":"https://discord.com/api/webhooks/1/private-token"}),
        json!({"webhook_url":format!("{base}/hook/{TOKEN}")}),
        json!({"api_base":"http://127.1"}),
        json!({"api_base":"http://localhost.example.org"}),
        json!({"api_base":"http://127.0.0.1@bad.example"}),
        json!({"api_base":"file:///tmp"}),
    ] {
        let mut profile = bad;
        profile["name"] = json!("bad");
        profile["id"] = json!("bad");
        let result = request(
            &n,
            Origin::Local,
            json!({"op":"channels.upsert","channel":profile}),
        )
        .await;
        assert_eq!(result["op"], "error");
        assert!(!result.to_string().contains(TOKEN));
    }
    let disk = fs::read_to_string(dir.path().join("data/channels.json")).unwrap();
    assert!(!disk.contains(TOKEN));
    assert!(disk.contains("${SECRET:BOT_TOKEN}"));
    drop(n);
    let restarted = node(dir.path(), &base);
    assert_eq!(
        rpc(&restarted, json!({"op":"channels.list"})).await["channels"]
            .as_array()
            .unwrap()
            .len(),
        6
    );
}
#[tokio::test]
async fn telegram_fail_closed_offset_status_llm_and_revocation() {
    let dir = tempdir().unwrap();
    let mut m = Mock::new().await;
    let n = node(dir.path(), &m.base);
    let mut profile = json!({"name":"Telegram","id":"tg","token_secret":"BOT_TOKEN","api_base":m.base,"system_prompt":"Be concise","target_provider_id":"local","target_model":"override"});
    upsert(&n, profile.clone()).await;
    m.quiet().await; // No secret: no poll.
    secret(&n).await;
    let get = format!("/bot{TOKEN}/getUpdates");
    let send = format!("/bot{TOKEN}/sendMessage");
    let poll = m.next(&get).await;
    assert_eq!(poll.json["timeout"], 15);
    // Empty list: even valid commands were dropped, without calling the model.
    assert_eq!(m.next(&get).await.json["offset"], 15);
    profile["allowed_senders"] = json!(["@alice", "42"]);
    upsert(&n, profile).await;
    m.next(&get).await;
    let status = m.next(&send).await.json;
    assert_eq!(status["chat_id"], "-100");
    for term in ["Test Station", "sessions", "approvals", "tokens saved"] {
        assert!(status["text"].as_str().unwrap().contains(term), "{status}");
    }
    let model = m.next("/v1/chat/completions").await;
    assert_eq!(model.json["model"], "override");
    assert!(model.json.to_string().contains("Be concise"));
    assert!(model.json.to_string().contains("hello model"));
    assert_eq!(
        m.next(&send).await.json,
        json!({"chat_id":"89","text":"LLM reply"})
    );
    assert!(
        m.next(&send).await.json["text"]
            .as_str()
            .unwrap()
            .contains("/help")
    );
    assert_eq!(m.next(&get).await.json["offset"], 15);
    let channels = rpc(&n, json!({"op":"channels.list"})).await;
    assert_eq!(channels["channels"][0]["messages_handled"], 3);
    assert_eq!(channels["channels"][0]["connected"], true);
    rpc(&n, json!({"op":"secrets.delete","name":"BOT_TOKEN"})).await;
    m.quiet().await;
    let deleted = rpc(&n, json!({"op":"channels.delete","channel_id":"tg"})).await;
    assert_eq!(deleted["channels"], json!([]));
}
#[tokio::test]
async fn cron_notifies_only_enabled_opt_ins_without_command_output() {
    let dir = tempdir().unwrap();
    let mut m = Mock::new().await;
    let n = node(dir.path(), &m.base);
    for (id, enabled, notify) in [
        ("yes", true, true),
        ("no", true, false),
        ("off", false, true),
    ] {
        upsert(&n,json!({"id":id,"name":id,"kind":"webhook","webhook_url":format!("{}/{id}",m.base),"enabled":enabled,"notify_cron":notify})).await;
    }
    rpc(&n,json!({"op":"cron.upsert","job":{"id":"job","name":"Routine","schedule":"0 1 * * *","enabled":false,"kind":"command","command":"printf private-output","cwd":dir.path()}})).await;
    rpc(&n, json!({"op":"cron.run_now","id":"job"})).await;
    let call = m.next("/yes").await;
    assert!(call.json["text"].as_str().unwrap().contains("Routine"));
    assert!(!call.json.to_string().contains("private-output"));
    m.quiet().await;
}
fn check_wav(result: &Value) -> Vec<u8> {
    assert_eq!(result["op"], "voice.synthesized");
    assert_eq!(result["mime_type"], "audio/wav");
    let url = result["file_url"].as_str().unwrap();
    assert!(
        url.starts_with("file:///") && url.contains("/tts_cache/tts-") && url.ends_with(".wav")
    );
    let bytes = STANDARD
        .decode(result["audio_base64"].as_str().unwrap())
        .unwrap();
    assert_eq!(
        bytes,
        fs::read(reqwest::Url::parse(url).unwrap().to_file_path().unwrap()).unwrap()
    );
    assert!(
        bytes.starts_with(b"RIFF")
            && bytes[8..12] == *b"WAVE"
            && result["duration_ms"].as_u64().unwrap() > 0
    );
    bytes
}
#[tokio::test]
async fn openai_audio_multipart_speech_persistence_and_cache_limit() {
    let dir = tempdir().unwrap();
    let mut m = Mock::new().await;
    let n = node(dir.path(), &m.base);
    let config=rpc(&n,json!({"op":"voice.config_set","config":{"stt_driver":"openai_compatible","stt_provider_id":"local","tts_driver":"openai_compatible","tts_provider_id":"local","tts_voice":"alloy"}})).await;
    assert_eq!(config["op"], "voice.state");
    assert_eq!(config["config"]["stt_language"], "zh");
    assert!(config["doctor"]["system_voices"].as_array().unwrap().len() <= 16);
    drop(n);
    let n = node(dir.path(), &m.base);
    assert_eq!(
        rpc(&n, json!({"op":"voice.config_get"})).await["config"],
        config["config"]
    );
    let clip = wav();
    let result=rpc(&n,json!({"op":"voice.transcribe","mime_type":"audio/wav","audio_base64":STANDARD.encode(&clip),"language":"en"})).await;
    assert_eq!(result["text"], "test transcript");
    assert_eq!(result["driver"], "openai_compatible");
    let call = m.next("/v1/audio/transcriptions").await;
    assert_eq!(call.headers["authorization"], "Bearer model-key");
    let boundary = call.headers["content-type"]
        .to_str()
        .unwrap()
        .strip_prefix("multipart/form-data; boundary=")
        .unwrap();
    let body = String::from_utf8_lossy(&call.body);
    assert!(
        body.starts_with(&format!("--{boundary}\r\n"))
            && body.ends_with(&format!("--{boundary}--\r\n"))
    );
    for field in [
        "name=\"model\"\r\n\r\nwhisper-1",
        "name=\"language\"\r\n\r\nen",
        "name=\"file\"; filename=\"clip.wav\"\r\nContent-Type: audio/wav",
    ] {
        assert!(body.contains(field));
    }
    assert!(call.body.windows(clip.len()).any(|slice| slice == clip));
    let cache = dir.path().join("data/tts_cache");
    fs::create_dir_all(&cache).unwrap();
    for i in 0..25 {
        fs::write(cache.join(format!("tts-{i}.wav")), &clip).unwrap();
    }
    let result = rpc(
        &n,
        json!({"op":"voice.synthesize","text":"hello!","rate":1.25}),
    )
    .await;
    assert_eq!(check_wav(&result), clip);
    assert_eq!(result["duration_ms"], 10);
    assert_eq!(fs::read_dir(cache).unwrap().count(), 24);
    let call = m.next("/v1/audio/speech").await;
    assert_eq!(call.headers["authorization"], "Bearer model-key");
    assert_eq!(
        call.json,
        json!({"model":"tts-1","voice":"alloy","input":"hello!","speed":1.25,"response_format":"wav"})
    );
}
#[cfg(unix)]
#[tokio::test]
async fn local_whisper_uses_temporary_audio_without_shell() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempdir().unwrap();
    let n = node(dir.path(), "http://localhost");
    let script = dir.path().join("mock whisper-cli");
    fs::write(
        &script,
        r#"#!/bin/sh
set -eu
[ "$1" = -m ] && [ "$2" = 'test model' ] && [ "$3" = -l ] && [ "$4" = zh ] || exit 2
while [ "$1" != -f ]; do shift; done
[ -s "$2" ] || exit 3
printf '[00:00.000 --> 00:01.000]  local transcript  \n'
"#,
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
    let state=rpc(&n,json!({"op":"voice.config_set","config":{"local_whisper_bin":script,"local_whisper_model_path":"test model"}})).await;
    assert_eq!(state["doctor"]["local_whisper_available"], true);
    let result=rpc(&n,json!({"op":"voice.transcribe","mime_type":"audio/wav","audio_base64":STANDARD.encode(wav())})).await;
    assert_eq!(result["text"], "local transcript");
    assert_eq!(result["driver"], "local_whisper");
}
#[cfg(target_os = "macos")]
#[tokio::test]
async fn native_say_exports_real_wav() {
    let dir = tempdir().unwrap();
    let n = node(dir.path(), "http://localhost");
    let state = rpc(&n, json!({"op":"voice.config_get"})).await;
    assert_eq!(state["doctor"]["system_tts_engine"], "say");
    assert_eq!(state["config"]["tts_voice"], "Tingting");
    let result = rpc(
        &n,
        json!({"op":"voice.synthesize","text":"-- audio test","voice":"","rate":1.0}),
    )
    .await;
    assert!(check_wav(&result).len() > 44);
}
#[tokio::test]
async fn local_only_and_input_bounds() {
    let dir = tempdir().unwrap();
    let n = node(dir.path(), "http://localhost");
    for op in [
        json!({"op":"channels.list"}),
        json!({"op":"channels.upsert","channel":{"id":"x","name":"x"}}),
        json!({"op":"channels.delete","channel_id":"x"}),
        json!({"op":"channels.test_send","channel_id":"x","text":"test"}),
        json!({"op":"voice.config_get"}),
        json!({"op":"voice.config_set","config":{}}),
        json!({"op":"voice.synthesize","text":"hello"}),
        json!({"op":"voice.record_clip","duration_secs":1}),
        json!({"op":"voice.transcribe","audio_base64":"QQ==","mime_type":"audio/wav"}),
    ] {
        let result = request(&n, Origin::Hub, op).await;
        assert_eq!(result["op"], "error");
        assert!(result["message"].as_str().unwrap().contains("local client"));
    }
    for op in [
        json!({"op":"voice.record_clip","duration_secs":0}),
        json!({"op":"voice.record_clip","duration_secs":31}),
        json!({"op":"voice.synthesize","text":"x".repeat(8001)}),
        json!({"op":"voice.transcribe","audio_base64":STANDARD.encode(vec![0u8;(16<<20)+1]),"mime_type":"audio/wav"}),
    ] {
        assert_eq!(request(&n, Origin::Local, op).await["op"], "error");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn record_clip_transcribes_mock_recorder() {
    use std::{env, os::unix::fs::PermissionsExt, process::Command};
    let dir = tempdir().unwrap();
    if env::var_os("NEGIKO_TEST_REC_FIXTURE").is_none() {
        // PATH is process-wide: re-enter only this test in a child with the mock
        // first, rather than mutating the environment of other parallel tests.
        let rec = dir.path().join("rec");
        fs::write(
            &rec,
            r#"#!/bin/sh
set -eu
[ "$8" = trim ] && [ "$9" = 0 ] && [ "${10}" = 2 ] || exit 2
/bin/cp "$NEGIKO_TEST_REC_FIXTURE" "$7"
"#,
        )
        .unwrap();
        fs::set_permissions(&rec, fs::Permissions::from_mode(0o700)).unwrap();
        let fixture = dir.path().join("fixture.wav");
        fs::write(&fixture, wav()).unwrap();
        let child = Command::new(env::current_exe().unwrap())
            .args(["--exact", "record_clip_transcribes_mock_recorder"])
            .env("PATH", dir.path())
            .env("NEGIKO_TEST_REC_FIXTURE", fixture)
            .output()
            .unwrap();
        assert!(
            child.status.success(),
            "{}",
            String::from_utf8_lossy(&child.stdout)
        );
        return;
    }
    let mut m = Mock::new().await;
    let n = node(dir.path(), &m.base);
    let state=rpc(&n,json!({"op":"voice.config_set","config":{"stt_driver":"openai_compatible","stt_provider_id":"local"}})).await;
    assert_eq!(state["doctor"]["recorder_engine"], "rec");
    let result = rpc(&n, json!({"op":"voice.record_clip","duration_secs":2})).await;
    assert_eq!(result["text"], "test transcript");
    let call = m.next("/v1/audio/transcriptions").await;
    let clip = wav();
    assert!(call.body.windows(clip.len()).any(|slice| slice == clip));
}
