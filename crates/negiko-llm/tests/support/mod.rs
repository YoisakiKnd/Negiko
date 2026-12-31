use futures_util::TryStreamExt;
use negiko_llm::{LlmClient, LlmDriver, LlmError, LlmRequest};
use negiko_protocol::*;
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::timeout,
};
use uuid::Uuid;

pub struct Request {
    pub line: String,
    pub headers: BTreeMap<String, String>,
    pub body: Value,
}

/// One real HTTP/1.1 exchange. HTTP chunk boundaries deliberately do not
/// coincide with SSE lines, JSON tokens, or Unicode code point boundaries.
pub async fn exchange(
    protocol: WireProtocol,
    style: AnthropicAuthStyle,
    req: &LlmRequest<'_>,
    status: &str,
    response_body: &str,
    width: usize,
) -> (Request, Result<Vec<UnifiedEvent>, LlmError>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1/", listener.local_addr().unwrap());
    let provider:ProviderProfile=serde_json::from_value(json!({
        "provider_id":"lab","display_name":"Mock","scope":"shared","protocol":protocol,"auth_style":style,
        "base_url":base,"api_key":"not-the-resolved-key","extra_headers":{"X-Project":"negiko"}
    })).unwrap();
    let server = async {
        let mut remaining = if matches!(&status[..3], "429" | "502" | "503" | "504") {
            3
        } else {
            0
        };
        loop {
            let (socket, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            let mut headers = BTreeMap::new();
            loop {
                let mut header = String::new();
                assert!(reader.read_line(&mut header).await.unwrap() > 0);
                if header == "\r\n" {
                    break;
                }
                let (name, val) = header.trim().split_once(':').unwrap();
                assert_eq!(
                    headers.insert(name.to_ascii_lowercase(), val.trim().to_owned()),
                    None
                );
            }
            let mut body = vec![0; headers["content-length"].parse().unwrap()];
            reader.read_exact(&mut body).await.unwrap();
            let request = Request {
                line: line.trim().to_owned(),
                headers,
                body: serde_json::from_slice(&body).unwrap(),
            };
            let content_type = if status.starts_with('2') {
                "text/event-stream"
            } else if response_body.trim_start().starts_with('{') {
                "application/json"
            } else {
                "text/plain"
            };
            let mut reply=format!("HTTP/1.1 {status}\r\nContent-Type: {content_type}; charset=utf-8\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n").into_bytes();
            for bytes in response_body.as_bytes().chunks(width) {
                reply.extend_from_slice(format!("{:X}\r\n", bytes.len()).as_bytes());
                reply.extend_from_slice(bytes);
                reply.extend_from_slice(b"\r\n");
            }
            reply.extend_from_slice(b"0\r\n\r\n");
            reader.get_mut().write_all(&reply).await.unwrap();
            if remaining == 0 {
                break request;
            }
            remaining -= 1;
        }
    };
    let client = LlmClient::new().unwrap();
    let driver: &dyn LlmDriver = &client;
    let receive = async {
        driver
            .stream_turn(&provider, "resolved", req)
            .await?
            .try_collect::<Vec<_>>()
            .await
    };
    let (wire, events) = timeout(Duration::from_secs(5), async {
        tokio::join!(server, receive)
    })
    .await
    .expect("exchange timed out");
    let path = match protocol {
        WireProtocol::OpenAiCompletions => "chat/completions",
        WireProtocol::AnthropicMessages => "messages",
        WireProtocol::OpenAiResponses => "responses",
    };
    assert_eq!(wire.line, format!("POST /v1/{path} HTTP/1.1"));
    assert_eq!(wire.headers["content-type"], "application/json");
    assert_eq!(wire.headers["accept"], "text/event-stream");
    assert_eq!(wire.headers["x-project"], "negiko");
    if protocol == WireProtocol::AnthropicMessages {
        assert_eq!(wire.headers["anthropic-version"], "2023-06-01");
    } else {
        assert!(!wire.headers.contains_key("anthropic-version"));
    }
    if protocol == WireProtocol::AnthropicMessages && style == AnthropicAuthStyle::XApiKey {
        assert_eq!(wire.headers["x-api-key"], "resolved");
        assert!(!wire.headers.contains_key("authorization"));
    } else {
        assert_eq!(wire.headers["authorization"], "Bearer resolved");
        assert!(!wire.headers.contains_key("x-api-key"));
    }
    assert_eq!(wire.body["stream"], true);
    assert_eq!(wire.body["model"], req.model);
    // Check dynamic fields independently of the deterministic decoder fixtures.
    let events = events.map(|mut events| {
        let content = events.iter().any(|e| {
            matches!(
                e,
                UnifiedEvent::TextDelta { .. }
                    | UnifiedEvent::ThinkingDelta { .. }
                    | UnifiedEvent::ToolCallStarted { .. }
            )
        });
        if let Some(UnifiedEvent::TurnCompleted { response_id, .. }) = events.last_mut() {
            let meta = response_id.take().expect("missing telemetry");
            assert_eq!(meta.resolved_model.unwrap(), format!("lab:{}", req.model));
            assert_eq!(meta.ttft_ms.is_some(), content);
            assert!(meta.duration_ms.unwrap() >= meta.ttft_ms.unwrap_or_default());
            *response_id = meta.response_id.map(Into::into);
        }
        events
    });
    (wire, events)
}

pub fn thread() -> CanonicalThread {
    CanonicalThread {
        id: Uuid::new_v4(),
        title: "Plan".into(),
        messages: vec![
            message(Role::System, "Be concise"),
            message(Role::User, "Hello"),
        ],
    }
}

pub fn message(role: Role, text: &str) -> CanonicalMessage {
    CanonicalMessage {
        id: Uuid::new_v4(),
        role,
        blocks: vec![ContentBlock::Text { text: text.into() }],
        created_at_ms: 1,
        model_tag: None,
    }
}

pub fn sse(frames: &[Value]) -> String {
    let mut data = String::from(": heartbeat\r\n\r\n");
    for frame in frames {
        if let Some(kind) = frame["type"].as_str() {
            data.push_str(&format!("event: {kind}\r\n"));
        }
        data.push_str(&format!("data: {frame}\r\n\r\n"));
    }
    data
}

pub fn aggregate(events: &[UnifiedEvent], model: &str) -> CanonicalMessage {
    let UnifiedEvent::TurnStarted {
        turn_id,
        provider_or_agent,
    } = &events[0]
    else {
        panic!("missing start")
    };
    assert!(!turn_id.is_nil());
    assert_eq!(provider_or_agent, "lab");
    let mut turn = TurnAggregator::new(42, Some(model.into()));
    for event in events {
        turn.push(event).unwrap();
    }
    let message = turn.finish().unwrap();
    assert_eq!(message.id, *turn_id);
    assert_eq!(message.role, Role::Assistant);
    assert_eq!(message.created_at_ms, 42);
    assert_eq!(message.model_tag.as_deref(), Some(model));
    message
}
