use futures_util::{StreamExt, TryStreamExt};
use negiko_llm::{LlmClient, LlmRequest, TurnTarget};
use negiko_protocol::{CanonicalThread, ControlOp, ProviderProfile, UnifiedEvent};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::{Duration, timeout},
};

fn delta(text: &str) -> String {
    format!(
        "data: {}\n\n",
        json!({"type":"response.output_text.delta","delta":text})
    )
}
fn answer(text: &str) -> String {
    delta(text)
        + "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"usage\":{\"input_tokens\":2,\"output_tokens\":1}}}\n\n"
}
async fn provider() -> (TcpListener, ProviderProfile) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let p = serde_json::from_value(json!({"id":"live","name":"live","protocol":"openai_responses","scope":"local","base_url":format!("http://{}",listener.local_addr().unwrap()),"api_key":"default","key_routes":[{"id":"r","pattern":"backup*","api_key":"routed"}]})).unwrap();
    (listener, p)
}
async fn serve(listener: &TcpListener, status: &str, body: &str) -> Value {
    let mut socket = BufReader::new(
        timeout(Duration::from_secs(5), listener.accept())
            .await
            .unwrap()
            .unwrap()
            .0,
    );
    let mut headers = String::new();
    while !headers.ends_with("\r\n\r\n") {
        assert!(socket.read_line(&mut headers).await.unwrap() > 0);
    }
    let len = headers
        .lines()
        .find_map(|l| l.strip_prefix("content-length: "))
        .unwrap()
        .parse()
        .unwrap();
    let mut bytes = vec![0; len];
    socket.read_exact(&mut bytes).await.unwrap();
    let req: Value = serde_json::from_slice(&bytes).unwrap();
    let key = if req["model"] == "backup" {
        "routed"
    } else {
        "default"
    };
    assert!(headers.contains(&format!("authorization: Bearer {key}\r\n")));
    socket.get_mut().write_all(format!("HTTP/1.1 {status}\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}").as_bytes()).await.unwrap();
    req
}

#[tokio::test]
async fn retries_then_switches_models_without_replaying_response_id() {
    let (listener, p) = provider().await;
    let thread = CanonicalThread {
        id: uuid::Uuid::nil(),
        messages: vec![],
        title: String::new(),
    };
    let mut req = LlmRequest::new("first", &thread);
    req.previous_response_id = Some("private");
    let client = LlmClient::new().unwrap();
    for status in [
        "429 Too Many Requests",
        "503 Service Unavailable",
        "200 OK",
        "disabled",
    ] {
        let mut primary = p.clone();
        primary.disabled = status == "disabled";
        let server = async {
            let count = match status {
                "disabled" => 0,
                "200 OK" => 1,
                _ => 4,
            };
            for _ in 0..count {
                let request = serve(
                    &listener,
                    status,
                    "data: {\"type\":\"response.created\"}\n\ndata: {\"type\":\"error\"}\n\n",
                )
                .await;
                assert_eq!(request["previous_response_id"], "private");
            }
            let request = serve(&listener, "200 OK", &answer("done")).await;
            assert!(request.get("previous_response_id").is_none());
            assert_eq!(request["model"], "backup");
        };
        let receive = async {
            let (selected, stream) = client
                .stream_turn_with_fallbacks(
                    &req,
                    TurnTarget {
                        provider: &primary,
                        model: "first",
                        cap: None,
                    },
                    &[TurnTarget {
                        provider: &p,
                        model: "backup",
                        cap: None,
                    }],
                )
                .await;
            assert_eq!(selected.model, "backup");
            let events: Vec<_> = stream.unwrap().try_collect().await.unwrap();
            assert_eq!(events.len(), 3);
            let wire = serde_json::to_value(events.last().unwrap()).unwrap();
            assert_eq!(wire["resolved_model"], "live:backup");
            assert!(wire["duration_ms"].as_u64().unwrap() >= wire["ttft_ms"].as_u64().unwrap());
        };
        tokio::join!(server, receive);
    }
}

#[tokio::test]
async fn timeout_applies_to_each_request_and_can_fail_over() {
    let (listener, mut p) = provider().await;
    let thread = CanonicalThread {
        id: uuid::Uuid::nil(),
        messages: vec![],
        title: String::new(),
    };
    let client = LlmClient::new().unwrap();
    let req = LlmRequest::new("first", &thread);
    for seconds in [0, 601] {
        p.timeout_secs = Some(seconds);
        assert!(matches!(
            client.stream_turn(&p, "key", &req).await,
            Err(negiko_llm::LlmError::InvalidRequest(_))
        ));
    }
    p.timeout_secs = Some(1);
    let primary = TurnTarget {
        provider: &p,
        model: "first",
        cap: None,
    };
    let fallbacks = [TurnTarget {
        model: "backup",
        ..primary
    }];
    let server = async {
        let _stalled = listener.accept().await.unwrap();
        serve(&listener, "200 OK", &answer("done")).await;
    };
    let (_, (selected, stream)) = timeout(Duration::from_secs(4), async {
        tokio::join!(
            server,
            client.stream_turn_with_fallbacks(&req, primary, &fallbacks)
        )
    })
    .await
    .unwrap();
    assert_eq!(selected.model, "backup");
    let events: Vec<_> = stream.unwrap().try_collect().await.unwrap();
    assert_eq!(events.len(), 3);
}

#[tokio::test]
async fn never_splices_after_partial_output() {
    let (listener, p) = provider().await;
    let thread = CanonicalThread {
        id: uuid::Uuid::nil(),
        messages: vec![],
        title: String::new(),
    };
    let client = LlmClient::new().unwrap();
    let req = LlmRequest::new("first", &thread);
    let primary = TurnTarget {
        provider: &p,
        model: "first",
        cap: None,
    };
    let fallbacks = [TurnTarget {
        model: "backup",
        ..primary
    }];
    let data = delta("partial");
    let (_, (selected, stream)) = timeout(Duration::from_secs(3), async {
        tokio::join!(
            serve(&listener, "200 OK", &data),
            client.stream_turn_with_fallbacks(&req, primary, &fallbacks)
        )
    })
    .await
    .unwrap();
    assert_eq!(selected.model, "first");
    let events: Vec<_> = stream.unwrap().collect().await;
    assert!(matches!(&events[1],Ok(UnifiedEvent::TextDelta{text}) if text=="partial"));
    assert!(events[2].is_err());
}

#[tokio::test]
async fn assist_streams_probe_and_only_accepts_strict_verdicts() {
    let (listener, p) = provider().await;
    let client = LlmClient::new().unwrap();
    for (kind, reply) in [
        ("provider_probe", "Hi"),
        (
            "goal_verdict",
            r#"{"achieved":false,"reason":"missing test","next_nudge":"run tests"}"#,
        ),
        ("goal_verdict", "not JSON"),
        ("thread_title", "Topic"),
        ("room_turn", "Review complete"),
        ("git_commit_message", "docs: edit guide"),
    ] {
        let op:ControlOp=serde_json::from_value(json!({"op":"ai.assist","kind":kind,"provider_id":"live","model":"backup","condition":"tests pass","input":if kind=="provider_probe" {""} else {"diff --git a/guide.md b/guide.md"}})).unwrap();
        let body = answer(reply);
        let (request, result) = tokio::join!(
            serve(&listener, "200 OK", &body),
            client.assist(Some(&p), &op, None)
        );
        if reply == "not JSON" {
            assert!(result.is_err());
            continue;
        }
        let result = serde_json::to_value(result.unwrap()).unwrap();
        assert_eq!(result["op"], "ai.assist_result");
        assert_eq!(result["usage"]["output_tokens"], 1);
        assert!(result["ttft_ms"].is_number() && result["duration_ms"].is_number());
        if kind == "provider_probe" {
            assert_eq!(request["max_output_tokens"], 64);
            assert_eq!(request["input"][0]["content"][0]["text"], "Hello");
        }
        if kind == "goal_verdict" {
            assert_eq!(result["achieved"], false);
            assert_eq!(result["text"], "missing test");
            assert_eq!(result["next_nudge"], "run tests");
        } else {
            assert_eq!(result["text"], reply);
        }
    }
}
